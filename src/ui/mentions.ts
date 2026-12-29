import { isCoordinator, labelsFor, normalizeMemberName } from '../app/public'
import type { Member, Room } from '../app/public'

export type Mention = { memberId: string; version: number; start: number; end: number }
type Message = { text: string; mentions?: Mention[] }

export function composingInput(active: boolean, event: Pick<InputEvent, 'isComposing'>) {
  return active || event.isComposing
}

export function choices(room: Room, members: Member[]) {
  return members
    .filter((m) => !m.archived)
    .map((member) => ({ member, roles: labelsFor(room, member.id) }))
}

// Suggestions are local to the caret. Reading source text never dispatches a message.
export function mentionAt(
  text: string,
  caret: number,
  room: Room,
  members: Member[],
  bound?: Message['mentions'],
) {
  if (isCoordinator(room) || !caret) return
  const start = Math.max(text.lastIndexOf('@', caret - 1), text.lastIndexOf('＠', caret - 1))
  if (start < 0 || caret - start > 161 || (start && /[\w.@+%/\\-]/.test(text[start - 1]!))) return
  if (bound?.some(item => start >= item.start && start < item.end)) return
  const query = text.slice(start + 1, caret)
  if (/[\r\n]/.test(query) || /\s$/.test(query)) return
  const before = text.slice(0, start)
  if (
    (before.match(/^ {0,3}(?:```|~~~)/gm)?.length ?? 0) % 2 ||
    (before.slice(before.lastIndexOf('\n') + 1).match(/`/g)?.length ?? 0) % 2
  )
    return
  const key = normalizeMemberName(query)
  const matches = choices(room, members).filter(({ member, roles }) =>
    [member.name, ...roles, member.model].some(
      (label) => label && normalizeMemberName(label).includes(key),
    ),
  )
  if (!matches.length && /[\s.:/\\]/.test(query)) return
  const exact = matches.findIndex((m) => normalizeMemberName(m.member.name) === key)
  if (exact > 0) matches.unshift(...matches.splice(exact, 1))
  return { start, end: caret, matches }
}

// Only preserve bindings on untouched spans. Pasted text, quotes, attachments
// and a model's prose cannot silently create new recipients.
export function editMentions(before: Message, text: string): Message {
  const old = before.text
  if (text === old || !before.mentions?.length) return { text, mentions: before.mentions }
  let start = 0
  const n = Math.min(old.length, text.length)
  while (start < n && old[start] === text[start]) start++
  let tail = 0
  while (tail < n - start && old[old.length - tail - 1] === text[text.length - tail - 1]) tail++
  const delta = text.length - old.length
  const mentions = before.mentions
    .flatMap((item) => {
      if (item.end <= start) return [item]
      if (item.start >= old.length - tail)
        return [{ ...item, start: item.start + delta, end: item.end + delta }]
      return []
    })
    .filter(
      (item) =>
        !/[\w.@+%/\\-]/.test(text[item.start - 1] ?? '') && !/[\w]/.test(text[item.end] ?? ''),
    )
  return { text, mentions: mentions.length ? mentions : undefined }
}

export function insertMention(
  draft: Message,
  range: { start: number; end: number },
  member: Member,
) {
  const { start, end: to } = range
  const label = '@' + member.name
  const end = start + label.length
  const next = draft.text.slice(to)
  const space = !/^\s/.test(next)
  const text = draft.text.slice(0, start) + label + (space ? ' ' : '') + next
  const shifted = editMentions(draft, text).mentions ?? []
  const mentions = shifted.filter((item) => item.end <= start || item.start >= end)
  mentions.push({ start, end, memberId: member.id, version: member.persona?.version ?? 0 })
  mentions.sort((a, b) => a.start - b.start)
  return { text, mentions, caret: end + 1 }
}

export function mentionedMembers(draft: Message, members: Member[]) {
  const ids = new Set(draft.mentions?.map((item) => item.memberId))
  return [...ids].flatMap((id) => members.find((m) => !m.archived && m.id === id) ?? [])
}
