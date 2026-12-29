import type { RoomUpdate, Snapshot } from './public.ts'
import { modified, removedEntries } from './ports.ts'
import { publicEntry } from '../core/chat.ts'

export function publicSnapshot(state: Snapshot): Snapshot {
  return { ...state, entries: state.entries.map(publicEntry) }
}

export function changes(previous: Snapshot, next: Snapshot): RoomUpdate {
  const removed =
    next.rooms.length < previous.rooms.length
      ? previous.rooms.filter((r) => !next.rooms.some((room) => room.id === r.id)).map((r) => r.id)
      : undefined
  const deleted = removedEntries(previous, next)
  return {
    delta: true,
    revision: next.revision,
    ...(previous.members === next.members ? {} : { members: next.members }),
    ...(removed ? { removedRooms: removed } : {}),
    ...(deleted ? { removedEntries:deleted } : {}),
    rooms: modified(previous.rooms, next.rooms),
    entries: modified(previous.entries, next.entries).map(publicEntry),
  }
}
