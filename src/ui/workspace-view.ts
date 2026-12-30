import { contactMemberId, discussionRecord, hasConfiguredChat, latestMessageTime, replyTime, firstSentence, projectLeadId, threadTopic as topic } from '../app/public.ts'
import { draftKey, type draftIndicators } from './drafts.ts'
export { heading, threadTopic as topic } from '../app/public.ts'
import type { Entry, Member, Room, Relay, ProjectInfo } from '../app/public'
import { approvalLabel, approvalProvider, staticApprovals } from '../app/public'
import { compactHistoryLabels, compactDistinct, canDelegate, isCoordinator, projectKey, projectLabels, sameTeam, needsHelpReply, teamProblem, teamIds, labelsFor } from '../app/public.ts'

// The caller has already scoped the list to one room. A named dispatch from
// the coordinator also carries the project's leadId, but belongs to its own chain.
export function visibleEntries(entries: Entry[], room: Room, focus?: string) {
  if (isCoordinator(room)) return entries
  if (room.chat || !focus) return entries.filter(e => contactMemberId(e) === focus)
  const conversation = (e: Entry) =>
    contactMemberId(e) === focus ||
    (e.memberId === focus && !e.post?.group && !e.cooperation && !e.reportIds && !e.relay)
  if (focus !== room.leadId) return entries.filter(conversation)

  const named = new Set(entries.flatMap(e => e.relay?.mode === 'member' ? [e.relay.id] : []))
  return entries.filter(e => {
    if (e.relay) return e.relay.mode === 'lead' && e.memberId === focus
    if (e.cooperation) return e.cooperation.leadId === focus && !named.has(e.cooperation.rootId)
    return conversation(e)
  })
}

export function lastExchange(entries: Entry[], room: Room, id: string) {
  return entries.findLastIndex(e =>
    e.roomId === room.id && e.memberId === id && !e.post?.group && !e.cooperation && !e.relay && !e.reportIds &&
    (id === room.leadId ? !e.direct : !!e.direct))
}

function memberMatches(member: Member, term: string, room?: Room) {
  return ['@' + member.name, member.description, member.driver, member.model,
    member.persona?.originalName, ...(room ? labelsFor(room, member.id) : [])]
    .some(value => value?.toLowerCase().includes(term))
}

export function searchSidebar(rooms: Room[], members: Member[], query: string, current?: Room) {
  const term = query.trim().toLowerCase()
  if (!term) return { projects: rooms, people: members }
  const matches = (value?: string) => value?.toLowerCase().includes(term)
  return {
    projects: rooms.filter((room) => matches(room.name)),
    people: members.filter(m => memberMatches(m, term, current)),
  }
}

export function defaultLead(members: Member[], current?: string) {
  if (current === '' || members.some((m) => m.id === current)) return current ?? ''
  return members[0]?.id ?? ''
}

export function projectFor(rooms: Room[], project: ProjectInfo, entries: Entry[] = []) {
  return threadGroups(rooms, entries).find((group) => group.root === project.root)?.threads[0]?.room
}

const runPriority = { queued: 1, stopping: 2, running: 3 }
export type RunningStatus = keyof typeof runPriority

export function ongoingStatus(first?: RunningStatus, next?: RunningStatus) {
  return !first || (next && runPriority[next] > runPriority[first]) ? next : first
}

export type ChatActivity = {
  active?: RunningStatus
  needsReply?: string
  needsCheck?: boolean
  timestamp: number
  hasEntries?: boolean
}

export type Thread = ChatActivity & {
  room: Room
  title: string
  defaultTitle: string
  projectPlaceholder?: boolean
  main?: ChatActivity
  contactsById?: Map<string, ChatActivity>
  privateHistory?: { member: Member; title: string; timestamp: number }[]
}

function unstartedChat(t: Thread) {
  return hasConfiguredChat(t.room) && !t.room.chat.participants && !t.room.title && !t.main
}

function recordActivity(summary: ChatActivity, entry: Entry, time: number) {
  summary.hasEntries = true
  summary.timestamp = Math.max(summary.timestamp,time)
  if (entry.status === 'unknown') summary.needsCheck = true
  if (needsHelpReply(entry)) summary.needsReply ??= entry.id
  const {status} = entry
  if (status === 'running' || status === 'stopping' || status === 'queued')
    summary.active = ongoingStatus(summary.active,status)
}

