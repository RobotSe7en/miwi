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
  if ('members' in event) return event
  if (!current) return current
  return {
    ...current,
    revision: event.revision,
    rooms: upsert(current.rooms, event.rooms),
    entries: upsert(current.entries, event.entries),
  }
}
