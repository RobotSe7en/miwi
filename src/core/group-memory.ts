import { readOnlyTurn } from './scheduling.ts'
import type { Entry, GroupPlan, Member, Room, Snapshot } from './model.ts'
import { messageApproval } from './approval.ts'
import { visibleReply } from './message-text.ts'
import { authorName } from './routing.ts'
import { stillGranted } from './team.ts'

type Source = NonNullable<GroupPlan['sources']>[number]
export interface GroupMaterial {
  source: Source
  kind: '用户原话' | '群负责人建议' | '成员答复'
  author: string
  text: string
}

// Speaking independently never inherits the chair's view of other members.
// A chair's authority comes from the delivery, not the native session.
export function chairTurn(row: Entry) {
  if (!row.post?.group || row.post.contact) return false
  if (row.task) return row.task.phase === 'help' && row.memberId === row.task.ownerId
  return (
    row.role === 'arrange' ||
    row.role === 'moderate' ||
    row.role === 'conclude' ||
    (!row.role && !row.post.sender)
  )
}

function activity(row: Entry) {
  if (!row.post?.group) return
  if (chairTurn(row)) return 'host'
  if (row.task?.phase === 'peer_reply') return
  if (row.task) return 'task-' + row.task.workId + '-' + row.task.phase
  switch (row.role) {
    case 'opinion':
    case 'respond':
      return 'panel'
    case 'individual':
    case undefined:
      return 'member'
  }
}

export function sameGroupScope(row: Entry, current: Entry, room: Room) {
  return (
    row.roomId === current.roomId &&
    row.post?.group &&
    row.post.paired === current.post?.paired &&
    (row.post.authority ?? 0) === (current.post?.authority ?? 0) &&
    (row.post.groupVersion ?? 0) >=
      (room.chat?.joined?.[current.memberId] ?? room.chat?.version ?? 0)
  )
}

export function actorSession(entry: Entry, room: Room, member: Member, entries: Entry[]) {
  const kind = activity(entry)
  if (!kind || !room.chat?.participants?.includes(entry.memberId)) return
  const since = room.chat.joined?.[entry.memberId] ?? room.chat.version
  // This actor has one handle for an uninterrupted series of compatible
  // deliveries. Never reuse a directory belonging to a failed attempt.
  const epoch = entry.post?.phaseEpoch ?? 0
  const eligible = (e: Entry) =>
    (e.post?.phaseEpoch ?? 0) === epoch &&
    e.memberId === entry.memberId &&
    activity(e) === kind &&
    sameGroupScope(e, entry, room)
  const approval = messageApproval(entry, member, entries)
  let generation = entry.id
  let previous: Entry | undefined
  let append = false
  let introduced = false
  let guided = false
  const topic = entry.post?.panel?.rootId ?? entry.post?.id
  // Replies to an earlier message can be inserted after the next queued
  // question. The native thread follows completion order, not insertion order.
  const history = entries.filter(
    (row) => row.id !== entry.id && row.status !== 'queued' && eligible(row),
  )
  if (kind === 'host') history.sort((a, b) => a.updatedAt - b.updatedAt)
  for (let i = history.length - 1; i >= 0; i--) {
    const row = history[i]!
    const sameTopic = (row.post?.panel?.rootId ?? row.post?.id) === topic
    if (!sameTopic && entry.post?.context) break
    if (!sameTopic && row.post?.context === 'independent') continue
    if (
      entry.role === 'respond' &&
      entry.post?.context === 'fresh' &&
      row.post?.context !== 'fresh'
    )
      break
    if (kind !== 'host' && readOnlyTurn(row) !== readOnlyTurn(entry)) break
    if (
      row.status !== 'done' ||
      row.actor?.version !== entry.actor?.version ||
      messageApproval(row, member, entries) !== approval
    )
      break
    previous ??= row
    if (
      (kind === 'host'
        ? row.project && row.project.root !== room.project?.root
        : row.project?.root !== entry.project?.root) ||
      (entry.post!.authority ?? 0) !== (room.authority?.seq ?? 0)
    )
      break
    generation = row.id
    append = true
    if (kind === 'host') {
      introduced ||= !row.role
      guided ||= row.role !== 'arrange' && !row.task && !row.post?.implementation
    }
    if (row.post?.context === 'fresh') break
  }
  const key = ['group', since, ...(epoch ? ['e' + epoch] : []), kind, generation].join('-')
  return { key, append, previous, introduced, guided }
}

