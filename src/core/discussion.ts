import { messageEntry } from './chat.ts'
import type {
  Entry,
  Member,
  Post,
  Quotation,
  Room,
  Snapshot,
  GroupPlan,
  References,
} from './model.ts'
import { visibleReply } from './message-text.ts'
import { authorName, recipient } from './routing.ts'
import { stop } from './turns.ts'

export type Followup =
  | {
      kind: 'question'
      memberId: string
      text: string
      quote?: Quotation
      references?: References
      fresh?: boolean
    }
  | { kind: 'alternative'; memberId: string }
  | { kind: 'converge'; memberIds: string[]; text: string; references: References }
export const maxQuestions = 2

// A follow-up replaces the chair’s narration in the transcript.
export function discussionRecord(entries: Entry[]) {
  const asked = new Map<string, Entry>()
  for (const row of entries) {
    const { post } = row
    if (!post?.panel) continue
    if (post.sender && post.id === row.id && (row.role === 'respond' || row.role === 'alternative'))
      asked.set(post.sender.entryId, row)
  }
  return { asked }
}

export function ownOpinion(entry: Entry, entries: Entry[]) {
  const root = entry.post?.panel?.rootId
  if (!root) return
  return entries.findLast(
    (e) =>
      e.roomId === entry.roomId &&
      e.post?.panel?.rootId === root &&
      e.role === 'opinion' &&
      e.status === 'done' &&
      e.memberId === entry.memberId,
  )
}

// Only the original addressed follow-up can append. An interrupted attempt
// may already have written a partial answer into the provider's session.
export function discussionParent(entry: Entry, entries: Entry[]) {
  if (entry.role !== 'respond' || !entry.post) return
  const first = entries.find(
    (e) => e.role === 'respond' && e.post?.id === entry.post?.id && e.memberId === entry.memberId,
  )
  if (first && first.id !== entry.id) return
  const own = ownOpinion(entry, entries)
  if (
    own &&
    own.post?.groupVersion === entry.post.groupVersion &&
    own.actor?.version === entry.actor?.version &&
    own.project?.root === entry.project?.root
  )
    return own
}

// Only the moderator can reopen a discussion. Count distinct questions,
// not delivery attempts. A retry never creates another place at the table.
export function discussionCandidates(entry: Entry, entries: Entry[]) {
  const panel = entry.post?.panel
  if (
    !panel ||
    panel.ownerId !== entry.memberId ||
    (entry.role !== 'moderate' && entry.role !== 'conclude')
  )
    return []
  const questions = new Set<string>()
  const asked = new Set<string>()
  const absent = new Set<string>()
  for (const row of entries) {
    if (row.post?.panel?.rootId === panel.rootId && row.role === 'opinion') {
      if (row.inference?.absent) absent.add(row.memberId)
      else absent.delete(row.memberId)
    }
    if (
      row.post?.panel?.rootId !== panel.rootId ||
      (row.role !== 'respond' && row.role !== 'alternative')
    )
      continue
    if (row.post.sender?.entryId === entry.id) return []
    questions.add(row.post.id)
    asked.add(row.memberId)
  }
  if (questions.size >= maxQuestions) return []
  return panel.invited
    .map((m) => m.memberId)
    .filter((id) => id !== panel.ownerId && !asked.has(id) && !absent.has(id))
}

export function allowedFollowup(entry: Entry, entries: Entry[], followup: Followup) {
  const candidates = discussionCandidates(entry, entries)
  if (followup.kind === 'converge') {
    const ids = followup.memberIds
    return (
      entry.role === 'moderate' &&
      ids.length >= 2 &&
      new Set(ids).size === ids.length &&
      ids.every((id) => candidates.includes(id))
    )
  }
  return (
    (followup.kind !== 'alternative' || entry.role === 'moderate') &&
    candidates.includes(followup.memberId)
  )
}

export function citesDisagreement(room: Room, boardRefs?: string[]) {
  return room.board?.items.some(
    (i) => (i.section === 'dispute' || i.section === 'question') && boardRefs?.includes(i.id),
  )
}

