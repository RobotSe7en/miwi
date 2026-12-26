import type { Workspaces } from './ports.ts'
import type { Entry, ProjectInfo, Request, Snapshot } from './public.ts'
import type { Prepared } from './commands.ts'
import { currentEntry } from './commands.ts'
import { reviewed } from '../core/authorization.ts'

// Git searches parent directories when a nested checkout disappears.
// Never silently widen a previously selected project to that parent.
export async function refreshProject(workspace: Workspaces, project: ProjectInfo) {
  const latest = await workspace.inspect(project.root)
  if (latest.root !== project.root) throw Error('项目目录已变化，请重新选择仓库')
  return latest
}

// Only the host can attach a Git baseline. The renderer supplies an intent.
export class ProjectActions {
  private readonly busy = new Map<string, Entry>()
  constructor(private readonly workspace: Workspaces) {}

  assertFree(entry: Entry, root?: string) {
    if (
      this.busy.has(entry.id) ||
      (root && [...this.busy.values()].some((e) => e.project?.root === root))
    )
      throw Error('正在核对或更新此项目，请稍候')
  }

  // Keep the reservation through the database commit, without holding a SQL
  // transaction over Git or blocking discussion in the same project.
  async run(
    request: Request,
    state: Snapshot,
    commit: (prepared: Prepared, entry?: Entry) => void | Promise<void>,
  ) {
    const c = request.command
    const entry = 'entryId' in c ? currentEntry(state, c) : undefined
    if (c.type === 'deleteRoom' && [...this.busy.values()].some((e) => e.roomId === c.roomId))
      throw Error('项目正在更新，请稍候再删除')
    const writes =
      c.type === 'apply' || c.type === 'cleanup' || (c.type === 'approve' && entry?.inPlace)
    if (entry) this.assertFree(entry, writes ? entry.project?.root : undefined)
    const lock =
      entry && (writes || ['verify', 'returnExternal', 'resolve', 'reconcile'].includes(c.type))
    if (lock) this.busy.set(entry.id, entry)
    try {
      await commit(await this.prepare(request, state), entry)
    } finally {
      if (lock) this.busy.delete(entry.id)
    }
  }

  async prepare(request: Request, state: Snapshot): Promise<Prepared> {
    const c = request.command
    if (c.type === 'createRoom' && c.path)
      return { ...request, project: await this.workspace.inspect(c.path) }
    if (c.type === 'draft' || c.type === 'edit' || c.type === 'retry') {
      const assignment = c.type === 'retry' ? currentEntry(state, c) : c
      if (
        ('kind' in assignment && assignment.kind === 'chat') ||
        (assignment.role && assignment.role !== 'execute')
      )
        return request
      const project = state.rooms.find((r) => r.id === c.roomId)?.project
      if (project) return { ...request, project: await refreshProject(this.workspace, project) }
    }
    if (c.type === 'apply' || c.type === 'cleanup') {
      const entry = currentEntry(state, c)
      const { project, worktree, changes } = reviewed(entry)
      if (
        state.entries.some(
          (e) =>
            e.project?.root === project.root &&
            (e.external || e.inPlace) &&
            ['queued', 'running', 'stopping', 'unknown'].includes(e.status),
        )
      )
        throw new Error('当前目录仍由其他任务使用')
      if (c.type === 'apply') {
        if (entry.applied) throw new Error('该变更已经应用')
        await this.workspace.apply(project, worktree, changes)
      } else {
        if (!entry.applied) throw new Error('保留尚未应用的工作区')
        const now = await this.workspace.diff(worktree, project.head)
        if (now.blocked || now.diff !== changes.diff)
          throw new Error('工作区有新的改动，请保留并手动核对')
        await this.workspace.remove(project.root, worktree)
      }
    }
    return request
  }
}
