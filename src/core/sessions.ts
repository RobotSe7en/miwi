import type { Entry, Room } from './model.ts'

export function lastTurn(entry: Entry, entries: Entry[]) {
  return entries.findLast(
    (e) => e.roomId === entry.roomId && e.memberId === entry.memberId && e.waitingUser == null,
  )
}

export function sessionKeyFor(entry: Entry, entries: Entry[], kind?: Room['kind']) {
  const key = entry.roomId + '_' + entry.memberId + '_' + entry.id
  if (entry.fresh || entry.blindBatchId) return key
  if (entry.resumesEntryId) {
    const parent = entries.find((e) => e.id === entry.resumesEntryId)
    return parent && parent.paired === entry.paired ? parent.sessionKey : key
  }
  const prev = lastTurn(entry, entries)
  if (!prev) return key
  const resumable =
    prev.status === 'done' ||
    (kind === 'assistant' && (prev.status === 'stopped' || prev.status === 'failed'))
  if (
    !resumable ||
    prev.waitingBatchId ||
    prev.blindBatchId ||
    prev.actor?.version !== entry.actor?.version ||
    prev.readOnly !== entry.readOnly ||
    prev.actor?.approval !== entry.actor?.approval ||
    prev.authoritySeq !== entry.authoritySeq ||
    prev.project?.root !== entry.project?.root ||
    prev.paired !== entry.paired
  )
    return key
  return prev.sessionKey
}
