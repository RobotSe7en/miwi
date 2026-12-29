import type { Command, Entry, Member, Room, StoredDrafts, Post } from '../app/public'
import { groupVersion, isCoordinator, leavesContact, teamIds } from '../app/public.ts'

export type Draft = StoredDrafts[string] & { staleQuote?: true }
export type Address = { focus?: string; selected?: string }
export type ComposeState = {
  drafts: Record<string, Draft>
  addresses: Record<string, Address>
}

export function draftKey(roomId: string, id: string) {
  return roomId + '\0' + id
}

export function hasDraft(draft?: Draft) {
  return !!(draft?.text || draft?.quote || draft?.staleQuote || draft?.refs || draft?.boardRefs || draft?.planVersion)
}

export function draftSlots(drafts: ComposeState['drafts']) {
  return new Set(Object.keys(drafts).filter((key) => hasDraft(drafts[key])))
}

export function draftIndicators(slots: Set<string>, editing: string) {
  const rooms = new Set<string>()
  const contacts = new Map<string, Set<string>>()
  for (const slot of slots) {
    const split = slot.indexOf('\0')
    const room = slot.slice(0, split)
    if (slot !== editing) rooms.add(room)
    const member = slot.slice(split + 1)
    if (!member) continue
    const ids = contacts.get(room) ?? new Set<string>()
    ids.add(member)
    contacts.set(room, ids)
  }
  return {
    contacts,
    hasDrafts: slots.size > 0,
    draftRooms: [...rooms],
    hasSlotDraft(roomId: string, memberId: string) {
      const key = draftKey(roomId, memberId)
      return editing !== key && slots.has(key)
    },
    hasProjectDraft(threads: { room: { id: string } }[]) {
      return threads.some((t) => rooms.has(t.room.id))
    },
  }
}

export function draftRoomIds(drafts: ComposeState['drafts'], previous?: string[]) {
  const rooms = new Set<string>()
  for (const [key, draft] of Object.entries(drafts))
    if (hasDraft(draft)) rooms.add(key.slice(0, key.indexOf('\0')))
  return previous && previous.length === rooms.size && previous.every((id) => rooms.has(id))
    ? previous
    : [...rooms]
}

export function destination(room: Room, address: Address = {}) {
  if (isCoordinator(room))
    return { id: room.leadId, key: draftKey(room.id, room.leadId), direct: false }
  const id =
    address.focus ??
    (room.chat?.participants
      ? room.chat.memberId
      : (address.selected ?? room.chat?.memberId ?? room.leadId))
  const direct = id !== room.leadId
  return { id, key: draftKey(room.id, address.focus ?? ''), direct }
}

function version(member?: Member) {
  return member?.persona?.version ?? 0
}

function needsGroupVersion(room: Room, draft: Draft, recipient?: Member, contact = false) {
  return contact
    ? leavesContact(recipient?.id, draft.mentions)
    : !!(room.chat?.participants || draft.mentions?.length || draft.groupVersion !== undefined)
}

export function editDraft(
  room: Room,
  member: Member | undefined,
  draft: Draft,
  contact = false,
): Draft {
  if (!hasDraft(draft)) return { text: '' }
  return {
    ...draft,
    groupVersion: needsGroupVersion(room, draft, member, contact)
      ? (draft.groupVersion ?? groupVersion(room))
      : undefined,
    recipientId: draft.recipientId ?? member?.id,
    recipientVersion: draft.recipientVersion ?? version(member),
    assigned: draft.assigned || !!(member && room.team && teamIds(room).has(member.id)),
  }
}

export function updateDraft(
  state: ComposeState,
  room: Room,
  key: string,
  member: Member | undefined,
  next: Draft,
): ComposeState {
  const drafts = { ...state.drafts }
  if (hasDraft(next)) drafts[key] = editDraft(room, member, next, !!state.addresses[room.id]?.focus)
  else delete drafts[key]
  return { ...state, drafts }
}

