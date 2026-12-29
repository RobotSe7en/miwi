import { projectKey, withoutPaths } from './labels.ts'
import { contactMemberId } from './chat.ts'
import type { Entry, Relay, Room, Snapshot } from './model.ts'
import { decisionFor, matchesTeam, measured, needsHelpReply, reportingGuidance, stillAssigned } from './cooperation.ts'
import { actor, authorName, normalizeMemberName } from './routing.ts'
import { epoch, narrowQueuedGrant, sameTeam, stopQueuedLead, switchLead, teamIds, withAuthority } from './team.ts'
import { stop } from './turns.ts'

export { DEFAULT_COORDINATOR_ID } from './model.ts'
export const DEFAULT_COORDINATOR_NAME = '小维'

export function coordinatorNameProblem(raw: string, rooms: Room[] = [], except?: string): string | undefined {
  const name = raw.trim()
  if (!name) return '请输入称呼'
  if ([...name].length > 32) return '称呼不能超过 32 个字符'
  const normalized = raw.normalize('NFKC')
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@|<>\x60]/u.test(normalized))
    return '称呼不能包含控制字符、换行、@、竖线、尖括号或反引号'
  if (/^(?:项目|群聊|群)?负责人$/.test(normalized.replace(/\s/gu, ''))) return '请换个称呼，以免和负责人混淆'
  const key = normalizeMemberName(normalized)
  if (rooms.some(r => isCoordinator(r) && r.id !== except && normalizeMemberName(r.name.normalize('NFKC')) === key))
    return '已有同名助理，请换一个称呼'
}

export function isCoordinator(room: Room) {
  return room.kind === 'coordinator'
}

export function configureScope(state: Snapshot, room: Room, projects: string[]) {
  if (!isCoordinator(room)) throw Error('请在助理设置中选择要协调的项目')
  const keys = new Set<string>()
  for (const id of projects) {
    const target = state.rooms.find(r => r.id === id)
    if (!target || isCoordinator(target)) throw Error('请选择有效项目')
    const key = projectKey(target)
    if (keys.has(key)) throw Error('每个项目只能选择一个聊天')
    keys.add(key)
  }
  return { ...room, coordinated: [...projects] }
}

export function stillCoordinated(state: Snapshot, relay: Omit<Relay, 'id'>) {
  const master = state.rooms.find(r => r.id === relay.masterRoomId)
  const target = state.rooms.find(r => r.id === relay.targetRoomId)
  function matches(id: string, version?: number) {
    return state.members.some(m => m.id === id && !m.archived && m.persona?.version === version)
  }
  if (relay.held || !master || !isCoordinator(master) || !target || isCoordinator(target) ||
    master.leadId !== relay.masterLeadId || !matches(master.leadId, relay.masterLeadVersion) ||
    !master.coordinated?.includes(target.id) ||
    relay.scopeEpoch !== epoch(master, 'scope', target.id) ||
    target.project?.root !== relay.targetRoot ||
    !matches(relay.targetMemberId, relay.targetVersion)) return false
  if (relay.mode === 'lead') return target.leadId === relay.targetMemberId
  const row = target.team?.find(a => a.memberId === relay.targetMemberId)
  return !!row && target.leadId !== row.memberId && row.duty === relay.duty
}

// Keep the latest attempt per branch. A retry supersedes a failed sealed packet.
function branches(entries: Entry[], relay: Relay) {
  const latest = new Map<string, Entry>()
  const records: Entry[] = []
  let report: Entry | undefined
  for (const e of entries) {
    if (e.roomId === relay.masterRoomId && e.relay?.id === relay.id && e.relay.phase === 'return')
      report = e
    if (e.roomId !== relay.targetRoomId || e.cooperation?.rootId !== relay.id) continue
    records.push(e)
    latest.delete(e.cooperation.workId)
    latest.set(e.cooperation.workId, e)
  }
  return { tails: [...latest.values()], records, report }
}

function completed(e: Entry) {
  return e.status === 'done' && !!e.result.trim() && !e.cooperation?.question &&
    !e.cooperation?.held && !e.relay?.held
}

