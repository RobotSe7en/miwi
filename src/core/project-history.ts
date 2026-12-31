import type { Entry, Member, Room, Snapshot } from './model.ts'
import { projectKey } from './labels.ts'
import { canDelegate, participants, projectLeadId, teamIds } from './team.ts'
import { inUse } from './routing.ts'
import { DEFAULT_COORDINATOR_ID, isCoordinator } from './rooms.ts'

// Describe the saved project policy, independently of the chat chosen for
// receiving assignments. An unstaffed assistant cannot perform a lookup.
export function chatReaders(state: Snapshot, target: Room) {
  const people = new Map(
    state.members.filter((m) => !m.archived && canDelegate(m)).map((m) => [m.id, m.name]),
  )
  const owner = people.get(projectLeadId(target))
  const result = owner ? [owner] : []
  const key = projectKey(target)
  const ids = new Set(
    state.rooms.filter((r) => !isCoordinator(r) && projectKey(r) === key).map((r) => r.id),
  )
  for (const room of state.rooms) {
    if (!isCoordinator(room) || !people.has(room.leadId)) continue
    if (room.id === DEFAULT_COORDINATOR_ID || room.coordinated?.some((id) => ids.has(id)))
      result.push(room.name)
  }
  return result
}

export function authorizedProject(state: Snapshot, origin: Room, target: Room) {
  if (isCoordinator(target)) return false
  if (!isCoordinator(origin)) return projectKey(origin) === projectKey(target)
  return state.rooms.some(
    (r) => origin.coordinated?.includes(r.id) && projectKey(r) === projectKey(target),
  )
}

export function roleEditProblem(state: Snapshot, origin: Room, member: Member) {
  if (member.id === origin.leadId) return '不能在执行中修改自己的角色'
  if (inUse(state, member.id)) return '角色还有未完成的消息，请在执行结束后修改'
  const assistant = isCoordinator(origin)
  const creator = member.persona?.createdBy
  if (!assistant && !creator) return '项目负责人只能修改工具创建的角色，请让助理修改'
  const assigned = state.rooms.filter(
    (room) => teamIds(room).has(member.id) || participants(room).includes(member.id),
  )
  if (assigned.some((room) => !authorizedProject(state, origin, room)))
    return '角色还用于管理范围外的项目或助理，请在角色库修改'
  if (!assistant && !assigned.length && creator !== origin.leadId)
    return '此角色不属于当前项目，请让助理修改'
}

export function canRead(state: Snapshot, origin: Room, caller: Entry, target: Room) {
  if (target.id === origin.id) return true
  if (caller.blindBatchId || isCoordinator(target)) return false
  if (caller.paired)
    return (
      caller.paired === 'all' && target.kind === 'dm' && projectKey(origin) === projectKey(target)
    )
  return (
    caller.memberId === origin.leadId &&
    (origin.id === DEFAULT_COORDINATOR_ID || authorizedProject(state, origin, target))
  )
}
