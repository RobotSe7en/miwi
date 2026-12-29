import type { Chat, Entry, Member, Post, Quotation, Room, Snapshot } from './model.ts'
import { approvalProvider, checkApproval } from './approval.ts'
import { visibleReply } from './message-text.ts'
import { actor, recipient } from './routing.ts'
import { messageGrant } from './team.ts'
import { messageProject } from './scheduling.ts'
import { stop } from './turns.ts'

type Audience = { memberId: string; version: number }
type Address = {
  memberId: string
  recipientVersion?: number
  mentions?: Audience[]
  contact?: true
  groupVersion?: number
}

export function validateQuote(entries: Entry[], roomId: string, quote: Quotation) {
  const source = entries.find((e) => e.roomId === roomId && e.id === quote.entryId)
  // A user's original message is immutable while the response streams.
  if (
    !source ||
    quote.version > source.version ||
    (quote.part === 'result' && (source.status !== 'done' || source.version !== quote.version))
  )
    throw Error('引用来源已更新，请重新选择')
  const original = quote.part === 'text' ? source.text : visibleReply(source.result)
  const spaces = (s: string) => s.replace(/\s+/gu, ' ')
  if (
    !quote.text.trim() ||
    !(original.includes(quote.text) || spaces(original).includes(spaces(quote.text)))
  )
    throw Error('引用内容与原文不符，请重新选择')
  return quote
}

export function hasConfiguredChat(room: Room): room is Room & { chat: Chat } {
  return !!room.chat && !room.chat.projectOnly
}

function chatConfig(previous: Chat | undefined, memberId: string, participants?: string[]): Chat {
  const version = (previous?.version ?? 0) + 1
  const chat: Chat = { memberId, version }
  if (previous?.projectId) chat.projectId = previous.projectId
  if (participants && participants.length >= 2) {
    chat.participants = participants
    chat.joined = Object.fromEntries(
      participants.map((id) => [
        id,
        previous?.memberId === memberId ? (previous.joined?.[id] ?? version) : version,
      ]),
    )
  }
  return chat
}

function setParticipants(
  state: Snapshot,
  room: Room,
  at: number,
  memberId: string,
  participants?: string[],
) {
  if (room.kind === 'coordinator')
    throw Error('请在项目聊天中添加群成员，跨项目助理只由一个角色担任')
  const previous = room.chat
  if (participants) {
    if (
      participants.length < 2 ||
      participants.length > 64 ||
      !participants.includes(memberId) ||
      new Set(participants).size !== participants.length
    )
      throw Error('请至少选择两位群成员，并从中指定群负责人')
    for (const id of participants) recipient(state.members, id)
  } else recipient(state.members, memberId)
  if (
    previous?.memberId === memberId &&
    previous.participants?.length === participants?.length &&
    (!participants || participants.every((id) => previous.participants?.includes(id)))
  )
    return state
  const chat = chatConfig(previous, memberId, participants)
  const rooms = state.rooms.map((r) => (r === room ? { ...room, chat } : r))
  if (
    !previous?.participants ||
    (previous.memberId === memberId &&
      previous.participants.every((id) => participants?.includes(id)))
  )
    return { ...state, rooms }
  const entries = state.entries.map((e) =>
    e.roomId === room.id ? changedAudience(e, chat, at) : e,
  )
  return { ...state, rooms, entries }
}

function changedAudience(entry: Entry, chat: Chat, at: number) {
  if (!entry.post?.group) return entry
  if (entry.role === 'arrange' && entry.status === 'running') return stop(entry, at)
  if (
    entry.status === 'queued' &&
    (entry.post.panel || !chat.participants?.includes(entry.memberId) || !entry.post.sender)
  )
    return stop(entry, at)
  return entry
}