export function focusRecipient(state: ComposeState, room: Room, member?: Member): ComposeState {
  const saved = state.drafts[draftKey(room.id, member?.id ?? '')]
  const focus = member?.id
  const selected = saved ? (saved.recipientId ?? '') : undefined
  return { ...state, addresses: { ...state.addresses, [room.id]: { focus, selected } } }
}

// The bottom picker addresses this draft. Inline mentions do not call it.
export function pickRecipient(state: ComposeState, room: Room, member: Member): ComposeState {
  if (isCoordinator(room)) return state
  const address = state.addresses[room.id]
  if (address?.focus) return focusRecipient(state, room, member)
  const key = destination(room, address).key
  const draft = state.drafts[key]
  const addresses = { ...state.addresses, [room.id]: { ...address, selected: member.id } }
  if (!draft) return { ...state, addresses }
  return updateDraft({ ...state, addresses }, room, key, member, {
    ...draft,
    recipientId: member.id,
    recipientVersion: version(member),
    assigned: undefined,
  })
}

export function multipleRecipients(draft: Draft) {
  const mentions = draft.mentions
  return !!mentions?.some((token) => token.memberId !== mentions[0]?.memberId)
}

export function hasMessage(draft: Draft) {
  if (!draft.text.trim()) return false
  if (draft.quote || !draft.mentions?.length) return true
  let offset = 0
  for (const token of draft.mentions) {
    if (draft.text.slice(offset, token.start).trim()) return true
    offset = token.end
  }
  return !!draft.text.slice(offset).trim()
}

export function chatSubmission(
  room: Room,
  recipient: Member | undefined,
  direct: boolean,
  draft: Draft,
  contact = false,
  approvals?: Post['approvals'],
): Extract<Command, { type: 'chat' }> | undefined {
  if (draft.staleQuote || !hasMessage(draft)) return
  const mentions = draft.mentions?.length
    ? draft.mentions.map(({ memberId, version, start }) => ({ memberId, version, start }))
    : undefined
  const id = recipient?.id || mentions?.[0]?.memberId
  if (!id) return
  return {
    type: 'chat',
    roomId: room.id,
    memberId: id,
    direct,
    text: draft.text,
    contact: contact || undefined,
    recipientVersion: recipient
      ? (draft.recipientVersion ?? version(recipient))
      : mentions?.[0]?.version,
    mentions,
    ...(approvals && { approvals }),
    quote: draft.quote,
    ...(draft.refs && {refs:draft.refs}),
    ...(draft.boardRefs && {boardRefs:draft.boardRefs,boardVersion:draft.boardVersion}),
    ...(draft.planVersion && {planVersion:draft.planVersion,section:draft.section}),
    groupVersion: needsGroupVersion(room, draft, recipient, contact)
      ? (draft.groupVersion ?? groupVersion(room))
      : undefined,
  }
}

export function resumeDraft(
  state: ComposeState,
  room: Room,
  member: Member,
  next: Draft,
  contact = false,
): ComposeState {
  const previous = state.addresses[room.id]
  if (hasDraft(state.drafts[destination(room, previous).key])) return state
  const address = { focus: contact ? member.id : undefined, selected: member.id }
  const { key } = destination(room, address)
  if (hasDraft(state.drafts[key])) return state
  return {
    addresses: { ...state.addresses, [room.id]: address },
    drafts: { ...state.drafts, [key]: editDraft(room, member, next, contact) },
  }
}

export function clearSubmitted(
  state: ComposeState,
  room: Room,
  address: Address,
  submitted: Draft,
) {
  const { key } = destination(room, address)
  if (state.drafts[key] !== submitted) return state
  const drafts = { ...state.drafts }
  delete drafts[key]
  return { ...state, drafts }
}

export function reconcileAddress(
  before: Room,
  room: Room,
  members: Member[],
  drafts: ComposeState['drafts'],
  address: Address,
): Address {
  if (isCoordinator(room)) return address.focus || address.selected ? {} : address
  const { key, id } = destination(before, address)
  const draft = drafts[key]
  const next = destination(room, address)
  if (draft && next.id !== id && address.selected === undefined) return { ...address, selected: id }
  if (draft || !id) return address
  if (
    !members.some((m) => m.id === id && !m.archived) ||
    (teamIds(before).has(id) && !teamIds(room).has(id)) ||
    (!address.focus && room.chat?.participants && !room.chat.participants.includes(id))
  )
    return address.focus || address.selected ? {} : address
  return address
}

