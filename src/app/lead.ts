import { collaborationAction, type Entry, type Snapshot, type Room } from './public.ts'
import { UnknownRecipient, type LeadTools } from './ports.ts'
import { isCoordinator, stillCoordinated, relaySummaries } from '../core/relay.ts'
import { projectKey, coordinatorProjectLabels, sanitizeRosterText, withoutPaths } from '../core/labels.ts'
import type { Relay } from '../core/model.ts'
import { messageEntry } from '../core/chat.ts'
import { actor, recipient } from '../core/routing.ts'
import { deliveryStatus, deliveryStage, statusLabel } from './participation.ts'
import { epoch, leadEpoch, sameAssignment } from '../core/team.ts'

type Save = (change: (state: Snapshot) => Snapshot) => Promise<void>

export function currentAssignment(state: Snapshot, parent: Entry, room: Room) {
  return parent.grant?.lead === leadEpoch(room) &&
    recipient(state.members, parent.memberId).persona?.version === parent.actor?.version
}

export function canCoordinate(state: Snapshot, parent: Entry, room: Room) {
  return room.leadId === parent.memberId && !parent.direct && !parent.reportIds && !parent.reportTo &&
    currentAssignment(state, parent, room)
}

export function turnScope(parent: Entry, initial: Room, allowed = canCoordinate) {
  const generation = leadEpoch(initial)
  return (state: Snapshot) => {
    const room = state.rooms.find(r => r.id === parent.roomId)
    const current = state.entries.find(e => e.id === parent.id)
    if (!room || leadEpoch(room) !== generation || !allowed(state, parent, room) ||
        current?.status !== 'running' || current.memberId !== parent.memberId || current.relay?.held)
      throw Error('项目负责人已结束本次处理')
    return room
  }
}

function granted(parent: Entry, room: Room, kind: 'team' | 'scope', id: string) {
  return parent.grant?.[kind]?.[id] === epoch(room, kind, id)
}

// A fragment cannot identify a pending call. Only display trusted roster labels.
function describe(name: string, input: unknown, resolve: (memberId?: string, projectId?: string) => string | undefined) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const keys = name === 'send_to_project' ? ['memberId', 'projectId', 'text', 'criteria'] : ['memberId', 'text', 'criteria']
  if (Object.keys(input).some(key => !keys.includes(key))) return
  const { memberId, projectId, text, criteria } = input as Record<string, unknown>
  if (typeof text !== 'string' || !text.trim() || text.length > 120000) return
  if ('criteria' in input && (typeof criteria !== 'string' || criteria.length > 12000)) return
  if (name === 'send_to_project' && (typeof projectId !== 'string' || !projectId.trim())) return
  if (name === 'send_to_agent' || 'memberId' in input) {
    if (typeof memberId !== 'string' || !memberId.trim()) return
  }
  try {
    const label = resolve(typeof memberId === 'string' ? memberId : undefined,
      typeof projectId === 'string' ? projectId : undefined)
    if (!label || withoutPaths(label) !== label || /(?:^|\s)(?:[a-z]:[\\/]|\/)|[\r\n]/i.test(label)) return
    return collaborationAction(name) + '（' + name + '）→ ' + label
  } catch {
    return undefined
  }
}