export function threadGroups(rooms: Room[], entries: Entry[], members: Member[] = []) {
  const dispatched = new Map<string, string>()
  const threads = new Map<string, Thread>()
  for (const room of rooms)
    threads.set(room.id, {
      room,
      title: room.title || '',
      defaultTitle: '',
      timestamp: room.createdAt,
    })
  for (const entry of entries) {
    const thread = threads.get(entry.roomId)
    if (!thread) continue
    const time = latestMessageTime(entry)
    recordActivity(thread,entry,time)
    const contact = contactMemberId(entry)
    if (contact) {
      const singles = thread.contactsById ??= new Map<string,ChatActivity>()
      const activity = singles.get(contact) ?? {timestamp:0}
      recordActivity(activity,entry,time)
      singles.set(contact,activity)
    } else recordActivity(thread.main ??= {timestamp:thread.room.createdAt},entry,time)
    if (entry.relay?.phase === 'dispatch' && !dispatched.has(entry.roomId))
      dispatched.set(entry.roomId, firstSentence(entry.text))
    if (
      !thread.defaultTitle && !entry.post?.sender && !entry.post?.contact &&
      (!entry.direct || thread.room.chat) &&
      !entry.relay && !entry.cooperation &&
      !entry.reportIds &&
      !entry.question &&
      !entry.reportTo
    )
      thread.defaultTitle = topic(entry)
  }
  const groups = new Map<string, { root?: string; threads: Thread[] }>()
  for (const thread of [...threads.values()].sort((a, b) => b.timestamp - a.timestamp)) {
    const root = thread.room.project?.root
    if (isCoordinator(thread.room)) thread.title = thread.room.name
    thread.defaultTitle ||= dispatched.get(thread.room.id) ?? ''
    thread.title ||=
      thread.defaultTitle ||
      (thread.room.chat ? thread.room.chat.participants ? '群聊' : '新聊天'
        : root && (thread.room.name === root.split('/').at(-1) || thread.room.project?.displayName) ? '新聊天' : thread.room.name)
    const group = groups.get(projectKey(thread.room)) || { root, threads: [] as Thread[] }
    group.threads.push(thread)
    groups.set(projectKey(thread.room), group)
  }
  for (const group of groups.values()) {
    if (group.threads.length < 2) continue
    const hasChat = group.threads.some(t => hasConfiguredChat(t.room))
    for (const t of group.threads) {
      const singles = t.contactsById
      if (!unstartedChat(t)) {
        if (hasConfiguredChat(t.room) || t.defaultTitle || t.room.title) continue
        if (group.root && t.title !== '新聊天') continue
        t.projectPlaceholder = true
        t.title = hasChat || singles?.size ? '项目聊天' : '新聊天'
      }
      // A private exchange remains reachable even when the room has no main conversation.
      if (singles) t.privateHistory = members.filter(m=>singles.has(m.id)).map(member=>({
        member,title:t.room.contactTitles?.[member.id] ?? '与 '+member.name+' 的单聊',timestamp:singles.get(member.id)!.timestamp,
      })).sort((a,b)=>b.timestamp-a.timestamp)
    }
  }
  return [...groups.values()]
}

// This is an editable suggestion. The current room is never changed by discovery.
export function recentTeam(room: Room, groups: ReturnType<typeof threadGroups>, members: Member[]) {
  if (!room.project || room.team) return
  let recent: Thread | undefined
  for (const group of groups) {
    if (!group.root) continue
    for (const thread of group.threads) {
      const { id, team, leadId } = thread.room
      if (recent && recent.timestamp >= thread.timestamp) break
      if (id === room.id || !team?.length || teamProblem(members, team, leadId)) continue
      recent = thread
      break
    }
  }
  if (recent?.room.team) return { leadId: recent.room.leadId, team: recent.room.team }
}

