import type { RoomUpdate, Snapshot } from './public.ts'

// The store preserves object identity for untouched rows. Only the first load
// needs a complete history. An update carries just the affected rows.
export function changes(previous: Snapshot, next: Snapshot): RoomUpdate {
  if (previous.members !== next.members || next.rooms.length < previous.rooms.length) return next
  return {
    revision: next.revision,
    rooms: next.rooms.filter((room, i) => room !== previous.rooms[i]),
    entries: next.entries.filter((entry, i) => entry !== previous.entries[i]),
  }
}