export function draftBlocker(
  draft: Draft,
  room: Room,
  member?: Member,
  members?: Member[],
  contact = false,
) {
  if (draft.staleQuote) return '引用已失效，请移除后再发送'
  if ((!member || member.archived) && !draft.mentions?.length) return '收件人已不可用'
  if (draft.assigned && member && !teamIds(room).has(member.id))
    return '分工已更改，收件人已移出项目'
  if (!contact && member && room.chat?.participants && !room.chat.participants.includes(member.id))
    return '请重新选择群聊成员'
  if (!members) return
  for (const token of draft.mentions ?? []) {
    const target = members.find((m) => !m.archived && m.id === token.memberId)
    if (!target || draft.text.slice(token.start, token.end) !== '@' + target.name)
      return '点名的角色已更改或停用，请重新选择'
  }
}

export function draftProblem(
  draft: Draft,
  room: Room,
  member?: Member,
  members?: Member[],
  contact = false,
) {
  const reason = draftBlocker(draft, room, member, members, contact)
  if (reason) return reason
  if (
    needsGroupVersion(room, draft, member, contact) &&
    draft.groupVersion !== undefined &&
    draft.groupVersion !== groupVersion(room)
  ) {
    const joining = draft.mentions?.find((m) => !room.chat?.participants?.includes(m.memberId))
    if (joining && !contact && !multipleRecipients(draft)) {
      const name = members?.find((m) => m.id === joining.memberId)?.name || '点名的成员'
      return '群成员已变更，发送会将' + name + '加入群聊，请确认'
    }
    return '群负责人或成员已变更，请确认后再发送'
  }
  if (
    draft.recipientVersion !== undefined &&
    member &&
    (draft.recipientVersion !== version(member) ||
      (draft.recipientId && member.id !== draft.recipientId))
  )
    return '收件人角色已更新，请确认后再发送'
  if (
    members &&
    draft.mentions?.some(
      (token) => token.version !== version(members.find((m) => m.id === token.memberId)),
    )
  )
    return '点名的角色已更新，请确认后再发送'
}

export function confirmDraftVersions(
  draft: Draft,
  room: Room,
  member?: Member,
  members?: Member[],
  contact = false,
): Draft {
  if (draftBlocker(draft, room, member, members, contact)) return draft
  return {
    ...draft,
    recipientId: member?.id,
    recipientVersion: version(member),
    groupVersion: needsGroupVersion(room, draft, member, contact) ? groupVersion(room) : undefined,
    mentions: members
      ? draft.mentions?.map((token) => ({
          ...token,
          version: version(members.find((m) => m.id === token.memberId)),
        }))
      : draft.mentions,
  }
}

export function storeDrafts(drafts: ComposeState['drafts']): StoredDrafts {
  return Object.fromEntries(
    Object.entries(drafts).map(([key, { staleQuote, ...draft }]) => [key, draft]),
  )
}

export function restoreDrafts(saved: StoredDrafts, rooms: Room[], entries: Entry[]) {
  const drafts: ComposeState['drafts'] = {}
  const ids = new Set(rooms.map((r) => r.id))
  const sources = new Map(entries.map((e) => [e.id, e]))
  // Restore older drafts without carrying a hidden session choice into the next message.
  for (const [key, { context, ...draft }] of Object.entries(saved)) {
    const roomId = key.slice(0, key.indexOf('\0'))
    if (!ids.has(roomId) || !hasDraft(draft)) continue
    const { quote } = draft
    const source = quote && sources.get(quote.entryId)
    const stale =
      quote &&
      (source?.roomId !== roomId ||
        source.version < quote.version ||
        (quote.part === 'result' && (source.version !== quote.version || source.status !== 'done')))
    drafts[key] = stale ? { ...draft, staleQuote: true } : draft
  }
  return drafts
}