// The owner chooses how to collaborate. Only the sender chooses who takes part.
export function arrange(
  room: Room,
  members: Member[],
  invited: Member[],
  post: Post,
  text: string,
  at: number,
) {
  const owner = recipient(members, room.chat!.memberId)
  const panel = {
    rootId: post.id,
    boardVersion: room.board?.version ?? 0,
    planVersion: room.publication?.version ?? 0,
    ownerId: owner.id,
    ownerVersion: owner.persona?.version ?? 0,
    invited: invited.map((m) => ({ memberId: m.id, version: m.persona?.version ?? 0 })),
  }
  const entry = messageEntry(room, owner, post.id, text, at, { post: { ...post, panel } })
  // Choosing a format needs only the question. It never occupies the project directory.
  entry.project = undefined
  entry.role = 'arrange'
  return entry
}

export function discussionOutcome(
  entry: Entry,
  output: { result: string; error?: string; followup?: Followup; plan?: GroupPlan },
) {
  if (output.error)
    return { result: entry.role === 'arrange' ? '' : output.result, error: output.error }
  if (entry.role === 'arrange') {
    return output.plan
      ? { result: '', plan: output.plan }
      : { result: '', error: '群负责人没有完成交接，尚未发送。请重试。' }
  }
  if (!output.followup && !visibleReply(output.result).trim())
    return { result: '', error: '没有收到有效答复，请重试。' }
  return { result: output.result }
}

export function panelCurrent(entry: Entry, room: Room, members: Member[]) {
  const panel = entry.post?.panel
  if (
    !panel ||
    room.chat?.memberId !== panel.ownerId ||
    (entry.post?.authority ?? 0) !== (room.authority?.seq ?? 0)
  )
    return false
  const matches = (id: string, version: number) =>
    room.chat!.participants?.includes(id) &&
    (room.chat!.joined?.[id] ?? room.chat!.version) <= entry.post!.groupVersion! &&
    members.some((m) => m.id === id && !m.archived && (m.persona?.version ?? 0) === version)
  return (
    matches(panel.ownerId, panel.ownerVersion) &&
    panel.invited.every((m) => matches(m.memberId, m.version))
  )
}

export function canRetryPanel(entry: Entry, room: Room, members: Member[], entries: Entry[]) {
  if (!panelCurrent(entry, room, members)) return false
  if (
    entry.inference?.absent &&
    entries.some(
      (e) =>
        e.post?.panel?.rootId === entry.post?.panel?.rootId &&
        (e.role === 'moderate' || e.role === 'conclude') &&
        e.createdAt >= entry.updatedAt,
    )
  )
    return false
  if ((entry.role === 'opinion' || entry.role === 'respond') && entry.status === 'stopped')
    return interruptedOpinions(entries, entry).at(-1) === entry
  return (
    entries.findLast(
      (e) =>
        e.post?.id === entry.post?.id && e.role === entry.role && e.memberId === entry.memberId,
    ) === entry
  )
}

export function discussionId(entry: Entry) {
  if (entry.role !== 'arrange' && entry.role !== 'individual') return entry.post?.panel?.rootId
}

export function stopDiscussion(state: Snapshot, entry: Entry, at: number): Snapshot {
  const root = discussionId(entry)
  if (!root || !['queued', 'running'].includes(entry.status)) throw Error('讨论已经结束')
  const entries = state.entries.map((row) =>
    discussionId(row) === root && (row.status === 'running' || row.status === 'queued')
      ? stop(row, at)
      : row,
  )
  return { ...state, entries }
}

function latestResponses(entries: Entry[], entry: Entry) {
  const latest = new Map<string, Entry>()
  for (const row of entries)
    if (row.post?.id === entry.post?.id && row.role === entry.role) latest.set(row.memberId, row)
  return [...latest.values()]
}

function interruptedOpinions(entries: Entry[], entry: Entry) {
  const rows = latestResponses(entries, entry)
  if (rows.some((e) => ['stopping', 'unknown', 'running', 'queued'].includes(e.status))) return []
  return rows.filter((e) => e.status === 'stopped')
}