export function memberBrand(member: Pick<Member, 'id' | 'driver' | 'description'>) {
  if (member.driver !== 'acp') return member.driver
  for (const [key, label] of Object.entries({
    agy: 'Antigravity',
    opencode: 'OpenCode',
    grok: 'Grok Build',
    dsh: 'DeepSeek Harness',
  }))
    if (member.id === 'installed-' + key || member.description === label) return key
  return 'terminal'
}

export { repositoryLabels } from '../app/public.ts'

export function projectMembers(members: Member[], room?: Room) {
  if (!room?.team) return members
  const byId = new Map(members.map((m) => [m.id, m]))
  const ordered: Member[] = []
  for (const id of teamIds(room)) {
    const member = byId.get(id)
    if (member) ordered.push(member)
    byId.delete(id)
  }
  return [...ordered, ...byId.values()]
}

// A quote also carries an origin ID. Only an explicit handoff or a report
// creates a forward link from one turn's execution details to the next.
export function executionLinks(entries: Entry[]) {
  const turns = new Map(entries.map((entry) => [entry.id, entry]))
  const links = new Map<string, Entry[]>()
  for (const entry of entries) {
    const c=entry.cooperation
    if (!entry.originId || !c) continue
    const source = turns.get(entry.originId)
    if (!source || source.roomId !== entry.roomId) continue
    const related = entry.reportIds
      ? entry.reportIds.includes(source.id) && c.workId===source.cooperation?.workId && c.rootId===source.cooperation.rootId
      : c.phase==='work' && c.rootId===source.id && entry.reportTo===source.memberId
    if (!related) continue
    const next = links.get(source.id) ?? []
    next.push(entry)
    links.set(source.id, next)
  }
  return links
}

// One navigation control per request, anchored to its most recent turn. A
// parallel delivery stays below its own delegate even when siblings finish first.
export function handoffHistory(entries: Entry[]) {
  type Group = { origin?: Entry; branches: Entry[][]; latest: string }
  const seen = new Map<string, Entry>()
  const groups = new Map<string, Group>()
  const tails = new Map<string, { group: Group; branch: Entry[] }>()
  for (const entry of entries) {
    const { id, originId, reportIds, reportTo, roomId, cooperation: c } = entry
    const source = originId ? seen.get(originId) : undefined
    seen.set(id, entry)
    if (!c || !source || roomId !== source.roomId) continue
    if (reportIds) {
      if (!reportIds.includes(source.id)) continue
      const path = tails.get(source.id)
      if (!path) continue
      const prior = source.cooperation
      if (!prior || c.workId !== prior.workId || c.rootId !== prior.rootId) continue
      path.branch.push(entry)
      path.group.latest = id
      if (entry.status !== 'failed' && entry.status !== 'stopped') tails.delete(source.id)
      tails.set(id, path)
    } else if (reportTo) {
      if (
        c.phase !== 'work' ||
        c.workId !== id ||
        c.rootId !== source.id ||
        c.workerId !== entry.memberId ||
        c.leadId !== source.memberId
      )
        continue
      if (source.memberId !== reportTo) continue
      const key = source.id
      const group: Group = groups.get(key) ?? { origin: source, branches: [], latest: id }
      const branch = [entry]
      group.branches.push(branch)
      group.latest = id
      groups.set(key, group)
      tails.set(id, { group, branch })
    }
  }
  const history = new Map<string, Entry[]>()
  for (const { origin, branches, latest } of groups.values()) {
    const turns = branches.flat()
    if (origin) turns.unshift(origin)
    if (turns.length > 1) history.set(latest, turns)
  }
  return history
}

export function handoffAction(entry: Entry) {
  const phase = entry.cooperation?.phase
  if (phase === 'help') return '求助'
  if (phase === 'resume') return '继续执行'
  if (entry.role === 'review') return '复核'
  if (entry.reportIds) return '回传'
  return entry.cooperation?.duty || '执行'
}

export function handoffStage(entry: Entry) {
  if (entry.cooperation?.phase === 'help') return '处理求助'
  if (entry.reportIds || entry.reportTo) return handoffAction(entry)
  return '委托'
}

