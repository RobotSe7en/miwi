import type { Member, Room, Snapshot } from './model.ts'

// A structured recipient is mandatory. Text, including @ mentions, is opaque.
export function recipient(members: Member[], id: string, write = false): Member {
  const member = members.find((item) => item.id === id && !item.archived)
  if (!member) throw new Error('成员不存在或已停用')
  if (write && !member.canWrite) throw new Error('该成员只支持讨论')
  return member
}

export function rolesOf(room: Room) {
  return [room.leadId, room.designerId, room.executorId, room.reviewerId]
}

// A real lead and the composer see the same team. Demo members can still be
// deliberately assigned through project settings.
export function participants(members: Member[], room: Room) {
  const realLead = members.find((m) => m.id === room.leadId)?.driver
  const assigned = rolesOf(room)
  return members.filter((m) => !m.archived && (!realLead || m.driver || assigned.includes(m.id)))
}

export function retire(state: Snapshot, id: string) {
  const target = recipient(state.members, id)
  if (state.rooms.some((room) => rolesOf(room).includes(id)))
    throw new Error('成员仍在项目中担任角色，请先更换')
  if (
    state.entries.some(
      (e) =>
        (e.memberId === id || e.reportTo === id) &&
        ['draft', 'queued', 'running', 'stopping', 'unknown'].includes(e.status),
    )
  ) {
    throw new Error('成员还有待处理的消息或任务')
  }
  return {
    ...state,
    members: state.members.map((m) => (m === target ? { ...m, archived: true } : m)),
  }
}