export function resumeDiscussion(
  state: Snapshot,
  room: Room,
  entry: Entry,
  id: string,
  at: number,
) {
  const resumed = interruptedOpinions(state.entries, entry).map((row, i) => {
    const member = recipient(state.members, row.memberId)
    const next = messageEntry(room, member, i ? crypto.randomUUID() : id, row.text, at, {
      post: row.post,
    })
    next.role = row.role
    if (!row.project) next.project = undefined
    return next
  })
  return { ...state, entries: [...state.entries, ...resumed] }
}

// Each question is delivered only after the chair has finished. A final
// response with no follow-up ends the discussion in this transaction.
export function advanceDiscussion(
  state: Snapshot,
  entry: Entry,
  at: number,
  followup?: Followup,
): Snapshot {
  const post = entry.post
  const panel = post?.panel
  if (
    !post ||
    !panel ||
    (entry.status !== 'done' && !entry.inference?.absent) ||
    entry.role === 'individual'
  )
    return state
  const room = state.rooms.find((r) => r.id === entry.roomId)
  if (!room || !panelCurrent(entry, room, state.members)) return state
  const owner = recipient(state.members, panel.ownerId)
  const plan =
    entry.role === 'arrange'
      ? entry.plan
      : state.entries.findLast(
          (e) => e.post?.id === panel.rootId && e.role === 'arrange' && e.status === 'done',
        )?.plan
  if (!plan) return state
  const delivery = (
    member: Member,
    role: Entry['role'],
    source = post,
    text = '',
    id = crypto.randomUUID(),
  ): Entry => {
    const row = messageEntry(room, member, id, text, at, { post: source })
    row.role = role
    if (role === 'respond') {
      // A targeted reply may continue its author's workspace, never another
      // directory or a project that the first turn did not have.
      if (!discussionParent(row, state.entries)) row.project = undefined
    } else if (
      !plan.workspace ||
      role === 'alternative' ||
      ((role === 'moderate' || role === 'conclude') &&
        state.entries.some((e) => e.post?.panel?.rootId === panel.rootId && e.status === 'unknown'))
    )
      row.project = undefined
    return row
  }
  const append = (...next: Entry[]) => ({ ...state, entries: [...state.entries, ...next] })
  switch (entry.role) {
    case 'arrange': {
      const role = plan.mode === 'discuss' ? 'opinion' : 'individual'
      return append(
        ...panel.invited.map((m) => delivery(recipient(state.members, m.memberId), role)),
      )
    }
    case 'opinion':
    case 'respond': {
      const received = latestResponses(state.entries, entry)
      const initial = entry.role === 'opinion'
      const next = initial ? 'moderate' : 'conclude'
      if (
        (!initial || received.length === panel.invited.length) &&
        !state.entries.some((e) => e.post?.id === post.id && e.role === next) &&
        received.some((e) => e.status === 'done') &&
        received.every(
          (e) => e.status === 'done' || (e.inference?.absent && e.status !== 'stopping'),
        )
      )
        return append(delivery(owner, next))
      return state
    }
    case 'moderate':
    case 'conclude': {
      if (entry.memberId !== owner.id || !followup) return state
      if (!allowedFollowup(entry, state.entries, followup)) return state
      const id = crypto.randomUUID()
      const sender = { entryId: entry.id, memberId: owner.id, name: authorName(owner, entry) }
      const question = {
        id,
        group: true,
        approvals: post.approvals,
        authority: post.authority,
        paired: post.paired,
        groupVersion: post.groupVersion,
        phaseEpoch: post.phaseEpoch,
        panel,
        sender,
        context: followup.kind === 'question' && followup.fresh ? ('fresh' as const) : post.context,
        ...(followup.kind !== 'alternative' && followup.references),
        quote: followup.kind === 'question' ? followup.quote : undefined,
      }
      if (followup.kind === 'converge') {
        return append(
          ...followup.memberIds.map((memberId, index) =>
            delivery(
              recipient(state.members, memberId),
              'respond',
              question,
              followup.text,
              index === 0 ? id : crypto.randomUUID(),
            ),
          ),
        )
      }
      return append(
        delivery(
          recipient(state.members, followup.memberId),
          followup.kind === 'question' ? 'respond' : 'alternative',
          question,
          followup.kind === 'question' ? followup.text : '',
          id,
        ),
      )
    }
    case 'alternative':
      return append(delivery(owner, 'conclude'))
    default:
      return state
  }
}
