import { taskBlocked } from './task-state.ts'
import type { Entry, Member, Room } from './model.ts'

type Intent = Pick<Entry, 'project' | 'roomId' | 'memberId' | 'role' | 'task'>
export function nativeReadOnly(entry: Intent, member?: Member) {
  return (
    member?.driver === 'codex' &&
    ['arrange', 'opinion', 'moderate', 'respond', 'conclude', 'alternative'].includes(
      entry.role ?? '',
    )
  )
}

function blocker(held: Entry[], candidate: Intent, members: Member[]) {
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
          active.task?.workspace?.mode === 'isolated' &&
          active.task.phase === 'work' &&
          candidate.task?.phase === 'work' &&
          active.task.batchId === candidate.task.batchId
        ) &&
        !(
          active.status === 'running' &&
          nativeReadOnly(candidate, target) &&
          nativeReadOnly(
            active,
            members.find((m) => m.id === active.memberId),
          )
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
  contact = false,
) {
  const owner = room.chat?.participants ? room.chat.memberId : to.id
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
  return entry.task?.phase === 'work' || entry.role === 'opinion' || entry.role === 'individual'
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
function* schedule(entries: Entry[], members: Member[]) {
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
      owner: blocker(held, candidate, members),
      limited: full && independentReply(candidate),
    }
    held.push(candidate)
  }
}

export function queuedBlockers(entries: Entry[], members: Member[]) {
  const waits = new Map<string, Entry>()
  for (const { candidate, owner } of schedule(entries, members))
    if (owner) waits.set(candidate.id, owner)
  return waits
}

// A queued prompt must never be sent as steering to a busy session.
export function nextReady(entries: Entry[], members: Member[] = []): Entry | undefined {
  for (const { candidate, owner, limited } of schedule(entries, members))
    if (!owner && !limited) return candidate
}
