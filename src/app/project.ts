import type { Workspaces } from './ports.ts'
import type { Request, Snapshot } from './public.ts'
import type { Prepared } from './commands.ts'
import { currentEntry } from './commands.ts'
import { reviewed } from '../core/authorization.ts'

// Only the host can attach a Git baseline. The renderer supplies an intent.
export class ProjectActions {
  private readonly busy = new Set<string>()
  constructor(private readonly workspace: Workspaces) {}

  async prepare(request: Request, state: Snapshot): Promise<Prepared> {
    const c = request.command
    if (c.type === 'createRoom' && c.path)
      return { ...request, project: await this.workspace.inspect(c.path) }
    if (c.type === 'draft' || c.type === 'edit' || c.type === 'retry') {
      const project = state.rooms.find((r) => r.id === c.roomId)?.project
      if (project) return { ...request, project: await this.workspace.inspect(project.root) }
    }
    if (c.type === 'apply' || c.type === 'cleanup') {
      const entry = currentEntry(state, c)
      const { project, worktree, changes } = reviewed(entry)
      if (
        state.entries.some(
          (e) =>
            e.project?.root === project.root &&
            (e.external || e.inPlace) &&
            ['running', 'stopping', 'unknown'].includes(e.status),
        )
      )
        throw new Error('当前目录仍由其他任务使用')
      if (this.busy.has(project.root)) throw new Error('正在操作此项目，请稍候')
      this.busy.add(project.root)
      try {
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
      } finally {
        this.busy.delete(project.root)
      }
    }
    return request
  }
}
