import type { Entry, Room, Snapshot } from './model.ts'
import { projectKey } from './labels.ts'
import { isCoordinator, setScope } from './rooms.ts'
import { busy } from './turns.ts'

export function chatRemoval(room: Room, entries: Entry[]) {
  // A parallel reply can finish after the last inserted entry. A confirmation
  // opened during that work must expire when the reply is saved.
  const latest =
    entries.findLast((e) => e.roomId === room.id && busy(e, entries)) ??
    entries.findLast((e) => e.roomId === room.id)
  return {
    type: 'deleteChat' as const,
    roomId: room.id,
    version: room.chatVersion,
    latest: latest && { id: latest.id, version: latest.version },
    title: room.title,
    noteVersion: room.note?.version,
  }
}
function removeRooms(state: Snapshot, ids: Set<string>, retained?: Room) {
  const deleted = state.entries.filter((e) => ids.has(e.roomId))
  if (deleted.some((e) => busy(e, state.entries)))
    throw Error('请先停止正在进行的工作，确认中断的执行结果')
  const batches = new Set(deleted.map((e) => e.batchId).filter(Boolean))
  if (
    state.entries.some(
      (e) =>
        (batches.has(e.id) || (e.resumesEntryId && batches.has(e.resumesEntryId))) &&
        !ids.has(e.roomId) &&
        busy(e, state.entries),
    )
  )
    throw Error('还有跨聊天的等待，请先停止')
  if (!retained)
    for (const master of state.rooms) {
      if (!isCoordinator(master) || !master.coordinated?.some((id) => ids.has(id))) continue
      state = setScope(
        state,
        master,
        master.coordinated.filter((id) => !ids.has(id)),
      )
    }
  return {
    ...state,
    rooms: retained
      ? state.rooms.map((r) => (r.id === retained.id ? retained : r))
      : state.rooms.filter((r) => !ids.has(r.id)),
    entries: state.entries.filter((e) => !ids.has(e.roomId)),
  }
}
export function deleteProject(state: Snapshot, room: Room, revision: number, _at: number) {
  if (isCoordinator(room)) throw Error('请在助理设置中修改或删除助理')
  if (state.revision !== revision) throw Error('工作区已更新，请重新确认要删除的项目')
  const ids = new Set(
    state.rooms
      .filter((r) => !isCoordinator(r) && projectKey(r) === projectKey(room))
      .map((r) => r.id),
  )
  return removeRooms(state, ids)
}
export function deleteRoom(state: Snapshot, room: Room, _at: number) {
  if (isCoordinator(room)) throw Error('请在助理设置中修改或删除助理')
  if (state.rooms.length < 2) throw Error('请至少保留一个项目')
  return removeRooms(state, new Set([room.id]))
}
export function deleteChat(
  state: Snapshot,
  room: Room,
  cmd: {
    version: number
    latest?: { id: string; version: number }
    title?: string
    noteVersion?: number
  },
  _at: number,
) {
  if (isCoordinator(room)) throw Error('请在助理设置中修改或删除助理')
  const current = chatRemoval(room, state.entries)
  if (
    current.version !== cmd.version ||
    current.latest?.id !== cmd.latest?.id ||
    current.latest?.version !== cmd.latest?.version ||
    current.title !== cmd.title ||
    current.noteVersion !== cmd.noteVersion
  )
    throw Error('聊天已更新，请重新确认删除')
  const keep = !state.rooms.some((r) => r.id !== room.id && projectKey(r) === projectKey(room))
  const { title, note, dmMemberId, participants, ...project } = room
  return removeRooms(
    state,
    new Set([room.id]),
    keep
      ? { ...project, kind: 'chat', chatVersion: 0, authoritySeq: room.authoritySeq + 1 }
      : undefined,
  )
}