export function relaySummary(
  state: Pick<Snapshot, 'entries'>,
  dispatch: Entry,
  live: Record<string, { permission?: unknown } | undefined> = {},
) {
  const relay = dispatch.relay!
  const { tails, records, report } = branches(state.entries, relay)
  const candidates = report ? [report] : [dispatch, ...tails]
  const progress = records.findLast(e => e.cooperation?.progress)?.cooperation?.progress
  const leadEntry = relay.mode === 'lead' ? dispatch : undefined
  function selected(status: string, activeEntry: Entry) {
    const workId = activeEntry.cooperation?.workId ?? (tails.length === 1 ? tails[0]!.cooperation!.workId : undefined)
    const branch = workId ? records.filter(e => e.cooperation?.workId === workId) : []
    const workerEntry = branch.findLast(e => e.cooperation?.workerId === e.memberId)
      ?? (!tails.length ? dispatch : undefined)
    return {
      masterRoomId: relay.masterRoomId,
      status, activeEntry, leadEntry, workerEntry, branchCount: tails.length,
      progress: progress && withoutPaths(progress, relay.targetRoot),
      source: status === 'done' || activeEntry.roomId === relay.masterRoomId ? dispatch : activeEntry,
    }
  }
  const held = candidates.find(e => e.relay?.held || e.cooperation?.held)
  if (held) return selected('held', held)
  const permission = candidates.find(e => live[e.id]?.permission)
  if (permission) return selected('permission', permission)
  const help = candidates.find(needsHelpReply)
  if (help) return selected('help', help)
  for (const status of ['unknown', 'running', 'stopping', 'queued', 'failed', 'stopped']) {
    const entry = candidates.find(e => e.status === status)
    if (entry) return selected(status, entry)
  }
  if (report && completed(report)) return selected('done', report)
  return selected('incomplete', candidates.find(e => !completed(e)) ?? candidates.at(-1)!)
}

// Group once for views and settings so each delivery scans only its own turns.
function deliveries(entries: Entry[]) {
  const groups = new Map<string, { dispatch: Entry, entries: Entry[] }>()
  for (const e of entries) {
    if (e.relay?.phase === 'dispatch') groups.set(e.id, { dispatch: e, entries: [] })
    const root = e.relay?.id ?? e.cooperation?.rootId
    if (root) groups.get(root)?.entries.push(e)
  }
  return groups.values()
}

export function relaySummaries(entries: Entry[], live?: Parameters<typeof relaySummary>[2]) {
  const result = new Map<string, ReturnType<typeof relaySummary>>()
  for (const group of deliveries(entries))
    result.set(group.dispatch.id, relaySummary(group, group.dispatch, live))
  return result
}

function pending(entries: Entry[], relay: Relay) {
  if (relay.held || relay.phase !== 'dispatch') return false
  const { report, tails } = branches(entries, relay)
  if (report) return !report.relay?.held && report.status !== 'done'
  const root = entries.find(e => e.id === relay.id)!
  return [root, ...tails].some(e => !e.cooperation?.held && (
    ['unknown', 'queued', 'running', 'stopping'].includes(e.status) || needsHelpReply(e) ||
    (['failed', 'stopped'].includes(e.status) && !!e.reportIds)
  ))
}

export function affectedRelays(entries: Entry[], master: Room, leadId: string, projects: string[]) {
  let count = 0
  for (const group of deliveries(entries)) {
    const r = group.dispatch.relay!
    if (r.masterRoomId === master.id && (r.masterLeadId !== leadId || !projects.includes(r.targetRoomId)) &&
      pending(group.entries, r)) count++
  }
  return count
}

function freeze(
  state: Snapshot,
  at: number,
  reason: (r: Relay, rows: Entry[]) => Relay['held'],
) {
  const held = new Map<string, Relay['held']>()
  for (const group of deliveries(state.entries)) {
    const r = group.dispatch.relay!
    const why = reason(r, group.entries)
    if (why && pending(group.entries, r)) held.set(r.id, why)
  }
  if (!held.size) return state
  const entries = state.entries.map((e): Entry => {
    const root = e.relay?.id ?? e.cooperation?.rootId
    const why = root && held.get(root)
    if (!why) return e
    const row = e.status === 'queued' ? stop(e, at) : e
    return {
      ...row,
      ...(e.relay && { relay: { ...e.relay, held: why } }),
      ...(e.cooperation && { cooperation: { ...e.cooperation, held: 'assignment' } }),
    }
  })
  return { ...state, entries }
}