// Every group message passes through its owner, including a single mention.
export function refreshOwner(state: Snapshot, id: string): Snapshot {
  if (!state.rooms.some((room) => room.chat?.participants && room.chat.memberId === id))
    return state
  const rooms = state.rooms.map((room) => {
    if (!room.chat?.participants || room.chat.memberId !== id) return room
    const version = room.chat.version + 1
    return {
      ...room,
      chat: {
        ...room.chat,
        version,
        joined: Object.fromEntries(room.chat.participants.map((m) => [m, version])),
      },
    }
  })
  return { ...state, rooms }
}

export function forgetRecipient(state: Snapshot, id: string, at: number): Snapshot {
  const changed = new Map<string, Chat>()
  const rooms = state.rooms.map((room) => {
    const current = room.chat
    if (!current || (current.memberId !== id && !current.participants?.includes(id))) return room
    const remaining = current.participants?.filter((member) => member !== id)
    const memberId = current.memberId !== id ? current.memberId : (remaining?.[0] ?? room.leadId)
    const chat = chatConfig(current, memberId, remaining)
    changed.set(room.id, chat)
    return { ...room, chat }
  })
  if (!changed.size) return state
  const entries = state.entries.map((entry) => {
    const chat = changed.get(entry.roomId)
    return chat ? changedAudience(entry, chat, at) : entry
  })
  return { ...state, rooms, entries }
}

export function configureChat(
  state: Snapshot,
  room: Room,
  edit: { memberId: string; participants?: string[]; version: number },
  at: number,
) {
  if ((room.chat?.version ?? 0) !== edit.version) throw Error('聊天成员已更新，请确认后再设置')
  if (
    edit.participants?.length === 1 &&
    room.chat?.participants &&
    edit.memberId === edit.participants[0]
  )
    return setParticipants(state, room, at, edit.memberId)
  if (room.chat?.participants && !edit.participants) throw Error('请在群聊成员中设置群负责人')
  return setParticipants(state, room, at, edit.memberId, edit.participants)
}

export function groupVersion(room: Room) {
  return room.chat?.participants ? room.chat.version : 0
}

// The owner's internal routing plan and a private assignment are not
// utterances in the room. The addressed member's own reply is public.
export function publicEntry(entry: Entry): Entry {
  if (entry.post?.sender && !entry.post.panel) {
    const { quote, ...post } = entry.post
    const { originId, ...visible } = entry
    return { ...visible, post, text: '' }
  }
  if (!entry.plan) return entry
  const { plan, ...visible } = entry
  return visible
}

export function replyTime(entry: Entry) {
  return (
    entry.inference?.firstTextAt ??
    (entry.status === 'done' ? entry.updatedAt : (entry.startedAt ?? entry.createdAt))
  )
}

// A turn can publish a post and a reply at different times. Delivery state,
// private routing instructions and task progress are not messages.
export function latestMessageTime(entry: Entry) {
  if (entry.role !== 'arrange' &&
      (entry.inference?.firstTextAt != null || (entry.status === 'done' && entry.result)))
    return replyTime(entry)
  const {post} = entry
  if (!entry.text || entry.reportIds || entry.role === 'review' ||
      (post && (post.id !== entry.id || (post.sender && !post.panel)))) return 0
  return entry.createdAt
}

// A quote can point to a different chat. It never decides where a reply belongs.
export function contactMemberId(entry: Entry) {
  if (entry.cooperation?.contact) return entry.cooperation.leadId
  return entry.post?.contact ? entry.memberId : undefined
}

export function savedChatTitle(room: Room, contactId?: string) {
  return contactId ? room.contactTitles?.[contactId] : room.title
}

export function setChatTitle(state: Snapshot, room: Room, contactId: string | undefined, title: string) {
  if ((savedChatTitle(room, contactId) ?? '') === title) return state
  const next = { ...room }
  if (contactId) {
    const names = { ...room.contactTitles }
    if (title) names[contactId] = title
    else delete names[contactId]
    if (Object.keys(names).length) next.contactTitles = names
    else delete next.contactTitles
  } else if (title) next.title = title
  else delete next.title
  return { ...state, rooms: state.rooms.map(r => r === room ? next : r) }
}

