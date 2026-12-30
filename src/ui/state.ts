import type { RoomUpdate, Snapshot } from '../app/public'

function upsert<T extends { id: string }>(previous: T[], changes: T[]) {
  if (changes.length === 0) return previous
  const rows = previous.slice()
  for (const item of changes) {
    const index = rows.findIndex((row) => row.id === item.id)
    if (index === -1) rows.push(item)
    else rows[index] = item
  }
  return rows
}

export function receive(current: Snapshot | undefined, event: RoomUpdate): Snapshot | undefined {
  if (!event.delta && 'members' in event) return event
  if (!current) return current
  const removed = event.removedRooms
  const rooms = removed ? current.rooms.filter((r) => !removed.includes(r.id)) : current.rooms
  const deleted = event.removedEntries && new Set(event.removedEntries)
  const entries = removed || deleted
    ? current.entries.filter(e => !removed?.includes(e.roomId) && !deleted?.has(e.id))
    : current.entries
  return {
    readOnlyDrivers: current.readOnlyDrivers,
    members: 'members' in event ? event.members : current.members,
    revision: event.revision,
    rooms: upsert(rooms, event.rooms),
    entries: upsert(entries, event.entries),
  }
}
