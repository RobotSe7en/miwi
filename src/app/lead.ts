import type { Entry, Snapshot } from './public.ts'
import type { LeadTools, Proposal } from './ports.ts'
import { apply } from './commands.ts'
import { report } from './coordination.ts'
import { participants } from '../core/routing.ts'

type Save = (change: (state: Snapshot) => Snapshot, assignment?: Proposal) => Promise<void>

// Tools belong to a live lead turn. The model can choose a recipient and draft content,
// never a room, execution privileges, auto-report policy or previous conversation.
export function leadTools(parent: Entry, load: () => Snapshot, save: Save): LeadTools {
  const { memberId, roomId, id } = parent
  function scope(state: Snapshot) {
    const room = state.rooms.find((r) => r.id === roomId)
    const current = state.entries.find((e) => e.id === id)
    if (
      !room ||
      room.leadId !== memberId ||
      current?.status !== 'running' ||
      parent.kind !== 'chat' ||
      parent.direct ||
      parent.originId
    )
      throw Error('此主控回合已经结束')
    return room
  }
  function resolve(state: Snapshot, p: Proposal) {
    const room = scope(state)
    const role = p.role ?? 'execute'
    const members = participants(state.members, room)
    if (p.memberId) {
      const exact =
        members.find((m) => m.id === p.memberId) ?? members.find((m) => m.name === p.memberId)
      if (!exact) throw Error('请使用成员编号或准确的成员名')
      return exact.id
    }
    if (role === 'design') return room.designerId || memberId
    if (role === 'review') return room.reviewerId || memberId
    if (room.executorId) return room.executorId
    const writers = members.filter((m) => m.canWrite && (!m.driver || room.project))
    const real = writers.filter((m) => m.driver)
    const available = real.length ? real : writers
    if (available.length !== 1) throw Error('请指定可执行的成员，或先在项目中选择执行人')
    return available[0]!.id
  }
  return {
    get roster() {
      const state = load(),
        r = scope(state)
      return participants(state.members, r)
        .map((m) => {
          const roles = [
            r.leadId === m.id && 'lead',
            r.designerId === m.id && 'design',
            r.executorId === m.id && 'execute',
            r.reviewerId === m.id && 'review',
          ].filter(Boolean)
          return [
            m.id,
            m.name,
            m.driver || 'simulation',
            m.canWrite ? 'implementation' : 'discussion',
            ...roles,
          ].join(' | ')
        })
        .join('\n')
    },
    async propose(p) {
      const to = resolve(load(), p)
      const taskId = crypto.randomUUID()
      await save(
        (state) => {
          scope(state)
          const next = apply(
            state,
            {
              type: 'draft',
              roomId,
              memberId: to,
              text: p.text,
              criteria: p.criteria,
              role: p.role ?? 'execute',
            },
            taskId,
            Date.now(),
          )
          next.entries.at(-1)!.originId = id
          return next
        },
        { ...p, memberId: to },
      )
      return taskId
    },
    async ask(question) {
      const questionId = crypto.randomUUID()
      await save((state) => {
        scope(state)
        const now = Date.now()
        return {
          ...state,
          entries: [
            ...state.entries,
            {
              id: questionId,
              kind: 'chat',
              text: '',
              memberId,
              roomId,
              question: true,
              originId: id,
              status: 'done',
              version: 1,
              createdAt: now,
              updatedAt: now,
              result: question,
              error: '',
            },
          ],
        }
      })
      return questionId
    },
    read(taskId) {
      const state = load()
      scope(state)
      const own = new Set(
        state.entries
          .filter(
            (e) =>
              e.roomId === roomId &&
              e.memberId === memberId &&
              e.kind === 'chat' &&
              !e.direct &&
              !e.originId,
          )
          .map((e) => e.id),
      )
      const visible = state.entries.filter(
        (e) =>
          e.roomId === roomId &&
          e.kind === 'task' &&
          (!taskId || e.id === taskId) &&
          ((e.reportTo === memberId && e.status !== 'draft') ||
            (e.originId && own.has(e.originId))),
      )
      return (
        visible
          .slice(-20)
          .map((e) =>
            e.reportTo === memberId && ['review', 'accepted', 'failed'].includes(e.status)
              ? report(e)
              : e.id + ' · ' + e.status,
          )
          .join('\n') || '没有可读取的任务'
      )
    },
  }
}
