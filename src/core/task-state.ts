import type { Entry } from './model.ts'

// Retries and replies to help create new deliveries, retaining one workId.
export function latestTasks(entries: Entry[], batchId?: string) {
  const latest = new Map<string, Entry>()
  for (const row of entries) {
    const t = row.task
    if (t && t.phase !== 'help' && t.phase !== 'peer_reply' && (!batchId || batchId === t.batchId))
      latest.set(t.workId, row)
  }
  return [...latest.values()]
}
export const taskLabels = {
  waiting: '等待依赖',
  waiting_peer: '等待同伴答复',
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
  if (task.phase === 'help' || task.phase === 'peer_reply') return true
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
  if (task.waitingPeer && !task.delivery) return 'waiting_peer'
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

export function activePeerReply(entries: Entry[], batchId: string, messageId?: string) {
  return entries.some(
    (e) =>
      e.task?.batchId === batchId &&
      e.task.phase === 'peer_reply' &&
      (!messageId || e.task.replyFor?.messageId === messageId) &&
      ['queued', 'running', 'stopping', 'unknown'].includes(e.status),
  )
}

export function canAnswerPeer(entry: Entry, entries: Entry[]) {
  const task = entry.task
  const pending = task?.waitingPeer
  if (!task || !pending || pending.replyId || entry.status !== 'done') return false
  const latest = latestTasks(entries, task.batchId)
  const target = latest.find((e) => e.task!.key === pending.toTaskKey)
  return (
    latest.includes(entry) &&
    (target?.status === 'failed' || target?.status === 'stopped') &&
    !activePeerReply(entries, task.batchId, pending.messageId)
  )
}

// A single implementer may still have several tasks in one batch.
export function batchComplete(latest: Entry[]) {
  if (!latest.every((row) => row.status === 'done' && row.task?.delivery)) return false
  return latest.some((row) => {
    const task = row.task!
    if (task.phase === 'integrate') return task.delivery!.integrated
    return !task.multi && (row.project?.kind === 'folder' || task.delivery!.integrated)
  })
}

export function missingReport(entry: Entry, entries: Entry[], result = entry.result) {
  const task = entry.task
  if (task?.phase === 'peer_reply') {
    if (!task.replyFor?.replyId && !result.trim()) return '尚未答复同伴提问，请重试。'
    return
  }
  if (task && task.phase !== 'help' && !task.delivery && !task.help && !task.waitingPeer)
    return '成员未报告交付，任务未完成。请核对成员答复后继续。'
  if (entry.post?.implementation && !entries.some((e) => e.task?.batchId === entry.id))
    return '负责人尚未分派任务，请查看答复。'
}