export function leadTools(parent: Entry, load: () => Snapshot, save: Save): LeadTools {
  const { memberId, roomId, id } = parent
  const initial = load()
  const scope = turnScope(parent, initial.rooms.find(r => r.id === roomId)!)
  const room = scope(initial)
  const choices = (room.team ?? [])
    .filter(row => row.memberId !== memberId && granted(parent, room, 'team', row.memberId))
    .map(row => {
      const member = recipient(initial.members, row.memberId)
      return { row, member, teamEpoch: epoch(room, 'team', member.id) }
    })
  function valid(state: Snapshot, current: Room, choice: typeof choices[number]) {
    const { member, row, teamEpoch } = choice
    return teamEpoch === epoch(current, 'team', member.id) &&
      sameAssignment(row, current.team?.find(item => item.memberId === member.id)) &&
      recipient(state.members, member.id).persona?.version === member.persona?.version
  }
  function resolve(state: Snapshot, to?: string) {
    const current = scope(state)
    const selected = choices.find(x => x.member.id === to)
    if (!selected) throw new UnknownRecipient('只能交给本轮已配置的协作成员，请指定准确的成员编号')
    if (!valid(state, current, selected)) throw Error('项目分工已更改，请重新确认收件人')
    return selected
  }
  return {
    roster: choices
      .map(({ row, member }) =>
        [
          member.id,
          member.name,
          member.driver,
          member.canWrite && member.driver !== 'local' && room.project
            ? room.project.kind === 'folder'
              ? '可操作项目目录'
              : '可操作仓库'
            : '仅讨论',
          row.duty,
        ]
          .filter((value): value is string => !!value)
          .map(sanitizeRosterText)
          .join(' | '),
      )
      .join('\n'),
    describeCall(name, input) {
      if (name !== 'send_to_agent') return
      return describe(name, input, to => {
        const { member } = resolve(load(), to)
        return sanitizeRosterText(member.name)
      })
    },
    async delegate(p) {
      const workId = crypto.randomUUID()
      await save((state) => {
        const { row, member, teamEpoch } = resolve(state, p.memberId)
        const child = messageEntry(room, member, workId,
          p.criteria ? p.text + '\n\n验收条件\n' + p.criteria : p.text, Date.now())
        child.originId = id
        child.reportTo = memberId
        child.cooperation = {
          contact: parent.post?.contact,
          teamEpoch,
          rootId: id,
          workId,
          phase: 'work',
          leadId: memberId,
          workerId: member.id,
          duty: row.duty,
        }
        return { ...state, entries: [...state.entries, child] }
      })
      return workId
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
              text: '',
              memberId,
              actor: actor(recipient(state.members, memberId)),
              roomId,
              question: true,
              post: parent.post?.contact ? { id: questionId, contact: true } : undefined,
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
    read(workId) {
      const state = load()
      const current = scope(state)
      const allowed = new Set(choices.filter(c => valid(state, current, c)).map(c => c.member.id))
      return deliveryStatus(state, roomId, memberId, workId, parent.relay ? id : undefined, allowed)
    },
  }
}

// The project handles are local to this invocation. Never accept a room or directory from a tool.
export function coordinatorTools(
  parent: Entry,
  load: () => Snapshot,
  save: Save,
  permissions?: () => Record<string, { permission: boolean }>,
  projectIds?: Map<string, string>,
): LeadTools {
  const initial = load()
  const master = initial.rooms.find(r => r.id === parent.roomId)!
  if (!isCoordinator(master) || parent.relay) throw Error('只有跨项目助理可以把工作交给项目')
  const shared = leadTools(parent, load, save)
  const active = turnScope(parent, master)
  const targets = (master.coordinated ?? [])
    .filter(id => granted(parent, master, 'scope', id))
    .map(id => initial.rooms.find(r => r.id === id)!)
  const labels = coordinatorProjectLabels(initial.rooms, targets)
  const choices = targets.map(room => {
    // Preserve the enum advertised to a connected client. An alias never
    // grants access: the current turn must independently allow the target.
    const projectId = projectIds?.get(room.id) ?? 'p-' + crypto.randomUUID()
    projectIds?.set(room.id,projectId)
    const scopeEpoch = epoch(master, 'scope', room.id)
    const name = labels.get(projectKey(room))!
    const ids = new Set([room.leadId, ...(room.team ?? []).map(row => row.memberId)])
    const members = [...ids].filter(Boolean).map(id => {
      const member = recipient(initial.members, id)
      const row = room.team?.find(a => a.memberId === id)
      return sanitizeRosterText([id, member.name, id === room.leadId && '项目负责人', row?.duty,
        member.canWrite && room.project && member.driver !== 'local' ? '可操作项目' : '仅讨论']
        .filter(Boolean).join(' '))
    })
    const label = [projectId, name, !room.leadId && '未指定项目负责人，请点名', ...members].filter(Boolean).join(' | ')
    return { projectId, name, scopeEpoch, room, root: room.project?.root, ids, label }
  })
  function resolve(state: Snapshot, projectId?: string, memberId?: string) {
    active(state)
    const choice = choices.find(c => c.projectId === projectId)
    if (!choice) throw new UnknownRecipient('请选择已勾选项目')
    const { room, ids, scopeEpoch } = choice
    const to = memberId === undefined ? room.leadId : memberId
    if (!to) throw new UnknownRecipient('尚未指定项目负责人，请选择一位项目成员')
    if (!ids.has(to)) throw new UnknownRecipient('请指定项目内成员')
    const row = to === room.leadId ? undefined : room.team?.find(a => a.memberId === to)
    const member = recipient(initial.members, to)
    const relay: Omit<Relay, 'id'> = {
      scopeEpoch, rootId: parent.id, masterRoomId: master.id, masterLeadId: parent.memberId,
      masterLeadVersion: parent.actor?.version, targetRoomId: room.id, targetRoot: choice.root, targetLabel: choice.name,
      targetMemberId: to, targetVersion: member.persona?.version,
      mode: row ? 'member' : 'lead', phase: 'dispatch', duty: row?.duty,
    }
    const target = state.rooms.find(r => r.id === room.id)
    const teamEpoch = epoch(room, 'team', to)
    if (!target ||
        (row ? epoch(target, 'team', to) !== teamEpoch : leadEpoch(target) !== leadEpoch(room)) ||
        !stillCoordinated(state, relay))
      throw Error('项目范围或分工已更改')
    return { choice, target, member, row, relay, teamEpoch }
  }
  return {
    ...shared,
    projectIds: choices.map(c => c.projectId),
    roster: choices.map(c => c.label).join('\n'),
    describeCall(name, input) {
      if (name !== 'send_to_project') return
      return describe(name, input, (memberId, projectId) => {
        const { choice, member } = resolve(load(), projectId, memberId)
        if (choices.some(c => c !== choice && c.name === choice.name)) return
        const label = sanitizeRosterText(member.name)
        if (!label || !choice.name) return
        return choice.name + ' · ' + label
      })
    },
    async sendProject({ projectId, memberId, text, criteria }) {
      const id = crypto.randomUUID()
      await save(state => {
        const { target: room, member: { id: to }, row, relay, teamEpoch } = resolve(state, projectId, memberId)
        const dispatch = messageEntry(room, recipient(state.members, to), id,
          criteria ? text + '\n\n验收条件\n' + criteria : text, Date.now())
        dispatch.relay = { ...relay, id }
        if (row) dispatch.cooperation = {
          teamEpoch, rootId: id, workId: id, workerId: to, leadId: room.leadId, phase: 'work',
          duty: row.duty,
        }
        return { ...state, entries: [...state.entries, dispatch] }
      })
      return id
    },
    read(filter) {
      const state = load()
      const current = active(state)
      const lines: string[] = []
      const summaries = relaySummaries(state.entries, permissions?.())
      for (const dispatch of state.entries) {
        const r = dispatch.relay
        if (r?.phase !== 'dispatch' || r.masterRoomId !== master.id || (filter && filter !== r.id) || !stillCoordinated(state, r)) continue
        const choice = choices.find(c => c.room.id === r.targetRoomId && c.root === r.targetRoot)
        if (!choice || choice.scopeEpoch !== epoch(current, 'scope', r.targetRoomId)) continue
        const { activeEntry: e, status, progress } = summaries.get(dispatch.id)!
        const line = [r.targetLabel, recipient(state.members, r.targetMemberId).name,
          e.memberId !== r.targetMemberId && recipient(state.members, e.memberId).name,
          e.cooperation?.workerId === e.memberId && e.cooperation.duty, deliveryStage(e), statusLabel(e, status), progress].filter(Boolean).join(' · ')
        lines.push(sanitizeRosterText(withoutPaths(line, r.targetRoot)))
      }
      return lines.slice(-20).join('\n') || '尚未交接'
    },
  }
}