// The transcript is a timeline of public speech. A delivery may contain two
// messages, written at different times. Neither the panel order nor the
// coordinator's private context determines their position.
type ChatLine = { entry: Entry; part: 'post' | 'reply' | 'both'; at: number }

export function discussionView(entries: Entry[]) {
  const { asked } = discussionRecord(entries)
  const links = new Map<string, { target: string }>()
  const starts = new Map<string, number>()
  const decisions = new Map<string, string>()
  const responders = new Map<string, Map<string, Entry>>()
  const progress = new Map<string, Entry>()
  const current = entries.find(e => e.post?.panel &&
    (e.role === 'opinion' || e.role === 'individual' || e.role === 'respond') &&
    (e.status === 'running' || e.status === 'queued' || e.status === 'stopping'))
  const events: ChatLine[] = []
  let group = false
  for (const entry of entries) {
    const post = entry.post
    const root = post?.panel?.rootId
    // Group by the actual delivery, not by who has begun streaming text.
    // A retry replaces the same person's status without changing row order.
    if (current && post?.id === current.post!.id && entry.role === current.role)
      progress.set(entry.memberId, entry)
    if (post?.sender && entry.role === 'respond') {
      const recipients = responders.get(post.id) ?? new Map<string, Entry>()
      recipients.set(entry.memberId, entry)
      responders.set(post.id, recipients)
    }
    const separate = post?.group && entry.role !== 'arrange'
    const utterance = separate && post.id === entry.id && entry.text && (!post.sender || post.panel)
    if (utterance) events.push({entry,part:'post',at:entry.createdAt})
    events.push({entry,part:utterance?'reply':'both',at:separate?replyTime(entry):entry.createdAt})
    if (post?.group) group = true
    if (!root || entry.status !== 'done') continue
    if (entry.role === 'arrange') decisions.set(root, entry.id)
    if ((entry.role === 'moderate' || entry.role === 'conclude') && !asked.has(entry.id)) {
      const decision = decisions.get(root)
      if (!decision) continue
      links.set(decision, { target: entry.id })
      links.set(entry.id, { target: root })
    }
  }
  if (!group) return {lines:events,links,starts,asked,progress,responders}
  // Stable ties preserve the committed order of simultaneous events.
  events.sort((a,b)=>a.at-b.at)
  const lines:ChatLine[]=[]
  for (const line of events) {
    const last = lines.at(-1)
    if (line.part === 'reply' && last?.entry === line.entry) {
      last.part = 'both'
      last.at = line.at
      continue
    }
    if (line.entry.id === line.entry.post?.panel?.rootId) starts.set(line.entry.id,lines.length)
    lines.push(line)
  }
  return {lines,links,starts,asked,progress,responders}
}

export function modelDetails(entry: Entry, model: string) {
  const { continuation, usage } = entry.inference ?? {}
  if (!continuation && !usage) return model
  const total = usage?.scope === 'last' ? usage.input : usage?.totalInput
  const share = usage && total ? ' · 缓存读取占比 ' + (100 * usage.cached / total).toFixed(1) + '%' : ''
  return [
    model,
    continuation === 'live' && '原进程继续对话',
    continuation === 'restored' && '已恢复原会话',
    usage
      ? (usage.scope === 'last' ? '最近一次请求' : '本轮') + '（token） · ' +
        (usage.totalInput === undefined ? '输入 ' + usage.input : '总输入 ' + usage.totalInput) +
        ' · 缓存读取 ' + usage.cached + share
      : '未报告缓存用量',
  ].filter(Boolean).join('\n')
}

export function turnHeading(entry: Entry, sender?: string) {
  if (entry.role === 'arrange') return '群负责人'
  if (entry.role === 'moderate' || entry.role === 'conclude') return '群负责人'
  if (entry.role === 'respond') return '回应'
  if (entry.role === 'alternative') return '新方案'
  const report = !!entry.reportIds?.length
  const phase = entry.cooperation?.phase
  if (phase === 'help' || phase === 'resume') return handoffStage(entry)
  if (entry.role === 'review' && report) return '复核'
  if (entry.reportTo)
    return entry.cooperation?.duty || '受托' + handoffAction(entry)
  if (entry.question) return '待澄清'
  if (report) return sender ? '来自 ' + sender : '汇报'
  return ''
}