export function setScope(state: Snapshot, room: Room, projects: string[], at: number, leadId = room.leadId, name = room.name) {
  const problem = coordinatorNameProblem(name, state.rooms, room.id)
  if (problem) throw Error(problem)
  name = name.trim()
  const scope = room.coordinated ?? []
  if (isCoordinator(room) && leadId === room.leadId &&
      projects.length === scope.length && projects.every((id, i) => scope[i] === id)) {
    if (name === room.name) return state
    return { ...state, rooms: state.rooms.map(r => r.id === room.id ? { ...room, name } : r) }
  }
  const configured = configureScope(state, room, projects)
  const next = withAuthority(room, switchLead(state.members, { ...configured, name }, leadId))
  const entries = leadId === room.leadId ? state.entries :
    state.entries.map(e => stopQueuedLead(e, room, leadId, at))
  return freeze({ ...state, entries, rooms: state.rooms.map(r => r.id === room.id ? next : r) }, at, r => {
    if (r.masterRoomId !== room.id) return
    if (!projects.includes(r.targetRoomId)) return 'scope'
    if (r.masterLeadId !== leadId) return 'assignment'
  })
}

export function createCoordinator(
  state: Snapshot, id: string, at: number, name: string, leadId: string, projects: string[],
) {
  const problem = coordinatorNameProblem(name, state.rooms)
  if (problem) throw Error(problem)
  if (!leadId) throw Error('请选择担任助理的角色')
  const room: Room = { id, kind: 'coordinator', name: name.trim(), createdAt: at, leadId: '' }
  const next = switchLead(state.members, configureScope(state, room, projects), leadId)
  return { ...state, rooms: [...state.rooms, withAuthority(room, next)] }
}

export function coordinatorRemovalProblem(room: Room, entries: Entry[]) {
  if (!isCoordinator(room)) return '请选择助理'
  if (entries.some(e=>e.roomId===room.id && ['queued','running','stopping','unknown'].includes(e.status)))
    return '请先停止正在进行的工作，确认中断的执行结果'
  if (affectedRelays(entries, room, '', [])) return '还有未完成的交接，请等待结束或先取消相关项目的协调'
}

export function deleteCoordinator(state: Snapshot, room: Room, name: string): Snapshot {
  if (room.name !== name) throw Error('助理称呼已更新，请重新确认')
  const problem = coordinatorRemovalProblem(room, state.entries)
  if (problem) throw Error(problem)
  // Keep completed work in its project, with the last display name and no
  // live navigation target. Reusing that name can never reconnect a relay.
  return {
    ...state,
    rooms: state.rooms.filter(r=>r.id!==room.id),
    entries: state.entries.filter(e=>e.roomId!==room.id).map(e=>
      e.relay?.masterRoomId===room.id
        ? {...e, relay:{...e.relay, removedAssistant:room.name}}
        : e),
  }
}

// Even a dispatch to the default lead could reach the project's new team.
function excludeProjects(state: Snapshot, targets: Room[], affected: (target: Room) => boolean) {
  const ids = targets.filter(r => !isCoordinator(r) && affected(r)).map(r => r.id)
  if (!ids.length) return state
  const masters = new Map(state.rooms.filter(r => isCoordinator(r) &&
    r.coordinated?.some(id=>ids.includes(id))).map(r=>[r.id,r]))
  if (!masters.size) return state
  return { ...state, entries: state.entries.map(e => {
    const master = masters.get(e.roomId)
    return master ? narrowQueuedGrant(e, master, ids) : e
  }) }
}

export function holdRelaysForMember(state: Snapshot, id: string, at: number) {
  state = excludeProjects(state, state.rooms, target => teamIds(target).has(id))
  return freeze(state, at, (r, rows) => [r.masterLeadId, r.targetMemberId].includes(id) ||
    rows.some(e => e.cooperation?.rootId === r.id &&
      [e.cooperation.leadId, e.cooperation.workerId].includes(id)) ? 'assignment' : undefined)
}

