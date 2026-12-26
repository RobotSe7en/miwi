import type { Entry, Status } from './model.ts'

export function update(
  entry: Entry,
  at: number,
  status: Status,
  changes: Partial<Pick<Entry, 'result' | 'error' | 'text' | 'memberId'>> = {},
): Entry {
  return { ...entry, ...changes, status, version: entry.version + 1, updatedAt: at }
}

export function requireStatus(entry: Entry, ...allowed: Status[]) {
  if (!allowed.includes(entry.status)) throw new Error('当前状态不允许此操作')
}

export function stop(entry: Entry, at: number) {
  requireStatus(entry, 'draft', 'queued', 'running')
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
  return update(entry, at, entry.kind === 'task' ? 'review' : 'done', outcome)
}

export function interrupted(entry: Entry, at: number) {
  if (entry.status !== 'running' && entry.status !== 'stopping') return entry
  return update(entry, at, entry.kind === 'task' ? 'unknown' : 'stopped')
}
