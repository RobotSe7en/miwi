import type { Assignment, Member, Room, Snapshot } from './model.ts'
import { projectKey } from './labels.ts'
import { busy } from './turns.ts'

export function canDelegate(member: Pick<Member, 'driver'>) {
  return member.driver !== 'pi'
}

type Team = Pick<Room, 'leadId' | 'team'>

// A default recipient alone never enables delegation.
export function teamFor(room: Team): Assignment[] {
  return room.team ?? (room.leadId ? [{ memberId: room.leadId }] : [])
}

export function teamIds(room: Team) {
  const ids = new Set<string>()
  if (room.leadId) ids.add(room.leadId)
  for (const row of room.team ?? []) ids.add(row.memberId)
  return ids
}

export function labelsFor(room: Team, id: string) {
  const labels = new Set<string>()
  if (id === projectLeadId(room)) labels.add('项目负责人')
  const duty = room.team?.find((row) => row.memberId === id)?.duty
  if (duty) labels.add(duty)
  return [...labels]
}

export function sameAssignment(a: Assignment, b?: Assignment) {
  return a.memberId === b?.memberId && a.duty === b.duty
}

export function sameTeam(a: Team, b: Team) {
  const first = teamFor(a),
    second = teamFor(b)
  return (
    a.leadId === b.leadId &&
    first.length === second.length &&
    first.every((row, i) => sameAssignment(row, second[i]))
  )
}

export function teamProblem(members: Member[], team: Assignment[], leadId: string) {
  const active = new Map(members.filter((m) => !m.archived).map((m) => [m.id, m]))
  const seen = new Set<string>()
  for (const { memberId } of team) {
    if (!active.has(memberId)) return '成员不存在或已停用'
    if (seen.has(memberId)) return '同一身份只能加入一次，请另建角色'
    seen.add(memberId)
  }
  if (leadId && !seen.has(leadId)) return '请从项目成员中指定项目负责人'
}
export function configureTeam(members: Member[], team: Assignment[], leadId: string): Team {
  const error = teamProblem(members, team, leadId)
  if (error) throw Error(error)
  const configured = team.some((row) => row.memberId !== leadId || row.duty)
  return { leadId, team: configured ? team : undefined }
}

export function switchLead(members: Member[], room: Room, leadId: string): Room {
  const lead = members.find((m) => m.id === leadId && !m.archived)
  if (leadId && !lead) throw Error('成员不存在或已停用')
  if (room.kind === 'assistant' && lead && !canDelegate(lead)) throw Error('此程序不支持跨项目委托')
  if (leadId && room.team && !room.team.some((row) => row.memberId === leadId))
    throw Error('请先在项目设置中加入此成员')
  return { ...room, leadId }
}

export function projectLeadId(room: Team) {
  return room.leadId
}

export function participants(room: Room) {
  if (room.kind === 'dm') return room.dmMemberId ? [room.dmMemberId] : []
  return room.participants ?? (room.leadId ? [room.leadId] : [])
}

export function changeTeam(
  state: Snapshot,
  room: Room,
  team: Assignment[],
  leadId: string,
): Snapshot {
  const config = configureTeam(state.members, team, leadId)
  const key = projectKey(room)
  const ids = teamIds(config)
  const removed = [...teamIds(room)].filter((id) => !ids.has(id))
  const rooms = state.rooms.map((r) => {
    if (projectKey(r) !== key || sameTeam(r, config)) return r
    if (
      removed.length &&
      state.entries.some(
        (e) => e.roomId === r.id && removed.includes(e.memberId) && busy(e, state.entries),
      )
    )
      throw Error('不能移除还有未完成消息的成员')
    const changed = r.leadId !== leadId
    const reduced = !!r.participants?.some((id) => removed.includes(id))
    let group = reduced ? r.participants!.filter((id) => !removed.includes(id)) : r.participants
    if (group && changed) {
      if (!leadId) throw Error('项目仍有群聊，请指定项目负责人')
      if (!group.includes(leadId)) group = [leadId, ...group]
      if (group.length > 64) throw Error('群聊已满，请先为项目负责人腾出一个名额')
    }
    return {
      ...r,
      ...config,
      kind: group && group.length < 2 ? ('chat' as const) : r.kind,
      participants: group && group.length >= 2 ? group : undefined,
      chatVersion: r.chatVersion + Number(changed || reduced),
      authoritySeq: r.authoritySeq + Number((!!r.leadId && changed) || removed.length > 0),
    }
  })
  return { ...state, rooms }
}
