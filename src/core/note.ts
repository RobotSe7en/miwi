import type { Snapshot, Room, RoomNote } from './model.ts'
export type { RoomNote }

export function updateNote(
  state: Snapshot,
  room: Room,
  change: { baseVersion: number; body: string; locked?: string },
  by: string,
  at: number,
) {
  if ((room.note?.version ?? 0) !== change.baseVersion)
    throw Error('置顶笔记已更新，请重新读取后再保存')
  if (change.locked !== undefined && by !== 'user') throw Error('只有用户可以修改红线')
  const note: RoomNote = {
    version: change.baseVersion + 1,
    locked: change.locked ?? room.note?.locked ?? '',
    body: change.body,
    updatedBy: by,
    updatedAt: at,
  }
  if (new TextEncoder().encode(formatNote(note)).byteLength > 12 * 1024)
    throw Error('置顶笔记与红线合计超过 12 KB，请精简后保存')
  return { ...state, rooms: state.rooms.map((r) => (r.id === room.id ? { ...r, note } : r)) }
}
export function formatNote(note: RoomNote) {
  return [
    '置顶笔记 v' + note.version,
    '用户红线',
    note.locked || '无',
    '目标与共识',
    note.body || '无',
  ].join('\n')
}
