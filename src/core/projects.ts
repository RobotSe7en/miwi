import type { ProjectInfo, Room, Snapshot } from './model.ts'
import { projectKey, projectName } from './labels.ts'

export function newProjectChat(
  source: Room,
  id: string,
  createdAt: number,
  memberId = source.leadId,
): Room {
  const { name, leadId, team, project } = source
  const dm = memberId && memberId !== leadId
  return {
    id,
    name,
    leadId,
    team,
    project,
    createdAt,
    projectKey: projectKey(source),
    kind: dm ? 'dm' : 'chat',
    dmMemberId: dm ? memberId : undefined,
    chatVersion: 1,
    authoritySeq: 0,
  }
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
