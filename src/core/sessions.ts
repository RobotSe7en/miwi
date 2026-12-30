import type { Entry } from './model.ts'

export function sessionKeyFor(entry: Entry, entries: Entry[]) {
  if (entry.resumesEntryId && !entry.fresh) {
    const parent = entries.find((e) => e.id === entry.resumesEntryId)
    if (parent) return parent.sessionKey
  }
  const key = entry.roomId + '_' + entry.memberId + '_' + entry.id
  if (entry.fresh || entry.blindBatchId) return key
  const prev = entries.findLast(
    (e) => e.roomId === entry.roomId && e.memberId === entry.memberId && e.waitingUser == null,
  )
  if (
    !prev ||
    prev.status !== 'done' ||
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
