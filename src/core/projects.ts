import type { ProjectInfo, Room, Snapshot } from './model.ts'
import { projectKey, projectName } from './labels.ts'
import { projectLeadId, withAuthority } from './team.ts'

// A new conversation inherits the project and assignments, never the
// previous participants, private titles, board or conversation history.
export function newProjectChat(source: Room, id: string, createdAt: number, memberId = source.leadId): Room {
  const { name, leadId, team, project } = source
  const room: Room = {
    id, name, leadId, team, project, createdAt,
    chat: { memberId, version: 1, ...(!project && { projectId: projectKey(source) }) },
  }
  const owner = projectLeadId(source)
  return owner === leadId ? room : withAuthority(room, room, owner)
}

export function namedProject(project: ProjectInfo, name: string): Room['project'] {
  const folder = project.root.split(/[\\/]/).at(-1)
  return !name || name === folder || name === folder?.slice(0, 56)
    ? project
    : { ...project, displayName: name }
}

// Project membership and display names are independent of the recipient,
// the project folder and the title of an individual conversation.
export function renameProject(
  state: Snapshot,
  room: Room,
  { from, to }: { from: string; to: string },
): Snapshot {
  if (projectName(room) !== from) throw Error('项目名称已更新，请重新载入')
  if (from === to) return state
  const key = projectKey(room)
  const rooms = state.rooms.map((r) => {
    if (projectKey(r) !== key) return r
    if (!r.project) return { ...r, name: to }
    const { displayName, ...location } = r.project
    return { ...r, name: to, project: namedProject(location, to) }
  })
  return { ...state, rooms }
}
