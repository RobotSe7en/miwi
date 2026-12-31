import type { Driver, Entry, Member, Room } from './model.ts'

type Intent = Pick<Entry, 'project' | 'roomId' | 'memberId' | 'readOnly'>
export function nativeReadOnly(
  entry: Intent,
  member: Member | undefined,
  drivers: readonly Driver[],
) {
  return entry.readOnly && !!member && drivers.includes(member.driver)
}

function blocker(
  held: Entry[],
  candidate: Intent,
  members: Member[],
  drivers: readonly Driver[] = [],
) {
  const target = members.find((m) => m.id === candidate.memberId)
  function differentProfile(active: Entry) {
    if (!target || target.driver === 'local') return false
    const other = members.find((m) => m.id === active.memberId)
    return (
      other?.driver === target.driver &&
      other.home !== target.home &&
      (target.driver !== 'acp' || other.executable === target.executable)
    )
  }
  return held.find(
    (active) =>
      differentProfile(active) ||
      (active.roomId === candidate.roomId && active.memberId === candidate.memberId) ||
      (active.project &&
        candidate.project &&
        active.project.root === candidate.project.root &&
        !(
          nativeReadOnly(
            active,
            members.find((m) => m.id === active.memberId),
            drivers,
          ) && nativeReadOnly(candidate, target, drivers)
        )),
  )
}

export function messageProject(member: Member, room: Room) {
  if (!member.canWrite || member.driver === 'local' || !room.project) return
  if (!room.project.displayName) return room.project
  // The name belongs to navigation. A run only records its actual working directory.
  const { displayName, ...location } = room.project
  return location
}

function occupied(entry: Entry) {
  return ['running', 'stopping', 'unknown'].includes(entry.status)
}

// A new message goes after existing queued entries. The host remains authoritative.
export function messageBlocker(
  entries: Entry[],
  members: Member[],
  room: Room,
  to: Member,
  mentions: Member[] = [],
  drivers: readonly Driver[] = [],
  allowWrite = false,
) {
  const held = [...entries.filter(occupied), ...waiting(entries)]
  for (const member of mentions.length ? mentions : [to]) {
    const owner = blocker(
      held,
      {
        memberId: member.id,
        roomId: room.id,
        project: messageProject(member, room),
        readOnly: (mentions.length >= 2 && !allowWrite) || !room.project,
      },
      members,
      drivers,
    )
    if (owner) return owner
  }
}
function waiting(entries: Entry[]) {
  return entries
    .filter((e) => e.status === 'queued' && !e.waitingUser)
    .sort((a, b) => a.updatedAt - b.updatedAt)
}
const parallelReplies = 4
function* schedule(entries: Entry[], members: Member[], drivers?: readonly Driver[]) {
  const held = entries.filter(occupied)
  const full = held.filter((e) => e.status !== 'unknown').length >= parallelReplies
  for (const candidate of waiting(entries)) {
    yield { candidate, owner: blocker(held, candidate, members, drivers), limited: full }
    held.push(candidate)
  }
}

export function queuedBlockers(entries: Entry[], members: Member[], drivers?: readonly Driver[]) {
  const waits = new Map<string, Entry>()
  for (const { candidate, owner } of schedule(entries, members, drivers))
    if (owner) waits.set(candidate.id, owner)
  return waits
}

// A queued prompt must never be sent as steering to a busy session.
export function nextReady(
  entries: Entry[],
  members: Member[] = [],
  drivers?: readonly Driver[],
): Entry | undefined {
  for (const { candidate, owner, limited } of schedule(entries, members, drivers))
    if (!owner && !limited) return candidate
}
