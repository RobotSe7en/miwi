import type { Assignment, Entry, Grant, Member, Room } from './model.ts'
import { DEFAULT_COORDINATOR_ID } from './model.ts'
import { stop } from './turns.ts'

export function canDelegate(member: Pick<Member, 'driver'>) {
  return member.driver !== 'pi'
}

export function coordinatorChatProblem(
  room: Room,
  member: Member,
  direct?: boolean,
  reportTo?: string,
) {
  if (!room.leadId || member.id !== room.leadId || direct || reportTo)
    return '要直接联系项目成员，请从跨项目助理切换到项目聊天'
  if (!canDelegate(member)) return '此程序不支持跨项目委托'
}

type Team = Pick<Room, 'leadId' | 'team' | 'authority'>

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
  else if (id === room.leadId) labels.add('聊天负责人')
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
  if (room.kind === 'coordinator' && lead && !canDelegate(lead))
    throw Error('此程序不支持跨项目委托')
  if (leadId && room.team && !room.team.some((row) => row.memberId === leadId))
    throw Error('请先在项目设置中加入此成员')
  return { ...room, leadId }
}

export function leadEpoch(room: Room) {
  return room.authority?.lead ?? 0
}

// A change limited to one chat must not grant access to sibling conversations.
export function projectLeadId(room: Team) {
  return room.authority?.projectLeadId ?? room.leadId
}

// The project owner can be contacted in a chat with different assignments.
// Such a message carries a generation, with no team or dispatch destinations.
export function messageGrant(
  room: Room,
  id: string,
  direct: boolean,
  contact?: boolean,
  paired?: true,
): Grant | undefined {
  const coordination = !direct && id === room.leadId
  const owner = contact && id !== room.leadId && id === projectLeadId(room)
  if (!coordination && !owner && !paired) return
  const grant = coordination ? grantFor(room) : { lead: leadEpoch(room) }
  // A retry belongs to a delivery. The original post and its other deliveries
  // are immutable, even when a different device asks for another attempt.
  return paired ? { ...grant, paired } : grant
}

export function epoch(room: Room, kind: 'team' | 'scope', id: string) {
  return room.authority?.[kind]?.[id] ?? 0
}

export function grantFor(room: Room): Grant {
  const lead = leadEpoch(room)
  if (room.kind === 'coordinator') {
    const read = room.id === DEFAULT_COORDINATOR_ID ? {} : { readEpoch: room.authority?.seq ?? 0 }
    return {
      lead,
      ...read,
      scope: Object.fromEntries(
        (room.coordinated ?? []).map((id) => [id, epoch(room, 'scope', id)]),
      ),
    }
  }
  return {
    lead,
    team: Object.fromEntries(
      (room.team ?? [])
        .filter((row) => row.memberId !== room.leadId)
        .map(({ memberId }) => [memberId, epoch(room, 'team', memberId)]),
    ),
  }
}

// Idle native conversations can remember the entire tool roster, including
// destinations that have since been removed or reassigned.
export function stillGranted(room: Room, grant: Grant) {
  if (grant.lead !== leadEpoch(room)) return false
  if (grant.readEpoch !== undefined && grant.readEpoch !== (room.authority?.seq ?? 0)) return false
  if (!grant.scope && !grant.team) return true
  const current = grantFor(room)
  for (const kind of ['scope', 'team'] as const)
    for (const [id, version] of Object.entries(grant[kind] ?? {}))
      if (current[kind]?.[id] !== version) return false
  return true
}

// Rebuild only the changed room's allowlist. Removed keys disappear, but
// the sequence survives so re-adding a destination cannot restore a grant.
export function withAuthority(old: Room, next: Room, projectLead = next.leadId): Room {
  let seq = old.authority?.seq ?? 0
  const lead =
    old.leadId === next.leadId && projectLeadId(old) === projectLead ? leadEpoch(old) : ++seq
  if (next.kind === 'coordinator') {
    const previous = new Set(old.coordinated)
    if (old.coordinated?.some((id) => !next.coordinated?.includes(id))) seq++
    const scope = Object.fromEntries(
      (next.coordinated ?? []).map((id) => [
        id,
        previous.has(id) ? epoch(old, 'scope', id) : ++seq,
      ]),
    )
    return { ...next, authority: { seq, lead, scope } }
  }
  const previous = new Map(old.team?.map((row) => [row.memberId, row]))
  const team = Object.fromEntries(
    (next.team ?? []).map((row) => [
      row.memberId,
      sameAssignment(row, previous.get(row.memberId)) ? epoch(old, 'team', row.memberId) : ++seq,
    ]),
  )
  const override = projectLead !== next.leadId ? { projectLeadId: projectLead } : {}
  return { ...next, authority: { seq, lead, team, ...override } }
}

function queuedLead(entry: Entry, room: Room) {
  return (
    entry.roomId === room.id &&
    entry.memberId === room.leadId &&
    entry.status === 'queued' &&
    !entry.direct &&
    !entry.reportIds &&
    !entry.reportTo &&
    !entry.cooperation
  )
}

export function narrowQueuedGrant(entry: Entry, room: Room, remove: string[]): Entry {
  const grant = entry.grant
  if (!grant || !queuedLead(entry, room)) return entry
  const kind = room.kind === 'coordinator' ? 'scope' : 'team'
  const allowed = grant[kind]
  if (!allowed || !remove.some((id) => Object.hasOwn(allowed, id))) return entry
  const remaining = { ...allowed }
  for (const id of remove) delete remaining[id]
  return { ...entry, grant: { ...grant, [kind]: remaining } }
}

export function stopQueuedLead(entry: Entry, previous: Room, leadId: string, at: number) {
  return previous.leadId !== leadId && queuedLead(entry, previous) && !entry.relay
    ? stop(entry, at)
    : entry
}