export function renameChat(state: Snapshot, room: Room, change: { contactId?: string; from: string; title: string }) {
  const { contactId, from, title } = change
  if (room.kind === 'coordinator') throw Error('请在助理设置中修改称呼')
  if (contactId && !state.entries.some(e=>e.roomId === room.id && contactMemberId(e) === contactId))
    throw Error('这段单聊已不存在')
  if ((savedChatTitle(room, contactId) ?? '') !== from) throw Error('聊天名称已更新，请重新打开')
  return setChatTitle(state, room, contactId, title)
}

// A mention of the current contact, even repeated, stays in the private thread.
export function leavesContact(contactId?: string, mentions?: readonly { memberId: string }[]) {
  return !!contactId && !!mentions?.some((m) => m.memberId !== contactId)
}

// Only an explicit selection made by the sender can turn a chat into a group.
// Quotes, model replies, and text containing '@' have no routing authority.
export function audience(state: Snapshot, room: Room, address: Address, at: number) {
  const { memberId, recipientVersion, mentions } = address
  const selected = recipient(state.members, memberId, recipientVersion)
  const existing = room.chat?.participants
  if (address.contact && room.kind === 'coordinator')
    throw Error('要联系项目成员，请从跨项目助理切换到项目聊天')
  if (
    !address.contact &&
    existing &&
    address.groupVersion !== undefined &&
    address.groupVersion !== groupVersion(room)
  )
    throw Error('群负责人或成员已变更，请确认后再发送')
  if (!mentions?.length) {
    const group = !!existing && !address.contact
    return {
      state,
      targets: [group ? recipient(state.members, room.chat!.memberId) : selected],
      group,
    }
  }
  if (room.kind === 'coordinator') throw Error('要点名群成员，请从跨项目助理切换到群聊')
  const targets = [...new Set(mentions.map((m) => recipient(state.members, m.memberId, m.version)))]
  if (address.contact && !leavesContact(memberId, mentions)) return { state, targets, group: false }
  if (
    address.contact &&
    address.groupVersion !== undefined &&
    groupVersion(room) !== address.groupVersion
  )
    throw Error('群负责人或成员已变更，请确认后再发送')
  const participants = [...new Set([...(existing ?? []), selected.id, ...targets.map((m) => m.id)])]
  const preferred = existing ? room.chat!.memberId : memberId
  return {
    state:
      participants.length > 1 ? setParticipants(state, room, at, preferred, participants) : state,
    targets,
    group: participants.length > 1,
  }
}

// Choosing a preset cannot add a recipient or change a different identity.
export function validateApprovals(
  choices: NonNullable<Post['approvals']>,
  targets: Member[],
  room: Room | undefined,
  members: Member[],
) {
  const recipients = new Set(targets.map((m) => m.id))
  if (room?.chat?.participants) recipients.add(room.chat.memberId)
  for (const { memberId, version, approval } of choices) {
    if (!recipients.delete(memberId)) throw Error('请核对收件人的审批方式')
    const member = recipient(members, memberId, version)
    checkApproval(approvalProvider(member), approval)
  }
  return choices
}

export function messageEntry(
  room: Room,
  agent: Member,
  id: string,
  text: string,
  at: number,
  options: { direct?: boolean; post?: Post; paired?: true } = {},
): Entry {
  const direct = !!options.direct || agent.id !== room.leadId || !!options.post?.group
  return {
    id,
    roomId: room.id,
    memberId: agent.id,
    text,
    direct,
    status: 'queued',
    version: 1,
    createdAt: at,
    updatedAt: at,
    result: '',
    error: '',
    post: options.post,
    actor: actor(agent),
    grant: messageGrant(room, agent.id, direct, options.post?.contact, options.paired),
    project: messageProject(agent, room),
    originId: options.post?.quote?.entryId,
  }
}
