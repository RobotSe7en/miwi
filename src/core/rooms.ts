import { projectKey } from './labels.ts'
import type { Entry, Room, Snapshot } from './model.ts'
import { normalizeMemberName } from './routing.ts'
import { switchLead } from './team.ts'
import { busy } from './turns.ts'
export { DEFAULT_COORDINATOR_ID } from './model.ts'
export const DEFAULT_COORDINATOR_NAME = '小维'

export function coordinatorNameProblem(
  raw: string,
  rooms: Room[] = [],
  except?: string,
): string | undefined {
  const name = raw.trim()
  if (!name) return '请输入称呼'
  if ([...name].length > 32) return '称呼不能超过 32 个字符'
  const normalized = raw.normalize('NFKC')
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@|<>\x60]/u.test(normalized))
    return '称呼不能包含控制字符、换行、@、竖线、尖括号或反引号'
  if (/^(?:项目|群聊|群)?负责人$/.test(normalized.replace(/\s/gu, '')))
    return '请换个称呼，以免和负责人混淆'
  const key = normalizeMemberName(normalized)
  if (
    rooms.some(
      (r) =>
        isCoordinator(r) &&
        r.id !== except &&
        normalizeMemberName(r.name.normalize('NFKC')) === key,
    )
  )
    return '已有同名助理，请换一个称呼'
}

export function isCoordinator(room: Room) {
  return room.kind === 'assistant'
}

export function configureScope(state: Snapshot, room: Room, projects: string[]) {
  if (!isCoordinator(room)) throw Error('请在助理设置中选择要协调的项目')
  const keys = new Set<string>()
  for (const id of projects) {
    const target = state.rooms.find((r) => r.id === id)
    if (!target || isCoordinator(target)) throw Error('请选择有效项目')
    const key = projectKey(target)
    if (keys.has(key)) throw Error('每个项目只能选择一个聊天')
    keys.add(key)
  }
  return { ...room, coordinated: [...projects] }
}

export function setScope(
  state: Snapshot,
  room: Room,
  projects: string[],
  leadId = room.leadId,
  name = room.name,
) {
  const problem = coordinatorNameProblem(name, state.rooms, room.id)
  if (problem) throw Error(problem)
  name = name.trim()
  const scope = room.coordinated ?? []
  if (
    isCoordinator(room) &&
    leadId === room.leadId &&
    projects.length === scope.length &&
    projects.every((id, i) => scope[i] === id)
  ) {
    if (name === room.name) return state
    return { ...state, rooms: state.rooms.map((r) => (r.id === room.id ? { ...room, name } : r)) }
  }
  const configured = configureScope(state, room, projects)

  const revoked =
    (!!room.leadId && leadId !== room.leadId) || scope.some((id) => !projects.includes(id))
  const next = switchLead(
    state.members,
    { ...configured, name, authoritySeq: room.authoritySeq + Number(revoked) },
    leadId,
  )
  return { ...state, rooms: state.rooms.map((r) => (r.id === room.id ? next : r)) }
}
export function createCoordinator(
  state: Snapshot,
  id: string,
  at: number,
  name: string,
  leadId: string,
  projects: string[],
) {
  const problem = coordinatorNameProblem(name, state.rooms)
  if (problem) throw Error(problem)
  if (!leadId) throw Error('请选择担任助理的角色')
  const room: Room = {
    id,
    kind: 'assistant',
    name: name.trim(),
    createdAt: at,
    leadId: '',
    chatVersion: 1,
    authoritySeq: 0,
  }
  const next = switchLead(state.members, configureScope(state, room, projects), leadId)
  return { ...state, rooms: [...state.rooms, next] }
}

export function coordinatorRemovalProblem(room: Room, entries: Entry[]) {
  if (!isCoordinator(room)) return '请选择助理'
  if (entries.some((e) => e.roomId === room.id && busy(e, entries)))
    return '请先停止正在进行的工作，确认中断的执行结果'
}

export function deleteCoordinator(state: Snapshot, room: Room, name: string): Snapshot {
  if (room.name !== name) throw Error('助理称呼已更新，请重新确认')
  const problem = coordinatorRemovalProblem(room, state.entries)
  if (problem) throw Error(problem)

  return {
    ...state,
    rooms: state.rooms.filter((r) => r.id !== room.id),
    entries: state.entries.filter((e) => e.roomId !== room.id),
  }
}
