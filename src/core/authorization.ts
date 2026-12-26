import type { Entry, Member, ProjectInfo } from './model.ts'

export function authorizeTask(member: Member, project?: ProjectInfo) {
  if (member.driver && !project) throw new Error('实施任务需要选择已提交的 Git 项目')
}

export function reviewed(entry: Entry) {
  if (
    entry.inPlace ||
    entry.status !== 'accepted' ||
    !entry.project ||
    !entry.worktree ||
    !entry.changes?.diff ||
    entry.changes.blocked
  ) {
    throw new Error('请先验收包含可用差异的任务')
  }
  return { project: entry.project, worktree: entry.worktree, changes: entry.changes }
}
