import { projectLeadId } from './team.ts'
import { taskBlocked } from './task-state.ts'
import type { Driver, Entry, Member, Room } from './model.ts'

type Intent = Pick<Entry, 'project' | 'roomId' | 'memberId' | 'role' | 'task' | 'post'>
export function readOnlyTurn(entry: Intent) {
  return (
    entry.task?.phase === 'peer_reply' ||
    ['arrange', 'opinion', 'moderate', 'respond', 'conclude', 'alternative'].includes(
      entry.role ?? '',
    )
  )
}

export function nativeReadOnly(entry: Intent, member: Member | undefined, drivers: readonly Driver[]) {
  return !!member && drivers.includes(member.driver) && readOnlyTurn(entry)
}

// In a single review round, one participant may retain its native permissions.
// Every other reader must have an enforced read-only workspace. A second
// potential writer still conflicts with the first, in either invitation order.
function sharedReview(
  active: Entry, candidate: Intent, members: Member[], target: Member | undefined,
  drivers: readonly Driver[],
) {
  // A queued member reserves its turn for conflicting jobs only. A reader in
  // this round can start while a second potential writer waits for the first.
  if (active.status !== 'running' && active.status !== 'queued') return false
  const reader = nativeReadOnly(candidate, target, drivers)
  const otherReader = nativeReadOnly(active, members.find((m) => m.id === active.memberId), drivers)
  if (reader && otherReader && active.status === 'running') return true
  return (
    (reader || otherReader) &&
    (candidate.role === 'opinion' || candidate.role === 'respond') &&
    active.role === candidate.role &&
    active.roomId === candidate.roomId &&
    !!candidate.post?.panel &&
    active.post?.panel?.rootId === candidate.post.panel.rootId &&
    active.post.id === candidate.post.id
  )
}

function blocker(held: Entry[], candidate: Intent, members: Member[], drivers: readonly Driver[] = []) {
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
          active.status === 'running' &&
          active.project.kind !== 'folder' &&
          active.task &&
          candidate.task &&
          active.task.batchId === candidate.task.batchId &&
          ((active.task.phase === 'work' &&
            active.task.workspace?.mode === 'isolated' &&
            (candidate.task.phase === 'work' || candidate.task.phase === 'peer_reply')) ||
            (active.task.phase === 'peer_reply' &&
              candidate.task.phase === 'work' &&
              candidate.task.workspace?.mode === 'isolated'))
        ) &&
        !sharedReview(active, candidate, members, target, drivers)),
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
  contact = false,
) {
  const owner = projectLeadId(room)
  const group = !contact && (!!room.chat?.participants || mentions.some((m) => m.id !== to.id))
  const deciding = group && mentions.some((m) => m.id !== owner)
  const target = group ? (members.find((m) => m.id === owner) ?? to) : to
  if (group) {
    const earlier = entries.find(
      (e) =>
        e.roomId === room.id &&
        e.post?.group &&
        (occupied(e) || (e.status === 'queued' && !taskBlocked(e, entries))),
    )
    if (earlier) return earlier
  }
  return blocker(
    [...entries.filter(occupied), ...waiting(entries)],
    {
      memberId: target.id,
      roomId: room.id,
      project: deciding ? undefined : messageProject(target, room),
    },
    members,
  )
}

function waiting(entries: Entry[]) {
  return entries
    .filter((e) => e.status === 'queued' && !taskBlocked(e, entries))
    .sort((a, b) => a.updatedAt - b.updatedAt)
}

// A single group message can invite dozens of roles, each starting a local
// program. Limit automatic fan-out without serializing unrelated chats.
const parallelReplies = 4
function independentReply(entry: Entry) {
  return (
    entry.task?.phase === 'work' ||
    entry.task?.phase === 'peer_reply' ||
    entry.role === 'respond' ||
    entry.role === 'opinion' ||
    entry.role === 'individual'
  )
}

// A question reserves its place in the coordinator's inbox through all
// deliveries. Its replies may have been appended after the next user post.
// Do not let the waiting post reserve a directory needed by those replies.
function groupFronts(entries: Entry[]) {
  const pending = new Map<string, Entry>()
  for (const e of entries) {
    if (!e.post?.group || (!occupied(e) && e.status !== 'queued')) continue
    if (e.status === 'queued' && taskBlocked(e, entries)) continue
    const root = groupRoot(e)
    if (!pending.has(root)) pending.set(root, e)
  }
  const first = new Map<string, Entry>()
  if (pending.size)
    for (const e of entries) {
      const active = pending.get(e.id)
      if (active && !first.has(e.roomId)) first.set(e.roomId, active)
    }
  return first
}

function groupRoot(e: Entry) {
  return e.task?.batchId ?? e.post?.panel?.rootId ?? e.post?.sender?.entryId ?? e.post?.id ?? e.id
}

// The scheduler and the UI must agree even while a previous turn is
// stopping or needs reconciliation. A waiting turn keeps its FIFO position.
function* schedule(entries: Entry[], members: Member[], drivers?: readonly Driver[]) {
  const first = groupFronts(entries)
  const held = entries.filter(occupied)
  const full =
    held.filter((e) => e.status !== 'unknown' && independentReply(e)).length >= parallelReplies
  for (const candidate of waiting(entries)) {
    const turn = candidate.post?.group && first.get(candidate.roomId)
    if (turn && groupRoot(turn) !== groupRoot(candidate)) {
      yield { candidate, owner: turn, limited: false }
      continue
    }
    yield {
      candidate,
      owner: blocker(held, candidate, members, drivers),
      limited: full && independentReply(candidate),
    }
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
export function nextReady(entries: Entry[], members: Member[] = [], drivers?: readonly Driver[]): Entry | undefined {
  for (const { candidate, owner, limited } of schedule(entries, members, drivers))
    if (!owner && !limited) return candidate
}