const labels: Record<string, string> = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
}
export function effortLabel(value: string) {
  return Object.hasOwn(labels, value) ? labels[value] : value
}

export function roleModel(member: Member, showDefaults = false) {
  const { effort, approval } = member.persona ?? {}
  const parts = [member.model || '默认模型']
  if (effort) parts.push('思考强度 ' + effortLabel(effort))
  const provider = approvalProvider(member)
  if (approval || (showDefaults && staticApprovals(provider)))
    parts.push(approvalLabel(provider, approval))
  return parts.join(' · ')
}

function missingAgent(member:Member, catalog:{ executable?: string }[]) {
  return member.id.startsWith('installed-') &&
    !catalog.some(p => p.executable && p.executable === member.executable)
}

export function roleSummary(member:Member, catalog:{ executable?: string }[]) {
  return missingAgent(member, catalog) ? '扫描未找到此程序' : roleModel(member, true)
}

export function memberSubtitle(
  member: Member,
  catalog: { executable?: string }[],
  mobile: boolean,
) {
  if (!mobile && missingAgent(member, catalog)) return '扫描未找到此程序'
  return member.name === member.description ? member.model || '' : member.description
}

// Only a public exchange with the current version of the lead can seed a preview.
export function handoverSources(room: Room, lead: Member | undefined, entries: Entry[]) {
  if (!lead || lead.id !== room.leadId) return []
  return entries
    .filter(
      (e) =>
        e.roomId === room.id &&
        e.memberId === lead.id &&
        e.actor?.version === lead.persona?.version &&
        e.status === 'done' &&
        !e.direct &&
        !e.question &&
        !e.originId &&
        !e.reportIds &&
        !e.reportTo &&
        !e.relay &&
        !e.cooperation &&
        e.text.trim() &&
        e.result.trim(),
    )
    .reverse()
}

export function handoverText(entry?: Entry) {
  if (!entry) return ''
  function excerpt(text: string, max: number) {
    if (text.length <= max) return text
    return text.slice(0, max).replace(/[\ud800-\udbff]$/, '') + '…'
  }
  return '原始需求\n' + excerpt(entry.text, 800) + '\n\n上次回复\n' + excerpt(entry.result, 2400)
}

function genericTitle(thread: Thread, label: string) {
  return (!thread.room.project && thread.title === thread.room.name) || thread.title === '新聊天' || thread.title === label ||
    thread.title === thread.room.project?.root.split('/').at(-1)
}

export function showThreads(threads: Thread[], label: string) {
  const first = threads[0]!
  return threads.length > 1 || hasConfiguredChat(first.room) || !!first.defaultTitle || !genericTitle(first, label)
}

export function longRequest(text: string) {
  return text.length > 280 || text.split(/\r\n?|\n/, 6).length > 5
}

export function requestHeading(name: string, master: string, target: string, { mode, duty }: Pick<Relay, 'mode' | 'duty'>) {
  const recipient = mode === 'lead' ? '项目负责人 ' + target : '点名 ' + target + (duty ? '（' + duty + '）' : '')
  return name + '（' + master + '）→ ' + recipient
}

type RankedChat = {pin?: number; time: number}
function byPinThenMessage(a:RankedChat, b:RankedChat) {
  return a.pin === b.pin ? b.time - a.time : (a.pin ?? Infinity) - (b.pin ?? Infinity)
}

// Folding only changes the cut point. Never swap in the selected chat or a draft.
export function historyPage<T extends Thread & {contact?: Member}>(
  threads: T[], full: boolean, pins: ReadonlyMap<string, number>,
) {
  const ranked = threads.map(row => ({
    row,
    pin: pins.get(draftKey(row.room.id,row.contact?.id ?? '')),
    time: row.contact ? row.timestamp : row.main?.timestamp ?? row.room.createdAt,
  }))
  ranked.sort(byPinThenMessage)
  const ordered = ranked.map(t => t.row)
  const limit = Math.max(4,ranked.filter(t => t.pin !== undefined).length)
  const hidden = ordered.slice(limit)
  return { visible: full ? ordered : ordered.slice(0,limit), hidden }
}

