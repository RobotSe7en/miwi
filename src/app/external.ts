import type { ProjectInfo, Snapshot } from './public.ts'
import { replaceEntry } from './commands.ts'
import { update, requireStatus } from '../core/tasks.ts'

export function handoff(state: Snapshot, entryId: string, baseline?: ProjectInfo) {
  const entry = state.entries.find((e) => e.id === entryId)
  if (!entry) throw Error('找不到交接记录')
  requireStatus(entry, 'review', 'accepted', 'failed', 'stopped', 'done', 'draft')
  const project =
    baseline ?? entry.project ?? state.rooms.find((r) => r.id === entry.roomId)?.project
  if (!project) throw Error('请先关联 Git 项目')
  if (
    state.entries.some(
      (row) =>
        row.project?.root === project.root &&
        ['running', 'stopping', 'unknown'].includes(row.status),
    )
  )
    throw Error('此项目仍有任务占用，请先完成或停止后再交接')
  return replaceEntry(state, {
    ...update(entry, Date.now(), 'unknown'),
    external: true,
    previousStatus: entry.status,
    project,
  })
}

export function rollbackHandoff(state: Snapshot, entryId: string) {
  const entry = state.entries.find((e) => e.id === entryId)
  if (!entry?.external || !entry.previousStatus) throw Error('外部交接已结束')
  return replaceEntry(state, {
    ...update(entry, Date.now(), entry.previousStatus),
    previousStatus: undefined,
    external: undefined,
  })
}
