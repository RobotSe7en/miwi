import { nativeReadOnly } from './scheduling.ts'
import type { Entry, Status, Member, Driver } from './model.ts'

export function update(
  entry: Entry,
  at: number,
  status: Status,
  changes: Partial<Pick<Entry, 'result' | 'error'>> = {},
): Entry {
  return { ...entry, ...changes, status, version: entry.version + 1, updatedAt: at }
}

export function requireStatus(entry: Entry, ...allowed: Status[]) {
  if (!allowed.includes(entry.status)) throw new Error('当前状态不允许此操作')
}

export function stop(entry: Entry, at: number) {
  requireStatus(entry, 'queued', 'running')
  return update(entry, at, entry.status === 'running' ? 'stopping' : 'stopped')
}

export function finish(
  entry: Entry,
  at: number,
  outcome: { result: string } | { error: string; result?: string },
) {
  if (entry.status === 'stopping') return update(entry, at, 'stopped')
  requireStatus(entry, 'running')
  if ('error' in outcome) return update(entry, at, 'failed', outcome)
  return update(entry, at, 'done', outcome)
}

export function reconcile(entry: Entry, at: number, recovery: string, finished: boolean) {
  // The native status probe confirms completion, but does not retrieve the answer.
  if (
    finished &&
    (entry.batchId || entry.blindBatchId) &&
    !entry.waitingBatchId &&
    !entry.result.trim()
  )
    return {
      ...update(entry, at, 'stopped'),
      recovery: recovery + ' 未保存答复，请核对后重试或跳过。',
    }
  return { ...update(entry, at, finished ? 'done' : 'unknown'), recovery }
}

export function needsRecovery(entry: Entry) {
  return entry.status === 'running' || entry.status === 'stopping'
}
export function suspended(entry: Entry, entries: Entry[]) {
  return (
    entry.status === 'done' &&
    !!entry.waitingBatchId &&
    !entries.some((e) => e.resumesEntryId === entry.id)
  )
}
export function busy(entry: Entry, entries: Entry[]) {
  return (
    entry.status === 'queued' ||
    entry.status === 'unknown' ||
    needsRecovery(entry) ||
    suspended(entry, entries)
  )
}
export function interrupted(
  entry: Entry,
  at: number,
  member?: Member,
  drivers: readonly Driver[] = [],
) {
  if (!needsRecovery(entry)) return entry
  if (entry.project && !nativeReadOnly(entry, member, drivers))
    return { ...update(entry, at, 'unknown'), absent: undefined }
  return update(entry, at, 'stopped')
}
