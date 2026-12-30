import { projectLeadId, teamIds } from './team.ts'
import { approvalProvider, checkApproval } from './approval.ts'
import type { Entry, Member, Snapshot } from './model.ts'

// A structured recipient is mandatory. Text, including @ mentions, is opaque.
export function recipient(members: Member[], id: string, confirmedVersion?: number): Member {
  const member = members.find((item) => item.id === id && !item.archived)
  if (!member) throw new Error('成员不存在或已停用')
  if (confirmedVersion !== undefined && confirmedVersion !== (member.persona?.version ?? 0))
    throw Error('角色已更新，请确认后再发送')
  return member
}

export function normalizeMemberName(name: string) {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function memberNameProblem(members: Member[], raw: string, exceptId?: string): string | undefined {
  if (!raw.trim()) return '请输入成员名称'
  if (raw.trim().length > 56) return '名称不能超过 56 个字符'
  if (/[@|\r\n\t]/.test(raw)) return '名称不能包含 @、竖线或换行'
  const key = normalizeMemberName(raw)
  if (members.some(m => !m.archived && m.id !== exceptId && normalizeMemberName(m.name) === key))
    return '已有同名成员，请使用不同的显示名'
}

export function checkMemberName(state: Snapshot, name: string, except?: string) {
  const problem = memberNameProblem(state.members, name, except)
  if (problem) throw Error(problem)
}

export function actor(member: Member) {
  return (
    member.persona && {
      name: member.name,
      version: member.persona.version,
      model: member.model,
      effort: member.persona.effort,
      approval: member.persona.approval,
    }
  )
}

export function authorName(member: Member, entry: Entry) {
  return entry.actor?.name ?? member.persona?.originalName ?? member.name
}

export function savePersona(
  state: Snapshot,
  profile: {
    memberId: string
    version: number
    name: string
    instructions: string
    model?: string
    effort?: string
    approval?: string
  },
  newId?: string,
): Snapshot {
  const { memberId: from, name, instructions } = profile
  const base = recipient(state.members, from, profile.version)
  const model = (profile.model ?? base.model) || undefined
  const effort = (profile.effort ?? base.persona?.effort) || undefined
  const approval = (newId ? profile.approval : profile.approval ?? base.persona?.approval) || undefined
  checkApproval(approvalProvider(base), approval)
  if (base.driver === 'local' && (!model || model.toLowerCase().includes('cloud')))
    throw Error('请选择已安装的本机模型')
  if (effort && (base.driver === 'local' || base.driver === 'pi'))
    throw Error('此程序未提供思考强度')
  checkMemberName(state, name, newId ? undefined : from)
  if (!newId) {
    if (
      base.name === name &&
      (base.persona?.instructions || '') === instructions &&
      model === base.model &&
      effort === base.persona?.effort &&
      approval === base.persona?.approval
    )
      return state
    if (inUse(state, from)) throw Error('还有未完成的消息，请在执行结束后修改角色')
  }
  const member: Member = {
    ...base,
    id: newId ?? from,
    name,
    model,
    persona: {
      instructions,
      effort,
      approval,
      version: newId ? 1 : (base.persona?.version ?? 0) + 1,
      originalName: newId ? name : (base.persona?.originalName ?? base.name),
    },
  }
  const members = newId
    ? [...state.members, member]
    : state.members.map((m) => (m.id === from ? member : m))
  return { ...state, members }
}

export function inUse(state: Snapshot, id: string) {
  const activeRoots = new Set(state.entries.flatMap(e =>
    e.cooperation && ['queued', 'running', 'stopping', 'unknown'].includes(e.status)
      ? [e.cooperation.rootId] : []))
  return state.entries.some(
    (e) =>
      (e.memberId === id ||
        e.post?.panel?.ownerId === id ||
        e.post?.panel?.invited.some(m => m.memberId === id) ||
        e.reportTo === id ||
        e.relay?.masterLeadId === id ||
        e.relay?.targetMemberId === id ||
        e.cooperation?.workerId === id ||
        e.cooperation?.leadId === id) &&
      (['queued', 'running', 'stopping', 'unknown'].includes(e.status) ||
        (!!e.relay && activeRoots.has(e.id))),
  )
}

export function assignmentRooms(rooms: Snapshot['rooms'], roleIds: string[]) {
  return rooms.filter(room => {
    const assigned = teamIds(room)
    return roleIds.some((id) => assigned.has(id) || projectLeadId(room) === id)
  })
}

export function retire(state: Snapshot, id: string, version:number) {
  const target = recipient(state.members, id,version)
  if (assignmentRooms(state.rooms, [id]).length)
    throw new Error('成员仍在项目中担任角色或负责跨项目协调，请先更换')
  if (inUse(state, id)) {
    throw new Error('成员还有未完成的消息')
  }
  return {
    ...state,
    members: state.members.map((m) => (m === target ? { ...m, archived: true } : m)),
  }
}
