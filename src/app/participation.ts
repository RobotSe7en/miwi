import type { ParticipantTools } from './ports.ts'
import type { Entry, Snapshot } from './public.ts'
import { needsHelpReply, stillAssigned } from '../core/cooperation.ts'
import { withoutPaths } from '../core/labels.ts'
import { authorName } from '../core/routing.ts'

const stages = {
  work: '执行', help: '向项目负责人求助', resume: '继续执行', review: '复核', return: '汇总', dispatch: '项目委托',
}
const statuses: Record<string, string> = {
  queued: '排队中', running: '运行中', stopping: '正在停止', stopped: '已停止',
  done: '已完成', failed: '失败', unknown: '待核对', permission: '等待授权',
  help: '待回复', held: '已暂停', incomplete: '交付未齐',
}

export function deliveryStage(e: Entry) {
  return stages[e.cooperation?.phase ?? e.relay?.phase ?? 'work']
}

export function statusLabel(e: Entry, status: string = e.status) {
  if (status === 'done' && needsHelpReply(e)) return '待回复'
  return statuses[status] ?? '待核对'
}

// The delivery index contains no commands, prompts, answers or raw tool results.
export function deliveryStatus(
  state: Snapshot,
  roomId: string,
  leadId: string,
  filter?: string,
  rootId?: string,
  allowed?: ReadonlySet<string>,
) {
  const latest = new Map<string, Entry>()
  const progress = new Map<string, Entry>()
  const room = state.rooms.find((r) => r.id === roomId)
  if (!room) return '尚未交接'
  const version = state.members.find(m => m.id === leadId)?.persona?.version
  const local = new Set<string>()
  for (const item of state.entries) {
    if (item.roomId !== roomId) continue
    // Local roots precede their children. A named dispatch is itself a work item.
    const c = item.cooperation
    if (!c) {
      if (!rootId && !item.relay && item.memberId === leadId && item.actor?.version === version)
        local.add(item.id)
      continue
    }
    if (c.leadId !== leadId || (rootId ? c.rootId !== rootId : !local.has(c.rootId))) continue
    if (allowed && !allowed.has(c.workerId)) continue
    if (filter && c.workId !== filter) continue
    if (!stillAssigned(room, c)) {
      latest.delete(c.workId)
      progress.delete(c.workId)
      continue
    }
    if (c.progress) progress.set(c.workId, item)
    latest.delete(c.workId)
    latest.set(c.workId, item)
  }
  return (
    [...latest.values()]
      .slice(-20)
      .map((e) => {
        const c = e.cooperation!
        const member = state.members.find((m) => m.id === e.memberId)!
        const last = progress.get(c.workId)
        const publisher = last && state.members.find((m) => m.id === last.memberId)
        return [
          authorName(member, e),
          c.duty && '分工「' + c.duty + '」',
          deliveryStage(e),
          statusLabel(e),
          c.question && '已求助',
          last &&
            publisher &&
            '最近进度（' + authorName(publisher, last) + '）' + withoutPaths(last.cooperation!.progress!, room.project?.root),
        ]
          .filter(Boolean)
          .join(' · ')
      })
      .join('\n') || '尚未交接'
  )
}

export function participantTools(
  entry: Entry,
  load: () => Snapshot,
  save: (change: (state: Snapshot) => Snapshot) => void,
): ParticipantTools {
  const { id, roomId, memberId } = entry
  const { leadId, workerId, rootId, workId, phase } = entry.cooperation!
  function current(state: Snapshot) {
    const room = state.rooms.find((r) => r.id === roomId)
    const turn = state.entries.find(
      (e) => e.id === id && e.roomId === roomId && e.memberId === memberId,
    )
    if (
      !room ||
      !turn?.cooperation ||
      turn.cooperation.workId !== workId ||
      turn.status !== 'running' ||
      !stillAssigned(room, turn.cooperation)
    )
      throw Error('此协作回合已结束或成员已变更')
    return turn
  }
  function write(field: 'progress' | 'question' | 'answer', value: string) {
    save((state) => {
      const turn = current(state)
      const c = turn.cooperation!
      if (c.question || c.answer) throw Error('本轮已提交求助或答复')
      const next = { ...turn, cooperation: { ...c, [field]: value } }
      return { ...state, entries: state.entries.map((e) => (e === turn ? next : e)) }
    })
  }
  const tools: ParticipantTools = {
    read(filter) {
      const state = load()
      current(state)
      return deliveryStatus(state, roomId, leadId, filter, rootId)
    },
    async publish(summary) {
      write('progress', summary)
      return '已共享进度'
    },
  }
  if (leadId && memberId !== leadId && memberId === workerId) {
    tools.requestHelp = async (question) => {
      write('question', question)
      return '请结束本轮，释放工作区后项目负责人会收到问题。本轮不会视为交付。'
    }
  }
  if (phase === 'help' && memberId === leadId) {
    // One automatic return per blocked participant. A repeated block still
    // reaches the lead, but must not create a self-sustaining agent loop.
    const entries = load().entries.filter(
      (e) => e.roomId === roomId && e.cooperation?.workId === workId,
    )
    const caller = entries.find((e) => e.id === entry.originId)?.memberId
    if (
      caller &&
      !entries.some(
        (e) =>
          e.cooperation?.answer &&
          entries.some((source) => source.id === e.originId && source.memberId === caller),
      )
    )
      tools.answerHelp = async (answer) => {
        write('answer', answer)
        return '请结束本轮，答复将转交原成员继续执行。'
      }
  }
  return tools
}
