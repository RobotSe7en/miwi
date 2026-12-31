import type { Entry, Member, Quotation, Room, Snapshot } from './model.ts'
import { approvalProvider, checkApproval, messageApproval } from './approval.ts'
import { visibleReply } from './message-text.ts'
import { recipient } from './routing.ts'
import { participants } from './team.ts'
import { messageProject } from './scheduling.ts'
import { busy } from './turns.ts'
import { sessionKeyFor } from './sessions.ts'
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

export function hasConfiguredChat(room: Room) {
  return room.chatVersion > 0
}

export function configureChat(
  state: Snapshot,
  room: Room,
  edit: { version: number; memberId: string; participants?: string[] },
): Snapshot {
  if (room.kind === 'assistant') throw Error('助理不能加入项目群聊')
  if (room.chatVersion !== edit.version) throw Error('聊天成员已更新，请确认后再设置')
  const ids = edit.participants ?? [edit.memberId]
  if (!ids.length || ids.length > 64 || new Set(ids).size !== ids.length)
    throw Error('请选择不同的聊天成员')
  for (const id of ids) recipient(state.members, id)
  const group = ids.length >= 2
  if (
    (group || room.kind === 'group') &&
    (!room.leadId || !ids.includes(room.leadId) || room.leadId !== edit.memberId)
  )
    throw Error('群负责人必须是项目负责人，不能单独更换或移出群聊')
  const removed = participants(room).filter((id) => !ids.includes(id))
  if (
    removed.length &&
    state.entries.some(
      (e) => e.roomId === room.id && removed.includes(e.memberId) && busy(e, state.entries),
    )
  )
    throw Error('不能移除还有未完成消息的成员')
  const dm = !group && ids[0] !== room.leadId
  if ((room.kind === 'dm' || dm) && (room.note || state.entries.some((e) => e.roomId === room.id)))
    throw Error('请新建聊天，保留原单聊记录')
  const next: Room = {
    ...room,
    kind: group ? 'group' : dm ? 'dm' : 'chat',
    participants: group ? ids : undefined,
    dmMemberId: dm ? ids[0] : undefined,
    chatVersion: room.chatVersion + 1,
    authoritySeq: room.authoritySeq + Number(removed.length > 0),
  }
  return { ...state, rooms: state.rooms.map((r) => (r.id === room.id ? next : r)) }
}
export function forgetRecipient(state: Snapshot, id: string): Snapshot {
  return {
    ...state,
    rooms: state.rooms.map((r) => {
      if (!participants(r).includes(id)) return r
      // An archived private conversation must never become the project's public chat.
      if (r.kind === 'dm')
        return { ...r, authoritySeq: r.authoritySeq + 1, chatVersion: r.chatVersion + 1 }
      const remaining = r.participants?.filter((m) => m !== id)
      const group = remaining && remaining.length >= 2
      return {
        ...r,
        kind: group ? ('group' as const) : ('chat' as const),
        dmMemberId: undefined,
        participants: group ? remaining : undefined,
        chatVersion: r.chatVersion + 1,
        authoritySeq: r.authoritySeq + 1,
      }
    }),
  }
}
export function renameChat(
  state: Snapshot,
  room: Room,
  { from, title }: { from: string; title: string },
) {
  if (room.kind === 'assistant') throw Error('请在助理设置中修改称呼')
  if ((room.title ?? '') !== from) throw Error('聊天名称已更新，请重新打开')
  return {
    ...state,
    rooms: state.rooms.map((r) =>
      r.id === room.id ? { ...r, title: title || undefined, chatVersion: r.chatVersion + 1 } : r,
    ),
  }
}

export function replyTime(entry: Entry) {
  return (
    entry.firstTextAt ??
    (entry.status === 'done' ? entry.updatedAt : (entry.startedAt ?? entry.createdAt))
  )
}
export function latestMessageTime(entry: Entry) {
  return entry.firstTextAt != null || (entry.status === 'done' && entry.result)
    ? replyTime(entry)
    : entry.createdAt
}

export function audience(
  state: Snapshot,
  room: Room,
  address: {
    memberId: string
    recipientVersion?: number
    mentions?: { memberId: string; version: number }[]
    chatVersion?: number
    paired?: Entry['paired']
  },
) {
  const selected = recipient(state.members, address.memberId, address.recipientVersion)
  if (address.chatVersion !== undefined && address.chatVersion !== room.chatVersion)
    throw Error('群负责人或成员已变更，请确认后再发送')
  if (
    room.kind === 'assistant' &&
    (address.mentions?.length || selected.id !== room.leadId || selected.driver === 'pi')
  )
    throw Error('请从跨项目助理切换到项目聊天')
  if (!address.mentions?.length) {
    const id = room.kind === 'group' ? room.leadId : (room.dmMemberId ?? selected.id)
    if (room.kind === 'dm' && id !== selected.id) throw Error('单聊对象已变更')
    return { state, targets: [recipient(state.members, id)] }
  }
  const targets = [
    ...new Set(address.mentions.map((m) => recipient(state.members, m.memberId, m.version))),
  ]
  const existing = participants(room)
  if (targets.every((m) => existing.includes(m.id))) return { state, targets }
  if (address.paired) throw Error('手机不能添加群成员')
  const ids = [...new Set([room.leadId, ...existing, selected.id, ...targets.map((m) => m.id)])]
  return {
    state: configureChat(state, room, {
      version: room.chatVersion,
      memberId: room.leadId,
      participants: ids,
    }),
    targets,
  }
}

export function validateApprovals(
  choices: NonNullable<Entry['approvals']>,
  targets: Member[],
  members: Member[],
) {
  const recipients = new Set(targets.map((m) => m.id))
  for (const { memberId, version, approval } of choices) {
    if (!recipients.delete(memberId)) throw Error('请核对收件人的审批方式')
    const member = recipient(members, memberId, version)
    checkApproval(approvalProvider(member), approval)
  }
  return choices
}

type Options = Partial<
  Pick<
    Entry,
    | 'rootId'
    | 'parentId'
    | 'batchId'
    | 'slotId'
    | 'resumesEntryId'
    | 'blindBatchId'
    | 'readOnly'
    | 'fresh'
    | 'paired'
    | 'depth'
    | 'quote'
    | 'mentions'
    | 'sender'
    | 'approvals'
    | 'waitingUser'
  >
>
export function messageEntry(
  room: Room,
  agent: Member,
  id: string,
  text: string,
  at: number,
  entries: Entry[],
  options: Options = {},
): Entry {
  const entry: Entry = {
    id,
    roomId: room.id,
    memberId: agent.id,
    text,
    status: 'queued',
    version: 1,
    createdAt: at,
    updatedAt: at,
    result: '',
    error: '',
    project: messageProject(agent, room),
    sessionKey: '',
    depth: 0,
    readOnly: !room.project,
    authoritySeq: room.authoritySeq,
    ...options,
  }
  entry.actor = {
    name: agent.name,
    version: agent.persona?.version ?? 0,
    model: agent.model,
    effort: agent.persona?.effort,
    approval: messageApproval(entry, agent),
  }
  entry.sessionKey = sessionKeyFor(entry, entries, room.kind)
  return entry
}
