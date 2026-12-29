import type { Entry } from './model.ts'

// Retries and replies to help create new deliveries, retaining one workId.
export function latestTasks(entries: Entry[], batchId?: string) {
  const latest = new Map<string, Entry>()
  for (const row of entries) {
    const t = row.task
    if (t && t.phase !== 'help' && (!batchId || batchId === t.batchId)) latest.set(t.workId, row)
  }
  return [...latest.values()]
}
export const taskLabels = {
  waiting: '等待依赖',
  queued: '排队中',
  running: '执行中',
  blocked: '需要协助',
  failed: '失败',
  unknown: '状态未确认',
  stopped: '已停止',
  stopping: '停止中',
  delivered: '已交付',
  integrated: '已集成',
}
export function dependenciesReady(entry: Entry, entries: Entry[]) {
  const task = entry.task!
  if (task.phase === 'help') return true
  const owner = entries.find((e) => e.id === task.batchId)
  if (owner?.status !== 'done') return false
  if (!task.dependsOn?.length) return true
  const latest = latestTasks(entries, task.batchId)
  return task.dependsOn.every((key) =>
    latest.some((e) => e.task!.key === key && e.status === 'done' && e.task!.delivery),
  )
}

export function taskStatus(entry: Entry, entries: Entry[]): keyof typeof taskLabels {
  const task = entry.task!
  if (entry.status === 'queued' && !dependenciesReady(entry, entries)) return 'waiting'
  if (entry.status !== 'done') return entry.status
  if (task.help && !task.delivery) return 'blocked'
  if (!task.delivery) return 'failed'
  if (
    task.delivery.integrated ||
    entries.some(
      (e) =>
        e.task?.batchId === task.batchId &&
        e.task.phase === 'integrate' &&
        e.status === 'done' &&
        e.task.delivery?.integrated,
    )
  )
    return 'integrated'
  return 'delivered'
}

// A paused dependency never occupies a process or the room's next turn.
export function taskBlocked(entry: Entry, entries: Entry[]) {
  return !!entry.task && !dependenciesReady(entry, entries)
}

export function cleanupStatus(entry: Entry, entries: Entry[]) {
  const task = entry.task!
  const own = task.delivery?.cleanup
  if (own !== 'pending') return own
  const integration = entries.findLast(
    (e) => e.task?.batchId === task.batchId && e.task.phase === 'integrate' && e.status === 'done',
  )
  return integration?.task?.delivery?.cleanup ?? own
}

export function missingReport(entry: Entry, entries: Entry[]) {
  if (entry.task && entry.task.phase !== 'help' && !entry.task.delivery && !entry.task.help)
    return '成员未报告交付，任务未完成。请核对成员答复后继续。'
  if (entry.post?.implementation && !entries.some((e) => e.task?.batchId === entry.id))
    return '负责人尚未分派任务，请查看答复。'
}