function titleQualifiers(threads: Thread[], people: Map<string, Member>) {
  const result = new Map<string, { qualifier: string; sourceDuty?: string }>()
  const groups = new Map<string, Thread[]>()
  for (const t of threads) {
    const group = groups.get(t.title) ?? []
    group.push(t)
    groups.set(t.title, group)
  }
  for (const same of groups.values()) {
    if (same.length < 2) continue
    const ordered = same.map(t => t.room).sort((a,b) => a.createdAt - b.createdAt ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const duties = ordered.flatMap(r => r.team?.flatMap(row => row.duty ? [row.duty] : []) ?? [])
    const short = compactHistoryLabels(duties, true)
    const names = new Set([...duties, ...ordered.flatMap(room =>
      [...teamIds(room)].map(id => people.get(id)?.name ?? ''))])
    const fallback = compactDistinct([...names].map(label => ({id:label,label})),16)
    const role = (value: string) => short.get(value) ?? fallback.get(value)!
    const counts = new Map<string, number>()
    const candidates = ordered.map(room => {
      const values = new Set<string>()
      for (const row of room.team ?? []) if (row.duty) values.add(role(row.duty))
      const lead = people.get(room.leadId)
      if (lead) values.add('项目负责人 ' + role(lead.name))
      for (const id of teamIds(room)) {
        const member = people.get(id)
        if (member) values.add(role(member.name))
      }
      for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
      return [...values]
    })
    ordered.forEach((room,i) => {
      const unique = candidates[i]!.find(v => counts.get(v) === 1 && !/^#\d+$/.test(v))
      const sourceDuty = room.team?.find(row => row.duty && role(row.duty) === unique)?.duty
      result.set(room.id, { qualifier: unique ?? '#' + (i + 1), sourceDuty })
    })
  }
  return result
}

export function sidebarProjects(
  groups: ReturnType<typeof threadGroups>, members: Member[], query = '',
  drafts?: ReturnType<typeof draftIndicators>,
) {
  const labels = projectLabels(groups.flatMap(g => g.threads.map(t => t.room)))
  const shortLabels = compactDistinct([...labels].map(([id,label]) => ({id,label})))
  const term = query.toLowerCase().trim()
  const matches = (value: string) => value.toLowerCase().includes(term)
  const people = new Map(members.map(m => [m.id,m]))
  return groups.flatMap(group => {
    const first = group.threads[0]!.room
    if (isCoordinator(first)) return []
    const label = labels.get(projectKey(first))!
    const shared = group.threads.every(t => sameTeam(first,t.room))
    const short = compactHistoryLabels(group.threads.map(t => t.title))
    const empty = (t: Thread) => unstartedChat(t) && !drafts?.main.has(t.room.id)
    const qualifiers = titleQualifiers(group.threads.filter(t => !empty(t)), people)
    const threads = group.threads.flatMap(t => {
      const projectMatch = matches(label) || matches(t.room.name)
      const match = projectMatch || matches(t.title)
      const find = (id: string) => {
        const member = people.get(id)
        const alias = t.room.contactTitles?.[id]
        return member && !member.archived && (memberMatches(member, term, t.room) || (alias && matches(alias))) ? [member] : []
      }
      const list = [...new Set([projectLeadId(t.room), ...teamIds(t.room)])].flatMap(find)
      // Direct conversations are navigation targets, never additions to project assignments.
      const ids = new Set([...(drafts?.contacts.get(t.room.id) ?? []), ...(t.contactsById?.keys() ?? [])])
      const contacts = [...ids].flatMap(find)
      const singleChats = t.privateHistory?.filter(row=>projectMatch || matches('成员单聊') || matches(row.title)) ?? []
      return match || list.length || contacts.length || singleChats.length
        ? [{ ...t, match, emptyChat:empty(t), people:list, contacts, singleChats, ...qualifiers.get(t.room.id), shortTitle:short.get(t.title) ?? t.title }]
        : []
    })
    return threads.length ? [{ key:projectKey(first), label, shortLabel:shortLabels.get(projectKey(first))!, shared, threads, showThreads:showThreads(group.threads, label) }] : []
  })
}

type ProjectGroup = ReturnType<typeof sidebarProjects>[number]
type ProjectThread = ProjectGroup['threads'][number]

// An empty shortcut can open the project's standalone conversation. Don't
// choose between distinct histories or replace an existing contact draft.
function contactSources(group: ProjectGroup, target: ProjectThread, focus?: string) {
  const sources = new Map<string, ProjectThread>()
  for (const thread of group.threads) {
    if (thread === target || !thread.contacts.length || !(thread.projectPlaceholder || unstartedChat(thread)) ||
        !sameTeam(thread.room,target.room)) continue
    for (const member of thread.contacts) {
      if (member.id === focus || target.contacts.includes(member)) continue
      sources.set(member.id, sources.has(member.id) ? target : thread)
    }
  }
  return sources
}

// The roster follows assignments, never the recency of private messages.
export function projectContacts(group: ProjectGroup, target: ProjectThread, pins: ReadonlyMap<string,number>, focus?: string) {
  const sources = contactSources(group,target,focus)
  function row(thread:ProjectThread, member:Member, extra = false) {
    const slot = draftKey(thread.room.id,member.id)
    const status = thread.contactsById?.get(member.id)
    return {thread,member,slot,status,pin:pins.get(slot),extra}
  }
  const rows = target.people.map(member=>row(sources.get(member.id) ?? target,member))
  if (pins.size) for (const thread of group.threads) {
    if (thread === target) continue
    for (const member of thread.people) {
      if (sources.get(member.id) === thread) continue
      const contact = row(thread,member,true)
      if (contact.pin !== undefined && contact.status?.hasEntries) rows.push(contact)
    }
  }
  return rows.sort((a,b) => a.pin === b.pin ? 0 : (a.pin ?? Infinity) - (b.pin ?? Infinity))
}

export function scopeMatches(group: ProjectGroup, term: string) {
  if (!term) return []
  return group.threads.filter(t => [t.title,t.room.name,t.qualifier].some(s => s?.toLowerCase().includes(term)) ||
    t.people.some(m => [m.name,...labelsFor(t.room,m.id)].some(s => s.toLowerCase().includes(term))))
}

export function threadOption(t: ProjectGroup['threads'][number]) {
  return t.qualifier ? t.qualifier + ' · ' + t.shortTitle : t.shortTitle
}

export function prunePreferences(rooms: Room[], expandedProjects: Set<string>, rememberedThread: Record<string, string>) {
  const keys = new Map(rooms.filter(r => !isCoordinator(r)).map(r => [r.id, projectKey(r)]))
  const projects = new Set(keys.values())
  const expanded = [...expandedProjects].filter(key => projects.has(key))
  const memory = Object.entries(rememberedThread)
  const valid = memory.filter(([key,id]) => keys.get(id) === key)
  return {
    expandedProjects: expanded.length === expandedProjects.size ? expandedProjects : new Set(expanded),
    rememberedThread: valid.length === memory.length ? rememberedThread : Object.fromEntries(valid),
  }
}

export function preferredThread(group: ProjectGroup, room: Room | undefined, memory: Record<string, string>) {
  return group.threads.find(t => t.room.id === room?.id)
    ?? group.threads.find(t => t.room.id === memory[group.key])
    ?? group.threads[0]!
}

type SearchTarget = { key: string; room?: Room; member?: Member; shortName?: string; badgeId?: string; name: string; context: string; badge?: string; fullTitle?: string; subtitle?: string; fullRole?: string }
export function searchTargets(
  groups: ProjectGroup[], members: Member[], query: string, assistants: Room[],
  room: Room | undefined, memory: Record<string, string>, previous: string[] = [],
  showMain: (candidate: Room)=>boolean = ()=>false,
) {
  const term = query.trim().toLowerCase()
  const results: SearchTarget[] = []
  if (!term) return results
  const prior = new Set(previous)
  const names = new Set(assistants.map(r=>r.name))
  const personKey = (room: Room, member: Member) => 'person:' + room.id + ':' + member.id
  for (const group of groups) {
    // A shared team has one default row per person. Preserve other conversations with that person.
    const retained = group.shared && prior.size &&
      group.threads.find(t => t.people.some(m => !t.contacts.includes(m) && prior.has(personKey(t.room, m))))
    const preferred = retained || preferredThread(group, room, memory)
    const sources = contactSources(group, preferred)
    for (const t of group.threads) {
      const generic = genericTitle(t, group.label)
      if (t.match && !t.emptyChat && (!t.privateHistory?.length || showMain(t.room))) results.push({
        key: 'room:' + t.room.id, room: t.room, fullTitle: t.title,
        name: generic ? group.label : t.title, shortName: generic ? group.shortLabel : t.shortTitle,
        context: [t.qualifier, !generic && group.label, (names.has(group.label) || names.has(t.title)) && '项目'].filter(Boolean).join(' · '),
      })
      for (const {member,title} of t.singleChats) results.push({
        key:personKey(t.room,member), room:t.room, member, fullTitle:title, name:title, context:group.label,
      })
      const defaults = group.shared && t !== preferred ? [] : t.people
      for (const member of new Set([...defaults, ...t.contacts])) {
        if (t === preferred && (sources.get(member.id) ?? t) !== t) continue
        if (t.singleChats.some(row=>row.member.id===member.id)) continue
        const alias = t.room.contactTitles?.[member.id]
        if (alias) {
          results.push({ key:personKey(t.room,member),room:t.room,member,name:alias,badge:member.name,
            badgeId:member.id,fullTitle:alias,context:group.label+' · 单聊' })
          continue
        }
        const roles = labelsFor(t.room, member.id)
        const extra = roles.filter(r => r !== t.sourceDuty && r !== t.qualifier)
        const duty = extra.find(r => r.toLowerCase().includes(term)) ?? extra.join(' / ')
        const context = !defaults.includes(member) ? '单聊'
          : duty || (!t.qualifier && (member.model || member.description || member.driver))
        results.push({
          key: personKey(t.room, member), room: t.room, member, name: group.label, shortName: group.shortLabel, badge: member.name, badgeId: member.id,
          fullTitle: t.title, subtitle: generic ? undefined : t.shortTitle, fullRole: roles.join(' / '),
          context: [t.qualifier, context].filter(Boolean).join(' · '),
        })
      }
    }
  }
  for (const master of assistants) {
    const lead = members.find(m => !m.archived && canDelegate(m) && m.id === master.leadId)
    if (master.name.toLowerCase().includes(term) || (lead && memberMatches(lead, term)))
      results.push({ key: 'master:' + master.id, room: master, name: master.name, context: '跨项目', badgeId:lead?.id, badge: lead?.name ?? '未指定角色' })
  }
  for (const member of members)
    if (!member.archived && memberMatches(member, term)) results.push({ key: 'library:' + member.id, member, name: member.name, context: '', badge: '角色库' })
  // Keep an in-progress keyboard choice stable as live updates reorder chats.
  if (prior.size) return results
  function priority(target: SearchTarget) {
    if (!target.room) return 4
    if (isCoordinator(target.room) && target.name.toLowerCase() === term) return 0
    if (target.member?.name.toLowerCase() === term.replace(/^@/, ''))
      return target.room.id === room?.id ? 1 : 2
    if (!target.member && target.name.toLowerCase() === term) return 2
    return 3
  }
  return results.sort((a,b) => priority(a) - priority(b))
}

export type SearchPosition = { term: string; keys: string[]; activeKey?: string }

// Remember order and selection only. Every result object comes from the live snapshot.
export function reconcileSearch(previous: SearchPosition, term: string, live: SearchTarget[]) {
  const changed = term !== previous.term
  const remaining = new Map(live.map(t => [t.key, t]))
  const targets: SearchTarget[] = []
  if (!changed) {
    for (const key of previous.keys) {
      const target = remaining.get(key)
      if (target) targets.push(target)
      remaining.delete(key)
    }
  }
  targets.push(...remaining.values())
  const keys = targets.map(t => t.key)
  const activeKey = changed ? keys[0] :
    previous.activeKey && keys.includes(previous.activeKey) ? previous.activeKey : undefined
  return { term, keys, activeKey, targets }
}
