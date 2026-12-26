import type { RoomUpdate, Snapshot } from './public.ts'
import { modified } from './ports.ts'

export function changes(previous: Snapshot, next: Snapshot): RoomUpdate {
  const removed =
    next.rooms.length < previous.rooms.length
      ? previous.rooms.filter((r) => !next.rooms.some((room) => room.id === r.id)).map((r) => r.id)
      : undefined
  return {
    delta: true,
    revision: next.revision,
    ...(previous.members === next.members ? {} : { members: next.members }),
    ...(removed ? { removedRooms: removed } : {}),
    rooms: modified(previous.rooms, next.rooms),
    entries: modified(previous.entries, next.entries),
  }
}
