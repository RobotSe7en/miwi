import type { Entry, Room, Snapshot } from './model.ts'
import { projectKey } from './labels.ts'
import { canDelegate, projectLeadId } from './team.ts'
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
