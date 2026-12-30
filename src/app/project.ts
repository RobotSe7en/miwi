import type { Snapshot } from './public.ts'
import type { Workspaces, ProjectInfo } from './ports.ts'

// Git searches parent directories when a nested checkout disappears.
// Never silently widen a previously selected project to that parent.
export async function refreshProject(workspace: Workspaces, project: ProjectInfo) {
  const latest = await workspace.inspect(project.root)
  if (latest.root !== project.root) throw Error('项目目录已变化，请重新选择仓库')
  if (project.kind !== 'folder' && latest.kind === 'folder')
    throw Error('原 Git 仓库已不存在，请重新选择项目目录')
  return latest
}

export async function currentChanges(
  workspace: Workspaces,
  project: ProjectInfo,
  observed: (current: ProjectInfo) => void,
  file?: string,
) {
  const current = await refreshProject(workspace, project)
  observed(current)
  return workspace.diffSnapshot(current, file)
}

// A checkout can be shared by several threads. Only the run just starting
// adopts a refreshed branch; historical messages retain their original base.
export function observeProject(state: Snapshot, project: ProjectInfo, starting?: string): Snapshot {
  const stale = (old?: ProjectInfo) =>
    old?.root === project.root &&
    (old.kind !== project.kind ||
      old.branch !== project.branch ||
      old.head !== project.head ||
      old.dirty !== project.dirty)
  const updateRooms = state.rooms.some((r) => stale(r.project))
  const run =
    starting &&
    state.entries.find((e) => e.id === starting && e.status === 'running' && stale(e.project))
  if (!updateRooms && !run) return state
  return {
    ...state,
    rooms: updateRooms
      ? state.rooms.map((r) => (stale(r.project) ? { ...r, project:{...project,displayName:r.project?.displayName} } : r))
      : state.rooms,
    entries: run ? state.entries.map((e) => (e === run ? { ...e, project } : e)) : state.entries,
  }
}
