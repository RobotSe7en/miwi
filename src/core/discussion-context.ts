import { groupPlan, handedMaterials } from './group-memory.ts'
import { maxQuestions, ownOpinion, panelCurrent } from './discussion.ts'
import { sanitizeRosterText } from './labels.ts'
import { visibleReply } from './message-text.ts'
import type { Entry, Snapshot } from './model.ts'
import { authorName, recipient } from './routing.ts'

// A stage receives a projection of the topic, never the transcript used by
// the UI. The prompt formatter has no access to entries, sessions or tools.
function excerpt(text: string, budget: number) {
  if (text.length <= budget) return [text]
  const half = Math.floor(budget / 2)
  return [
    text.slice(0, half).replace(/[\uD800-\uDBFF]$/u, ''),
    text.slice(-half).replace(/^[\uDC00-\uDFFF]/u, ''),
  ]
}

export function discussionReplies(entry: Entry, entries: Entry[]) {
  const panel = entry.post?.panel
  if (!panel) return []
  const budget = Math.floor(24000 / (panel.invited.length + maxQuestions))
  return entries.flatMap((row) => {
    if (
      row.post?.panel?.rootId !== panel.rootId ||
      row.status !== 'done' ||
      (row.role !== 'opinion' && row.role !== 'respond' && row.role !== 'alternative')
    )
      return []
    const parts = excerpt(visibleReply(row.result), budget)
    return [{ row, parts }]
  })
}

export function neutralRole(entry: Entry) {
  return (
    entry.role === 'arrange' ||
    entry.role === 'moderate' ||
    entry.role === 'conclude' ||
    entry.role === 'alternative'
  )
}

export function discussionContext(
  entry: Entry,
  state: Snapshot,
  continued = false,
  previous?: Entry,
) {
  const { post, role } = entry
  const panel = post?.panel
  const room = state.rooms.find((r) => r.id === entry.roomId)
  if (!panel || !room || !panelCurrent(entry, room, state.members)) throw Error('讨论成员已变更')
  if (role === 'respond' && continued)
    return { role, project: !!entry.project, request: entry.text, quote: post.quote?.text }
  const original = state.entries.find((e) => e.id === panel.rootId && e.roomId === entry.roomId)
  if (!original) throw Error('找不到本轮原问题')
  const plan = groupPlan(entry, state.entries)
  const selected = handedMaterials(plan, state.entries)
  const total = selected.reduce((size, source) => size + source.text.length, 0)
  const budget = total <= 24000 ? 24000 : Math.floor(24000 / selected.length)
  const question = {
    text: original.text,
    quote: original.post?.quote?.text,
    context: role === 'alternative' ? undefined : plan?.context,
    sources: selected.map((row) => ({ kind: row.kind, parts: excerpt(row.text, budget) })),
  }
  const place = panel.invited.findIndex((m) => m.memberId === entry.memberId)
  if (role === 'opinion' || role === 'individual') {
    const own = continued ? undefined : previous
    const context = {
      question,
      project: !!entry.project,
      own: own && excerpt(visibleReply(own.result), 3000),
    }
    return role === 'opinion' ? { ...context, role, place } : { ...context, role }
  }
  // A fresh idea must never be conditioned on the chair's wording, the
  // author's earlier solution, or a transcript of competing proposals.
  if (role === 'alternative') return { role, question, place, project: !!entry.project }
  const source = (id: string) => state.entries.find((e) => e.id === id)?.text
  if (role === 'respond') {
    const own = ownOpinion(entry, state.entries)
    return {
      role,
      question,
      project: !!entry.project,
      own:
        own &&
        excerpt(
          visibleReply(own.result),
          Math.floor(24000 / (panel.invited.length + maxQuestions)),
        ),
      request: source(post.id),
      quote: post.quote?.text,
    }
  }
  if (role !== 'moderate' && role !== 'conclude') throw Error('讨论阶段无效')
  const replies = discussionReplies(entry, state.entries)
  // The random delivery IDs break the association between speed, mention
  // position and presentation order.
  const initial = replies
    .filter((r) => r.row.role === 'opinion')
    .sort((a, b) => a.row.id.localeCompare(b.row.id))
  const later = replies.filter((r) => r.row.role !== 'opinion')
  const speaker = (row: Entry) =>
    sanitizeRosterText(authorName(recipient(state.members, row.memberId), row))
  const append = role === 'conclude' && continued
  const visible = append ? later.filter((r) => r.row.post?.id === post.id) : [...initial, ...later]
  const views = visible.map(({ row, parts }) => ({
    type: row.role,
    messageId: row.messageId,
    length: row.result.length,
    parts,
    speaker: speaker(row),
    request: row.role === 'respond' ? source(row.post!.id) : undefined,
    quote: row.role === 'respond' ? row.post?.quote?.text : undefined,
  }))
  const absent = state.entries
    .filter(
      (e) =>
        e.post?.panel?.rootId === panel.rootId &&
        e.inference?.absent &&
        !replies.some((r) => r.row.role === e.role && r.row.memberId === e.memberId),
    )
    .map(speaker)
  const knowsQuestion = continued && previous?.post?.panel?.rootId === panel.rootId
  return { role, question: knowsQuestion ? undefined : question, views, absent }
}

export type DiscussionContext = ReturnType<typeof discussionContext>