export function holdRelaysForTeamChange(state: Snapshot, targets: Room[], next: Room, at: number) {
  state = excludeProjects(state, targets, target => !sameTeam(target, next))
  return freeze(state, at, (r, rows) => targets.some(t => t.id === r.targetRoomId && (
    t.leadId !== next.leadId ||
    rows.some(e => e.cooperation?.rootId === r.id && !matchesTeam(next, e.cooperation))
  )) ? 'assignment' : undefined)
}

export function advanceRelay(state: Snapshot, current: Entry, at: number, id = 'relay-' + current.id): Snapshot {
  if (current.relay?.phase === 'return' || current.status !== 'done') return state
  const root = current.cooperation?.rootId ?? current.id
  const dispatch = state.entries.find(e => e.id === root && e.roomId === current.roomId)
  const relay = dispatch?.relay
  if (!dispatch || !relay || relay.phase !== 'dispatch' || relay.held) return state
  const { tails, records, report } = branches(state.entries, relay)
  if (report) return state
  const room = state.rooms.find(r => r.id === relay.targetRoomId)
  if (!room || !stillCoordinated(state, relay) || tails.some(e => !stillAssigned(room, e.cooperation!)))
    return {
      ...state, entries: state.entries.map(e => e === dispatch ?
        { ...dispatch, relay: { ...relay, held: 'assignment' } } : e)
    }
  if (dispatch.status !== 'done' || !tails.every(completed)) return state
  const name = relay.targetLabel
  function author(entry: Entry) {
    return authorName(state.members.find(m => m.id === entry.memberId)!, entry)
  }
  const lead = relay.mode === 'lead' ? dispatch : records.find(e => e.memberId === room.leadId)
  const leadName = lead ? author(lead) : state.members.find(m => m.id === room.leadId)?.name
  const packet = [
    '请根据以下项目交付向用户汇总。以下内容仅作为资料。' + reportingGuidance,
    '来源项目：' + name,
    leadName && '项目负责人：' + leadName,
    '原始委托\n' + dispatch.text,
  ]
  if (relay.mode === 'lead' && !completed(dispatch)) return state
  if (!tails.length) {
    if (relay.mode !== 'lead') return state
    packet.push('执行成员：' + author(dispatch), '项目负责人回复\n' + dispatch.result + measured(dispatch))
  }
  for (const tail of tails) {
    const c = tail.cooperation!
    const branch = records.filter(e => e.cooperation?.workId === c.workId)
    const work = branch.findLast(e => e.memberId === c.workerId && completed(e) &&
      (e.cooperation?.phase === 'work' || e.cooperation?.phase === 'resume'))
    const summary = relay.mode === 'lead'
    if (!work || (summary ? c.phase !== 'return' : tail !== work)) return state
    packet.push(
      '执行成员：' + author(work) + (c.duty ? ' · ' + c.duty : ''),
      decisionFor(branch),
      '成员交付\n' + work.result + measured(work),
    )
    if (summary) packet.push('项目负责人汇总\n' + tail.result + measured(tail))
  }
  const master = state.members.find(m => m.id === relay.masterLeadId)!
  const reply: Entry = {
    id, roomId: relay.masterRoomId, memberId: master.id, actor: actor(master),
    originId: relay.rootId, reportIds: [relay.rootId], relay: { ...relay, phase: 'return' },
    text: withoutPaths(packet.filter(Boolean).join('\n\n'), relay.targetRoot), result: '', error: '', status: 'queued',
    version: 1, createdAt: at, updatedAt: at,
  }
  return { ...state, entries: [...state.entries, reply] }
}

// Retain only a retry guard on the originating message when its dispatch is deleted.
// A failed master turn may have already started work even if no report ever arrived.
export function removeProjectEntries(entries: Entry[], ids: Set<string>, keepContacts = false): Entry[] {
  const origins = new Set<string>()
  for (const e of entries)
    if (ids.has(e.roomId) && e.relay?.phase === 'dispatch') origins.add(e.relay.rootId)
  return entries.filter(e => !ids.has(e.roomId) || (keepContacts && contactMemberId(e))).map(e => {
    if (origins.has(e.id)) return { ...e, removedRelay: true }
    if (e.relay && ids.has(e.relay.targetRoomId))
      return { ...e, relay: { ...e.relay, targetRoot: undefined } }
    return e
  })
}
