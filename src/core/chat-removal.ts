import { contactMemberId, savedChatTitle, setChatTitle } from './chat.ts'
import { projectKey } from './labels.ts'
import type { Entry, Room, Snapshot } from './model.ts'
import { isCoordinator, removeProjectEntries, setScope } from './relay.ts'

// Only pin the conversation being confirmed. Work in other chats can continue.
export function chatRemoval(room: Room, entries: Entry[], contactId?: string) {
  const latest = entries.findLast(e => e.roomId === room.id && contactMemberId(e) === contactId)
  const title = savedChatTitle(room,contactId)
  return {
    type:'deleteChat' as const, roomId:room.id, version:room.chat?.version ?? 0,
    ...(contactId && {contactId}), ...(latest && {latest:{id:latest.id,version:latest.version}}),
    ...(title && {title}),
    ...(!contactId && { boardVersion:room.board?.version, planVersion:room.publication?.version }),
  }
}

function checkIdle(entries: Entry[]) {
  if (entries.some(e => ['running','stopping','queued','unknown'].includes(e.status)))
    throw Error('请先停止正在进行的工作，确认中断的执行结果')
}

function removeRooms(state: Snapshot, ids: Set<string>, at: number, retained?: Room) {
  for (const master of state.rooms) {
    if (isCoordinator(master) && master.coordinated?.some(id => ids.has(id)))
      state = setScope(state, master, master.coordinated.filter(id => !ids.has(id)), at)
  }
  return {
    ...state,
    rooms: retained ? state.rooms.map(r => r.id === retained.id ? retained : r) : state.rooms.filter(r => !ids.has(r.id)),
    entries: removeProjectEntries(state.entries, ids, !!retained),
  }
}

function emptyProject(room: Room): Room {
  const { title, board, publication, chat, ...project } = room
  // A directoryless sibling needs its project key even after its conversation is cleared.
  return chat?.projectId
    ? {...project, chat:{memberId:room.leadId,version:chat.version+1,projectId:chat.projectId,projectOnly:true}}
    : project
}

export function deleteProject(state: Snapshot, room: Room, revision: number, at: number) {
  if (isCoordinator(room)) throw Error('请在助理设置中修改或删除助理')
  if (state.revision !== revision) throw Error('工作区已更新，请重新确认要删除的项目')
  const key = projectKey(room)
  const ids = new Set(state.rooms.filter(r => !isCoordinator(r) && projectKey(r) === key).map(r => r.id))
  checkIdle(state.entries.filter(e => ids.has(e.roomId)))
  return removeRooms(state, ids, at)
}

export function deleteRoom(state: Snapshot, room: Room, at: number) {
  if (isCoordinator(room)) throw Error('请在助理设置中修改或删除助理')
  if (state.rooms.length < 2) throw Error('请至少保留一个项目')
  checkIdle(state.entries.filter(e => e.roomId === room.id))
  return removeRooms(state, new Set([room.id]), at)
}

export function deleteChat(state: Snapshot, room: Room, command: ReturnType<typeof chatRemoval> & {keepContacts?:true}, at: number) {
  if (isCoordinator(room)) throw Error('请在助理设置中修改或删除助理')
  const {contactId} = command
  const current = chatRemoval(room, state.entries, contactId)
  if (current.version !== command.version || current.latest?.id !== command.latest?.id ||
      current.latest?.version !== command.latest?.version ||
      current.title !== command.title || current.boardVersion !== command.boardVersion ||
      current.planVersion !== command.planVersion)
    throw Error('聊天已更新，请重新确认删除')
  const rows = state.entries.filter(e => e.roomId === room.id)
  const target = rows.filter(e => contactMemberId(e) === contactId)
  checkIdle(target)
  if (contactId) {
    if (!target.length) throw Error('这段单聊已不存在')
    const removed = new Set(target)
    return { ...setChatTitle(state,room,contactId,''), entries: state.entries.filter(e => !removed.has(e)) }
  }
  const keepProject = !!command.keepContacts || rows.length !== target.length ||
    !state.rooms.some(r => r !== room && projectKey(r) === projectKey(room))
  return removeRooms(state, new Set([room.id]), at, keepProject ? emptyProject(room) : undefined)
}
