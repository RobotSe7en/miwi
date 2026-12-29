import type { Entry, Room, Snapshot } from './model.ts'
import { projectKey, projectLabels, threadTopic } from './labels.ts'
import { discussionRecord } from './discussion.ts'
import { contactMemberId, hasConfiguredChat, publicEntry, replyTime } from './chat.ts'
import { authorName } from './routing.ts'
import { canDelegate, epoch, projectLeadId } from './team.ts'
import { DEFAULT_COORDINATOR_ID, isCoordinator } from './relay.ts'

// Describe the saved project policy, independently of the chat chosen for
// receiving assignments. An unstaffed assistant cannot perform a lookup.
export function chatReaders(state: Snapshot, target: Room) {
  const people = new Map(
    state.members.filter((m) => !m.archived && canDelegate(m)).map((m) => [m.id, m.name]),
  )
  const owner = people.get(projectLeadId(target))
  const result = owner ? [owner] : []
  const key = projectKey(target)
  const ids = new Set(
    state.rooms.filter((r) => !isCoordinator(r) && projectKey(r) === key).map((r) => r.id),
  )
  for (const room of state.rooms) {
    if (!isCoordinator(room) || !people.has(room.leadId)) continue
    if (room.id === DEFAULT_COORDINATOR_ID || room.coordinated?.some((id) => ids.has(id)))
      result.push(room.name)
  }
  return result
}

// The same provider and even the same persona can act as multiple different
// recipients. Only a user addressing the responsible identity opens a reader.
export function readingScope(room: Room, entry: Entry) {
  if (
    entry.post?.group ||
    entry.post?.sender ||
    entry.grant?.paired ||
    entry.reportIds ||
    entry.reportTo ||
    entry.role ||
    entry.question ||
    entry.cooperation ||
    entry.relay ||
    entry.removedRelay
  )
    return
  if (entry.direct && !(entry.post?.contact && entry.memberId !== room.leadId)) return
  if (!isCoordinator(room)) return projectLeadId(room) === entry.memberId ? '当前项目' : undefined
  if (entry.memberId !== room.leadId) return
  return room.id === DEFAULT_COORDINATOR_ID ? '全部项目' : '已勾选项目'
}

// A read grant never expands the allowlist for dispatch. A custom assistant
// gets only the projects selected when the user sent the message and still
// selected now. Selecting one receiving chat represents the whole project.
export function readableRooms(rooms: Room[], origin: Room, entry: Entry) {
  const scope = readingScope(origin, entry)
  if (!scope) return []
  const projects = new Set<string>()
  if (scope === '当前项目') projects.add(projectKey(origin))
  if (scope === '已勾选项目') {
    const granted = new Set(
      origin.coordinated?.filter((id) => entry.grant?.scope?.[id] === epoch(origin, 'scope', id)),
    )
    for (const r of rooms) if (granted.has(r.id)) projects.add(projectKey(r))
  }
  return rooms.filter(
    (r) => !isCoordinator(r) && (scope === '全部项目' || projects.has(projectKey(r))),
  )
}

export interface ChatSource {
  entryId: string
  part: 'text' | 'result' | 'quote'
  start: number
  end: number
  version: number
}

type Speech = {
  row: Entry
  author: string
  kind: string
  part: ChatSource['part']
  text: string
  time: number
}

export interface Conversation {
  title: string
  kind: '群聊' | '聊天' | '单聊'
  project: string
  participants: string[]
  owner?: string
  updated: number
  messages: Speech[]
}

// Index references to already committed messages. A user's question may have
// several deliveries. Native prompts, status frames and tool output are never
// conversation text.
export function projectHistory(state: Snapshot, rooms: Room[], currentId: string) {
  const labels = projectLabels(rooms)
  const members = new Map(state.members.map((m) => [m.id, m]))
  const name = (id: string) => members.get(id)?.name || '已归档成员'
  const byRoom = new Map(rooms.map((r) => [r.id, r]))
  const main = new Map<string, Conversation>()
  const contacts = new Map<string, Conversation>()
  const seen = new Set<string>()
  const { asked } = discussionRecord(state.entries)
  function create(r: Room, contact?: string): Conversation {
    const group = r.chat?.participants
    const recipient = r.chat?.memberId || r.leadId
    return {
      title: contact ? r.contactTitles?.[contact] ?? '与' + name(contact) + '的单聊' : r.title || '',
      project: labels.get(projectKey(r))!,
      kind: contact ? '单聊' : group ? '群聊' : '聊天',
      participants: contact
        ? [name(contact)]
        : (group?.map(name) ?? (recipient ? [name(recipient)] : [])),
      owner: !contact && group ? name(recipient) : undefined,
      updated: r.createdAt,
      messages: [],
    }
  }
  for (const room of rooms) if (hasConfiguredChat(room) || room.title) main.set(room.id, create(room))
  for (const saved of state.entries) {
    const room = byRoom.get(saved.roomId)
    if (!room || saved.id === currentId) continue
    const e = publicEntry(saved)
    const post = e.post
    const contact = contactMemberId(e)
    const source = contact ? contacts : main
    const key = contact ? room.id + '\0' + contact : room.id
    let chat = source.get(key)
    if (!chat) {
      chat = create(room, contact)
      source.set(key, chat)
    }
    const author = members.get(e.memberId)
    const speaker = author ? authorName(author, e) : e.actor?.name || name(e.memberId)
    const add = (part: ChatSource['part'], who: string, kind: string, text: string) => {
      if (!text) return
      const time = part === 'result' ? replyTime(e) : e.createdAt
      chat.messages.push({ row: e, part, author: who, kind, text, time })
      chat.updated = Math.max(chat.updated, time)
    }
    const c = e.cooperation
    if (!post || !seen.has(post.id)) {
      if (post) seen.add(post.id)
      if (post?.sender) add('text', post.sender.name, post.panel ? '追问' : '群内转交', e.text)
      else if (e.relay?.phase === 'dispatch') add('text', '助理', '委托', e.text)
      else if (c?.phase === 'work') add('text', name(c.leadId), '委托', e.text)
      else if (!c && !e.reportIds && !e.relay && !e.removedRelay && e.role !== 'review') {
        add('text', '用户', '消息', e.text)
        if (!chat.title && e.text) chat.title = threadTopic(e)
      }
      if (post?.quote) add('quote', post.sender?.name || '用户', '引用', post.quote.text)
    }
    if (e.status !== 'done' || e.role === 'arrange') continue
    const kind = asked.has(e.id) ? '发言' :
      e.role === 'opinion'
        ? '独立意见'
        : e.role === 'respond'
          ? '回应'
          : e.role === 'alternative'
            ? '新方案'
            : e.role === 'moderate' || e.role === 'conclude'
              ? '讨论结论'
              : e.role === 'review' || c?.phase === 'review'
                ? '复核'
                : c?.question
                  ? '求助'
                  : e.question
                    ? '提问'
                    : c?.phase === 'return'
                      ? '汇总'
                      : '回复'
    add('result', speaker, kind, e.result)
  }
  const all = [...main.values(), ...contacts.values()]
  for (const c of all) {
    if (!c.title) c.title = c.kind === '群聊' ? '群聊' : '新聊天'
    c.messages.sort((a, b) => a.time - b.time)
  }
  return all.sort((a, b) => b.updated - a.updated)
}
