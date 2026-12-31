import type { Command, Member, Entry, Quotation, Room } from '../app/public'
import { projectLeadId, isCoordinator, teamIds } from '../app/public.ts'
import type { Mention } from './mentions'

export type Draft = {
  allowWrite?: boolean
  text: string
  quote?: Quotation
  mentions?: Mention[]
  chatVersion?: number
  recipientId?: string
  recipientVersion?: number
  assigned?: boolean
  confirmedJoins?: string[]
}
export type Address = { focus?: string; selected?: string }
export type ComposeState = {
  drafts: Record<string, Draft>
  addresses: Record<string, Address>
}

export function draftKey(roomId: string, id: string) {
  return roomId + '\0' + id
}

export function forgetChat(state: ComposeState, rooms: Set<string>, removed: Set<string>) {
  const drafts = { ...state.drafts }
  for (const [key, draft] of Object.entries(drafts)) {
    if (rooms.has(key.split('\0', 1)[0]!)) {
      delete drafts[key]
      continue
    }
    if (!draft.quote || !removed.has(draft.quote.entryId)) continue
    const { quote, ...rest } = draft
    if (hasDraft(rest)) drafts[key] = rest
    else delete drafts[key]
  }
  const addresses = { ...state.addresses }
  for (const id of rooms) delete addresses[id]
  return { drafts, addresses }
}

export function hasDraft(draft?: Draft) {
  return !!(draft?.text || draft?.quote)
}

export function draftSlots(drafts: ComposeState['drafts']) {
  return new Set(Object.keys(drafts).filter((key) => hasDraft(drafts[key])))
}

export function draftIndicators(slots: Set<string>, editing: string) {
  const rooms = new Set<string>()
  const main = new Set<string>()
  for (const slot of slots) {
    const room = slot.slice(0, slot.indexOf('\0'))
    if (slot !== editing) rooms.add(room)
    if (slot.endsWith('\0')) main.add(room)
  }
  return {
    main,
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
    (room.participants ? projectLeadId(room) : (address.selected ?? room.dmMemberId ?? room.leadId))
  const direct = id !== room.leadId
  return { id, key: draftKey(room.id, address.focus ?? ''), direct }
}

function version(member?: Member) {
  return member?.persona?.version ?? 0
}

function needsChatVersion(room: Room, draft: Draft, recipient?: Member, contact = false) {
  return contact
    ? !!draft.mentions?.some((m) => m.memberId !== recipient?.id)
    : !!(room.participants || draft.mentions?.length || draft.chatVersion !== undefined)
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
    allowWrite: multipleRecipients(draft) ? draft.allowWrite : undefined,
    chatVersion: needsChatVersion(room, draft, member, contact)
      ? (draft.chatVersion ?? room.chatVersion)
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
  const previous = drafts[key]?.mentions
  if (
    next.allowWrite &&
    (!multipleRecipients(next) ||
      previous?.length !== next.mentions?.length ||
      previous?.some(
        (m, i) =>
          m.memberId !== next.mentions?.[i]?.memberId || m.version !== next.mentions?.[i]?.version,
      ))
  ) {
    next = { ...next, allowWrite: undefined }
  }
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
  draft: Draft,
  contact = false,
  approvals?: Entry['approvals'],
): Extract<Command, { type: 'chat' }> | undefined {
  if (!hasMessage(draft)) return
  const mentions = draft.mentions?.length
    ? draft.mentions.map(({ memberId, version, start }) => ({ memberId, version, start }))
    : undefined
  const id = recipient?.id || mentions?.[0]?.memberId
  if (!id) return
  return {
    type: 'chat',
    roomId: room.id,
    memberId: id,
    text: draft.text,
    recipientVersion: recipient
      ? (draft.recipientVersion ?? version(recipient))
      : mentions?.[0]?.version,
    mentions,
    ...(approvals && { approvals }),
    quote: draft.quote,
    allowWrite: multipleRecipients(draft) && draft.allowWrite ? true : undefined,
    chatVersion: needsChatVersion(room, draft, recipient, contact)
      ? (draft.chatVersion ?? room.chatVersion)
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
    (!address.focus && room.participants && !room.participants.includes(id))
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
  const selected = member?.id ?? draft.mentions?.[0]?.memberId
  if (
    !projectLeadId(room) &&
    ((!contact && room.participants) || draft.mentions?.some((m) => m.memberId !== selected))
  )
    return '请先在项目设置中指定项目负责人再发起群聊'
  if ((!member || member.archived) && !draft.mentions?.length) return '收件人已不可用'
  if (draft.assigned && member && !teamIds(room).has(member.id))
    return '分工已更改，收件人已移出项目'
  if (!contact && member && room.participants && !room.participants.includes(member.id))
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
    needsChatVersion(room, draft, member, contact) &&
    draft.chatVersion !== undefined &&
    draft.chatVersion !== room.chatVersion
  ) {
    const joining =
      !contact && draft.mentions?.find((m) => !room.participants?.includes(m.memberId))
    if (joining && !multipleRecipients(draft)) {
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
  if (room.participants && !contact) {
    const joining = draft.mentions?.filter(
      (m) =>
        !room.participants!.includes(m.memberId) && !draft.confirmedJoins?.includes(m.memberId),
    )
    if (joining?.length) {
      const names = [...new Set(joining.map((m) => draft.text.slice(m.start + 1, m.end)))]
      return '发送会将' + names.join('、') + '加入群聊，请确认'
    }
  }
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
    confirmedJoins: room.participants && draft.mentions?.map((m) => m.memberId),
    chatVersion: needsChatVersion(room, draft, member, contact) ? room.chatVersion : undefined,
    mentions: members
      ? draft.mentions?.map((token) => ({
          ...token,
          version: version(members.find((m) => m.id === token.memberId)),
        }))
      : draft.mentions,
  }
}