export function groupPlan(entry: Entry, entries: Entry[]) {
  const root = entry.post?.panel?.rootId
  return root
    ? entries.findLast((e) => e.post?.id === root && e.role === 'arrange' && e.status === 'done')
        ?.plan
    : undefined
}

// One immutable source per published message. A plan stores references to
// exact versions, so the original evidence remains readable after restart.
export function groupMaterials(entry: Entry, state: Snapshot) {
  const room = state.rooms.find((r) => r.id === entry.roomId)
  const root = entry.post?.panel?.rootId ?? entry.post?.id
  if (!room?.chat?.participants || room.chat.memberId !== entry.memberId || !root) return []
  if (!entry.post?.group || entry.post.authority !== (room.authority?.seq ?? 0)) return []
  const joined = room.chat.joined?.[entry.memberId]
  const materials: GroupMaterial[] = []
  if (entry.post.context) return materials
  const users = new Set<string>()
  const members = new Map(state.members.map((m) => [m.id, m]))
  const completed = state.entries.filter(
    (row) => row.roomId === entry.roomId && row.status === 'done',
  )
  for (const row of completed.sort((a, b) => a.updatedAt - b.updatedAt)) {
    if (
      row.post?.context === 'independent' ||
      !row.post ||
      row.post.contact ||
      row.cooperation ||
      row.relay ||
      row.reportTo ||
      row.reportIds ||
      row.question
    )
      continue
    if (row.post.group) {
      if (!sameGroupScope(row, entry, room)) continue
    } else {
      // Promotion advances the chat version once. Later invitations preserve
      // the owner's join version, while a change of owner or identity resets it.
      if (
        row.memberId !== entry.memberId ||
        row.actor?.version !== entry.actor?.version ||
        row.post.groupVersion === undefined ||
        row.post.groupVersion + 1 !== joined ||
        row.post.authority !== entry.post.authority ||
        row.grant?.paired !== entry.post.paired ||
        (row.grant && !stillGranted(room, row.grant))
      )
        continue
    }
    const origin = row.post.panel?.rootId ?? row.post.id
    if (origin === root) continue
    // A retry has its own delivery ID. Record the first successful copy of
    // the question once, before any answers associated with the same post.
    if (!users.has(origin) && row.post.id === origin && !row.post.sender && row.text) {
      users.add(origin)
      materials.push({
        source: { entryId: row.id, version: row.version, part: 'text' },
        kind: '用户原话',
        author: '用户',
        text: row.text,
      })
    }
    if (
      row.role === 'arrange' ||
      row.role === 'audit' ||
      row.role === 'opinion' ||
      row.role === 'respond' ||
      row.role === 'alternative' ||
      (!users.has(origin) && !row.post.sender)
    )
      continue
    if (row.post.panel && row.post.sender && row.role !== 'conclude') continue
    if (
      (row.role === 'moderate' || row.role === 'conclude') &&
      state.entries.some((e) => e.post?.sender?.entryId === row.id)
    )
      continue
    const result = visibleReply(row.result).trim()
    if (!result) continue
    const author = members.get(row.memberId)
    materials.push({
      source: { entryId: row.id, version: row.version, part: 'result' },
      kind: row.memberId === entry.memberId ? '群负责人建议' : '成员答复',
      author: author ? authorName(author, row) : (row.actor?.name ?? '成员'),
      text: result,
    })
  }
  return materials
}

export function handedMaterials(plan: GroupPlan | undefined, entries: Entry[]) {
  return (
    plan?.sources?.flatMap((source) => {
      const row = entries.find(
        (e) => e.id === source.entryId && e.version === source.version && e.status === 'done',
      )
      if (!row) return []
      return [
        {
          kind: source.part === 'text' ? '用户原话' : '已公开的答复',
          text: source.part === 'text' ? row.text : visibleReply(row.result),
        },
      ]
    }) ?? []
  )
}
