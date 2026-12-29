import { Inspector } from './Inspector'
import { useInspector } from './inspector-tabs'
import { Activity, useEffect, useLayoutEffect, useCallback, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ChevronDown,
  ArrowLeft,
  FolderSearch,
  Gear,
  PanelRight,
  PencilLine,
  RefreshCw,
  PanelLeft,
  Sliders,
  UsersRound,
  X,
} from './icons'
import {
  compactDistinct, canDelegate, contactMemberId, isCoordinator, leavesContact, relaySummaries, projectKey,
  projectLeadId, DEFAULT_COORDINATOR_ID, authorName, hasConfiguredChat,
  sameTeam, needsHelpReply, replacedDelivery, discussionId, visibleReply,
  messageBlocker, messageProject, projectUnavailable,
  queuedBlockers,
  affectedHandoffs,
  type AgentPreset,
  type ChatSource,
  type Entry,
  type Quotation,
  type Member,
  type Room,
  type Snapshot,
} from '../app/public'
import { ChatMembers, ChatTrigger } from './ChatMembers'
import { RemovalDialog, RenameChatDialog, type ChatTarget, type RemovalTarget } from './ChatDialogs'
import { permissionRows, rememberPermission, type PermissionMemory } from './permissions'
import { Avatar, MemberNames, useMemberName, NameLabel, type Dispatch, Failure, useAction } from './controls'
import { FileNavigation } from './Reply'
import { ChatNavigation } from './ExecutionDetails'
import type { Passage } from './selection'
import { Conversation, type Reading } from './Conversation'
import { Composer } from './Composer'
import { Handover } from './Handover'
import { insertMention, mentionedMembers } from './mentions'
import type { Live } from './live'
import { usePairing, PairTrigger } from './PairDialog'
import { assistantActivity } from './assistant-activity'
import { Settings } from './Settings'
import { Sidebar, type Popup } from './Sidebar'
import { useWorkspaceShortcuts } from './shortcuts'
import { useDrafts } from './useDrafts'
import {
  destination,
  draftKey, draftIndicators,
  draftProblem,
  confirmDraftVersions,
  draftBlocker,
  resumeDraft,
  updateDraft,
  hasDraft,
  pickRecipient,
  clearSubmitted,
  forgetChat,
  type Draft, type Address, reconcileAddress,
} from './drafts'
import {
  sidebarProjects,
  prunePreferences,
  defaultLead,
  projectFor,
  projectMembers,
  threadGroups, visibleEntries, topic,
} from './workspace-view'

function stored(key: string) {
  if (!window.room.mobile) {
    try { return JSON.parse(localStorage.getItem(key) ?? 'null') as unknown }
    catch { return null }
  }
}

function usePins(preference: string) {
  const [pins,setPins] = useState(()=>{
    const value = stored(preference)
    return new Set<string>(Array.isArray(value) ? value.filter(key=>typeof key === 'string') : [])
  })
  const toggle = useCallback((key:string)=>{
    setPins(old=>old.has(key) ? new Set([...old].filter(id=>id!==key)) : new Set([key,...old]))
  },[])
  useLayoutEffect(()=>{
    if (!window.room.mobile) localStorage.setItem(preference,JSON.stringify([...pins]))
  },[pins,preference])
  return [pins,toggle,setPins] as const
}

const defaultAddress: Address = {}
const emptyDraft: Draft = { text: '' }

export function Workspace({
  snapshot,
  catalog,
  onScan,
  scanError,
  dispatch,
  live,
}: {
  snapshot: Snapshot
  catalog: AgentPreset[]
  onScan: () => Promise<AgentPreset[] | undefined>
  scanError: string
  dispatch: Dispatch
  live: Record<string, Live>
}) {
  const { rooms } = snapshot
  const { state: phone, setState: setPhone, online } = usePairing()
  const mobile = !!window.room.mobile
  const members = useMemo(() => snapshot.members.filter((m) => !m.archived), [snapshot.members])
  const memberNames = useMemo(() => {
    const labels = members.map(m => ({id:m.id, label:m.name}))
    return { narrow: compactDistinct(labels), wide: compactDistinct(labels, 34) }
  }, [members])
  // Selecting the same room again must also reveal it after a fold or a search.
  const [selection, setSelection] = useState(() => ({
    id: mobile ? '' : (localStorage.getItem('lastRoom') ?? ''),
  }))
  const [memory, setRememberedThread] = useState<Record<string, string>>(() => {
    const value = stored('rememberedThread')
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
      .filter(([, id]) => typeof id === 'string')) : {}
  })
  const [transientOpen, setTransientOpen] = useState<string>()
  const [pins,togglePin,setPins] = usePins('pinnedProjects')
  const [chatPins,toggleChatPin,setChatPins] = usePins('pinnedChats')
  const [storedExpanded, setPinnedExpanded] = useState(() => {
    const value = stored('expandedProjects')
    return new Set<string>(Array.isArray(value) ? value.filter(k => typeof k === 'string')
      : [])
  })
  const { expandedProjects: pinnedExpanded, rememberedThread } = useMemo(
    () => prunePreferences(rooms, storedExpanded, memory), [rooms, storedExpanded, memory],
  )
  useLayoutEffect(() => {
    if (mobile) return
    if (pinnedExpanded !== storedExpanded) setPinnedExpanded(pinnedExpanded)
    if (rememberedThread !== memory) setRememberedThread(rememberedThread)
  }, [pinnedExpanded, storedExpanded, rememberedThread, memory, mobile])
  useLayoutEffect(() => {
    if (!mobile) localStorage.setItem('expandedProjects', JSON.stringify([...pinnedExpanded]))
  }, [pinnedExpanded, mobile])
  useLayoutEffect(() => {
    if (!mobile) localStorage.setItem('rememberedThread', JSON.stringify(rememberedThread))
  }, [rememberedThread, mobile])
  const expand = useCallback((key: string, open: boolean) => {
    if (!open) setTransientOpen(old => old === key ? undefined : old)
    setPinnedExpanded(old => {
      if (old.has(key) === open) return old
      const next = new Set(old)
      if (open) next.add(key)
      else next.delete(key)
      return next
    })
  }, [])
  const [places] = useState(() => new Map<string, Reading>())
  const [back, setBack] = useState<{ room: Room; address: Address }>()
  const [collapsed, setCollapsed] = useState(mobile)
  const [popup, setPopup] = useState<Popup>()
  const [renaming, setRenaming] = useState<ChatTarget>()
  const [removing, setRemoving] = useState<RemovalTarget & {done?:()=>void}>()
  const settingsOpener = useRef<HTMLElement | null>(null)
  const settings = !mobile && popup && popup !== 'group' ? popup : undefined
  const dismissPopup = useCallback(() => setPopup(undefined), [])
  const { run, pending, error } = useAction()
  const creating = useAction()
  const navigationVersion = useRef(0)
  const [scanResult, setScanResult] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const [sent, setSent] = useState<Record<string, number>>({})
  const [permissions,setPermissions] = useState<PermissionMemory>(()=>new Map())
  const { drafts, addresses, draftRooms, slots, setCompose, focusMember } = useDrafts(rooms, members)
  const input = useRef<HTMLTextAreaElement>(null)
  const focusEntry = useRef<(entryId: string, details?: boolean, passage?: Passage) => void>(null)
  const grouped = useMemo(
    () => threadGroups(rooms, snapshot.entries, snapshot.members),
    [rooms, snapshot.entries, snapshot.members],
  )
  const room = rooms.find((r) => r.id === selection.id) ?? rooms.find(isCoordinator) ?? rooms[0]
  const selectedKey = room && !isCoordinator(room) && room.id === selection.id ? projectKey(room) : undefined
  const initialSelection = useRef(selection)
  useLayoutEffect(() => {
    if (mobile) return
    setTransientOpen(selection === initialSelection.current ? undefined : selectedKey)
    if (!selectedKey) return
    setRememberedThread(old =>
      old[selectedKey] === selection.id ? old : { ...old, [selectedKey]: selection.id },
    )
  }, [selection, selectedKey, mobile])
  const master = room && isCoordinator(room)
  const [projectError, setProjectError] = useState('')
  const retryProject = useRef<() => void>(null)
  const address = (!master && room ? addresses[room.id] : undefined) ?? defaultAddress
  const focus = address.focus
  const inspector = useInspector(room, focus)
  const { tabs, navigation } = inspector
  const watchingChanges = tabs?.expanded && tabs.active === 'changes'
  const watched = room?.project && !watchingChanges ? room.id : undefined
  useEffect(() => {
    setProjectError('')
    const check = window.room.refresh
    if (!watched || !check) return
    let latest = 0
    const refresh = () => {
      const id = ++latest
      void check(watched).then(
        () => {
          if (id === latest) setProjectError('')
        },
        () => {
          if (id === latest) setProjectError(projectUnavailable)
        },
      )
    }
    retryProject.current = refresh
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      latest++
      retryProject.current = null
      window.removeEventListener('focus', refresh)
    }
  }, [watched])
  const title = room?.title
  function threadFor(id: string) {
    for (const group of grouped) {
      const found = group.threads.find((t) => t.room.id === id)
      if (found) return found
    }
  }
  const thread = room && threadFor(room.id)
  const previous = back && threadFor(back.room.id)
  const returnPerson = back?.address.focus && snapshot.members.find(m => m.id === back.address.focus)
  const returnName = returnPerson ? previous?.room.contactTitles?.[returnPerson.id] ?? returnPerson.name : previous?.title
  const team = useMemo(() => projectMembers(members, room), [members, room])
  const lead = members.find(m => m.id === room?.leadId && (!master || canDelegate(m)))
  const entries = useMemo(
    () => snapshot.entries.filter((e) => e.roomId === room?.id),
    [snapshot.entries, room?.id],
  )
  const roomRuns = useMemo(
    () =>
      entries
        .filter((e) => e.status === 'running' || e.status === 'stopping')
        .map((entry) => ({
          entry,
          member: snapshot.members.find((m) => m.id === entry.memberId)!,
        })),
    [entries, snapshot.members],
  )
  const busyMembers = useMemo(() => new Set(roomRuns.map(({ member }) => member.id)), [roomRuns])
  // Re-read only after an edit in the open repository or a terminal turn.
  // A stream of message text must not drive a stream of Git processes.
  const projectRuns = useMemo(
    () =>
      tabs?.expanded && room?.project ?
      snapshot.entries.filter((e) => e.project?.root === room?.project?.root && e.startedAt) : undefined,
    [tabs?.expanded, snapshot.entries, room?.project?.root],
  )
  const latestWrite = projectRuns?.find((e) => e.status === 'running' || e.status === 'stopping')
  const lastEdit =
    latestWrite &&
    live[latestWrite.id]?.steps?.findLast(
      (step) => step.state !== 'running' && ['edit', 'move', 'delete'].includes(step.kind),
    )
  const target = room && destination(room, address)
  const key = target?.key ?? ''
  const marks = useMemo(() => draftIndicators(slots, key), [slots, key])
  const draft = drafts[key] ?? emptyDraft
  const to = master ? lead : snapshot.members.find(m => m.id === target?.id)
  const mentioned = useMemo(() => mentionedMembers(draft,team),[draft,team])
  const recipients = useMemo(() => mentioned.length ? mentioned : to ? [to] : [], [mentioned,to])
  // The private draft stays put until it is sent. The displayed permissions
  // always belong to the conversation that will receive this message.
  const toGroup = leavesContact(focus, draft.mentions)
  const group = !!room?.chat?.participants && (!focus || toGroup)
  const owner = group ? team.find(m=>m.id===room!.chat!.memberId)
    : mentioned.some(m=>m.id!==to?.id) ? to : undefined
  const permissionKey = room && toGroup ? draftKey(room.id, '') : key
  const permissionMenu = useMemo(() => mobile ? [] : permissionRows(permissionKey,recipients,owner,permissions),
    [mobile,permissionKey,recipients,owner,permissions])
  const problem = room && (target?.id || draft.mentions?.length) && (!master || lead)
    ? draftProblem(draft, room, to, team, !!focus) : undefined
  const readingKey = room ? draftKey(room.id, focus ?? '') : ''
  const person = focus ? snapshot.members.find(m => m.id === focus) : undefined
  const visible = useMemo(() => room ? visibleEntries(entries, room, focus) : entries, [entries, room, focus])
  const active = useMemo(() => {
    if (!roomRuns.length) return roomRuns
    const runs = visible === entries ? roomRuns : roomRuns.filter(({entry}) => visible.includes(entry))
    if (runs.length < 2 || !runs.some(({entry}) => discussionId(entry))) return runs
    const roots = new Map(visible.filter(e => e.role === 'arrange').map(e => [e.id,e]))
    return runs.map(run => {
      const id = discussionId(run.entry)
      const root = id && roots.get(id)
      if (!root) return run
      const owner = members.find(member => member.id === root.memberId)
      return { ...run, member: owner ?? run.member, subject: topic(root) }
    })
  }, [roomRuns,visible,entries,members])
  const hiddenAlerts = useMemo(() => {
    if (visible === entries) return []
    const shown = new Set(visible)
    const priority = { 待授权: 0, 待回复: 1, 待核对: 2, 失败: 3 }
    const alerts = []
    for (const e of entries) {
      if (shown.has(e)) continue
      const reason = live[e.id]?.permission ? '待授权' : needsHelpReply(e) ? '待回复'
        : e.status === 'unknown' ? '待核对' : e.status === 'failed' && !replacedDelivery(e,entries) ? '失败' : ''
      if (reason) alerts.push({entry:e, reason, priority:priority[reason]})
    }
    return alerts.sort((a,b) => a.priority - b.priority || b.entry.updatedAt - a.entry.updatedAt)
  }, [visible, entries, live])
  const projects = useMemo(() => {
    const list = sidebarProjects(grouped, members, '', marks.contacts)
    if (!pins.size) return list
    const index = new Map(list.map(g=>[g.key,g]))
    return [...[...pins].flatMap(key=>index.get(key) ?? []), ...list.filter(g=>!pins.has(g.key))]
  }, [grouped, members, marks, pins])
  useLayoutEffect(()=>{
    if (mobile || !pins.size) return
    const active = projects.filter(g=>pins.has(g.key))
    if (active.length !== pins.size) setPins(new Set(active.map(g=>g.key)))
  },[mobile,pins,projects])
  const byRoom = useMemo(() => {
    const index = new Map<string, typeof projects[number]>()
    for (const group of projects) for (const t of group.threads) index.set(t.room.id, group)
    return index
  }, [projects])
  const current = room && byRoom.get(room.id)
  const label = mobile ? room?.name : current?.label
  const qualifier = current?.threads.find(t => t.room === room)?.qualifier
  const heading = master ? room.name : current && !current.showThreads
    ? current.label : thread?.title || room?.name || 'wim'
  const contactTitle = person && room?.contactTitles?.[person.id]
  const scope = (room?.coordinated ?? []).flatMap(id => {
    const group = byRoom.get(id)
    return group ? [group.label] : []
  })
  const branch = room?.project && room.project.kind !== 'folder'
    ? room.project.branch || room.project.head.slice(0, 7) : ''
  const allProjects = master && room.id === DEFAULT_COORDINATOR_ID
  const delegated = scope.length ? '可委托 ' + scope.join('、') : '未选择委托项目'
  const subtitle = master
    ? !lead ? '未指定角色' : lead.name + ' · ' + (allProjects ? '可查阅全部项目' : scope.length
      ? scope.slice(0, 2).join('、') + (scope.length > 2 ? ' 等' : '') : '未选项目')
    : [person || label !== heading ? label : undefined, contactTitle && person?.name, person && title !== label && title, qualifier, branch]
        .filter(Boolean).join(' · ')
  const waits = useMemo(
    () =>
      entries.some((e) => e.status === 'queued')
        ? queuedBlockers(snapshot.entries, snapshot.members)
        : undefined,
    [entries, snapshot.entries, snapshot.members],
  )
  const blocker = useMemo(() => room && to
    ? messageBlocker(snapshot.entries,members,room,to,mentioned,!!focus && !toGroup)
    : undefined, [snapshot.entries,members,room,to,mentioned,focus,toGroup])
  const directoryBlocked = !!projectError && !!room?.project &&
    recipients.some(member => !!messageProject(member,room))
  const quoteSource = draft.quote && entries.find(e=>e.id===draft.quote!.entryId)
  const firstWaiting = snapshot.entries.find((e) => live[e.id]?.permission && e.roomId !== room?.id)
  const waitingName = firstWaiting && (byRoom.get(firstWaiting.roomId)?.label ?? rooms.find(r=>r.id===firstWaiting.roomId)?.name ?? '其他聊天')
  const waitingMember = firstWaiting && (firstWaiting.actor?.name || snapshot.members.find(m => m.id === firstWaiting.memberId)?.name)
  const waitingSource = [waitingName, waitingMember].filter(Boolean).join(' · ')
  const waitingLabel = waitingSource + ' 请求授权'
  const summaries = useMemo(() => relaySummaries(snapshot.entries, live), [snapshot.entries, live])
  const {permissionRooms,permissionTargets} = useMemo(() => {
    const permissionRooms = new Set<string>()
    const permissionTargets = new Set<string>()
    for (const e of snapshot.entries) if (live[e.id]?.permission) {
      permissionRooms.add(e.roomId)
      permissionTargets.add(draftKey(e.roomId,contactMemberId(e) ?? ''))
    }
    return {permissionRooms,permissionTargets}
  },[snapshot.entries,live])
  const activity = useMemo(()=>assistantActivity(
    grouped.flatMap(group=>group.threads).filter(t=>isCoordinator(t.room)),
    summaries.values(), permissionRooms,
  ),[grouped,summaries,permissionRooms])
  const sideLabel = collapsed ? '展开侧栏' : '收起侧栏'
  const toggleRef = useRef<HTMLButtonElement>(null)
  const restoreToggle = useRef(false)
  useLayoutEffect(() => {
    if (restoreToggle.current) toggleRef.current?.focus()
    restoreToggle.current = false
  }, [collapsed])
  const toggle = (
    <button
      ref={toggleRef}
      className="icon sidebar-toggle"
      title={sideLabel}
      aria-label={sideLabel}
      aria-expanded={!collapsed}
      autoFocus={mobile && !collapsed}
      onClick={() => { restoreToggle.current = !mobile; setCollapsed(!collapsed) }}
    >
      {!mobile ? <PanelLeft size={18} /> : collapsed ? <UsersRound size={22} /> : <X size={20} />}
    </button>
  )
  const leadPicker =
    !mobile && !master && !person && room && (members.length > 1 || (!lead && members.length > 0)) ? (
      <LeadPicker
        key={room.id}
        threadOnly={(current?.threads.length ?? 0) > 1 || projectLeadId(room) !== room.leadId}
        room={room}
        entries={snapshot.entries}
        lead={lead}
        members={
          room.team
            ? members.filter((m) => room.team!.some((row) => row.memberId === m.id))
            : members
        }
        dispatch={dispatch}
        configure={() => setPopup('settings')}
      />
    ) : null
  function scan() {
    void run(async () => {
      setScanResult('')
      const found = await onScan()
      if (!found) return
      const count = found.filter((p) => p.executable).length
      setScanResult(count ? '发现 ' + count + ' 个本机程序' : '未找到可执行程序')
    })
  }

  async function openProject({ stay = false } = {}): Promise<string | undefined> {
    const path = await window.room.chooseDirectory()
    if (!path) return
    const repo = await window.room.inspect(path)
    const existing = rooms.find(r => r.id === rememberedThread[repo.root] && r.project?.root === repo.root)
      ?? projectFor(rooms, repo, snapshot.entries)
    const id =
      existing?.id ??
      (await dispatch({
        type: 'createRoom',
        name: (repo.root.split('/').at(-1) || '新项目').slice(0, 56),
        path: repo.root,
        leadId: defaultLead(members, master && !lead ? undefined : room?.leadId),
      }))
    if (!stay) select(id)
    return repo.root
  }

  function enterProject() {
    void run(async () => { await openProject() })
  }

  function newThread(room: Room | undefined) {
    if (!room || isCoordinator(room)) return
    void creating.run(async () => {
      const origin = navigationVersion.current
      const empty = rooms.find(
        (r) =>
          projectKey(r) === projectKey(room) && hasConfiguredChat(r) && !r.chat.participants &&
          r.chat.memberId === room.leadId &&
          !snapshot.entries.some((e) => e.roomId === r.id) &&
          !draftRooms.includes(r.id) &&
          !r.title &&
          sameTeam(room, r),
      )
      const id =
        empty?.id ??
        (await dispatch({
          type: 'createRoom',
          name: room.name,
          path: room.project?.root,
          fromRoomId: room.id,
        }))
      if (origin !== navigationVersion.current) return
      if (empty) focusMember(empty)
      expand(projectKey(room),true)
      select(id)
      requestAnimationFrame(() => input.current?.focus())
    })
  }

  const focusInput = useCallback(() => {
    // Remove inert while iOS still has user activation.
    flushSync(() => {
      if (mobile) setCollapsed(true)
    })
    input.current?.focus()
  }, [mobile])

  useWorkspaceShortcuts({
    search: () => {
      if (collapsed) flushSync(() => setCollapsed(false))
      search.current?.focus()
      search.current?.select()
    },
    settings: () => { if (!mobile) setPopup('preferences') },
    compose: focusInput,
    newProject: () => setPopup('project'),
    newThread: () => newThread(room),
    openProject: enterProject,
  })

  const select = useCallback((id: string) => {
    navigationVersion.current++
    setBack(undefined)
    if (mobile) setCollapsed(true)
    else if (id) localStorage.setItem('lastRoom', id)
    else localStorage.removeItem('lastRoom')
    setSelection({ id })
  }, [mobile])

  const locate = useCallback((roomId: string, entryId: string, details = false, passage?: Passage) => {
    const target = rooms.find(r => r.id === roomId)
    if (!room || !target) return
    const crossing = roomId !== room.id || !visible.some(e => e.id === entryId)
    if (crossing) {
      const source = snapshot.entries.find(e => e.roomId === roomId && e.id === entryId)
      if (!source) return
      const contactId = contactMemberId(source)
      const contact = contactId ? snapshot.members.find(m => m.id === contactId) : undefined
      flushSync(() => {
        if (!isCoordinator(target)) focusMember(target,contact)
        select(roomId)
        setBack({ room, address })
      })
    }
    focusEntry.current?.(entryId, details, passage)
  }, [rooms, room, snapshot.entries, snapshot.members, visible, focusMember, select, address])

  const chatReference = useCallback((source: ChatSource) => {
    const row = snapshot.entries.find(e => e.id === source.entryId)
    if (!row || row.version < source.version) return
    const target = threadFor(row.roomId)
    if (!target || isCoordinator(target.room)) return
    const { part, start, end } = source
    if (part === 'result' && (row.status !== 'done' || row.version !== source.version)) return
    const text = part === 'quote' ? row.post?.quote?.text : row[part]
    if (!text || start < 0 || end > text.length || start >= end) return
    const contact = contactMemberId(row)
    const person = contact && snapshot.members.find(m => m.id === contact)
    const label = room?.id === row.roomId && contact === focus ? '当前聊天'
      : person ? target.room.contactTitles?.[person.id] ?? '与 ' + person.name + ' 的单聊' : target.title
    const snippet = text.slice(Math.max(0, start - 24), Math.min(start + 100, end + 40))
    const speaker = part === 'quote' ? '引用' : part === 'text'
      ? row.post?.sender?.name ?? (row.cooperation ? '委托' : row.relay ? '助理' : '我')
      : authorName(snapshot.members.find(m => m.id === row.memberId)!, row)
    return {
      title: master ? target.room.name + ' · ' + label : label,
      excerpt: speaker + ' · ' + (part === 'result' ? visibleReply(snippet) : snippet).replace(/\s+/gu,' ').trim(),
      open() {
        const segment = text.slice(start, end)
        locate(row.roomId, row.id, false, {
          part, text: part === 'result' ? visibleReply(segment) : segment,
        })
      },
    }
  }, [snapshot.entries, snapshot.members, grouped, master, locate, room?.id, focus])

  function goBack() {
    if (!previous || !back) return
    if (!isCoordinator(previous.room)) {
      setCompose(state => ({
        ...state,
        addresses: { ...state.addresses,
          [previous.room.id]: reconcileAddress(back.room, previous.room, members, state.drafts, back.address) },
      }))
    }
    select(previous.room.id)
  }

  const changeDraft = useCallback((next: Draft) => {
    if (!room) return
    setCompose(state => updateDraft(state, room, key, to, next), key)
  }, [key, room, to, setCompose])

  const quoteReply = useCallback((quote: Quotation) => {
    if (!room) return
    setCompose(state => updateDraft(state,room,key,to,{
      ...(state.drafts[key] ?? emptyDraft), quote,
    }),key)
    focusInput()
  }, [room,key,to,setCompose,focusInput])

  function pick(member: Member) {
    if (!room) return
    setCompose(state => pickRecipient(state,room,member))
    if (room.chat && !room.chat.participants && !mobile && !focus && member.id !== room.chat.memberId)
      void run(async () => {
        await dispatch({type:'setChat',roomId:room.id,memberId:member.id,version:room.chat!.version})
      })
  }

  function resume(id: string, next: Draft, contact = false) {
    const member = members.find(m => m.id === id)
    if (!room || !member || (master && member !== lead)) return
    setCompose(state => resumeDraft(state, room, member, next, contact))
    focusInput()
  }

  function answerQuestion(question: Entry) {
    resume(question.memberId, { text: '关于“' + question.result + '”\n' }, !!contactMemberId(question))
  }

  // Text edits do not change sidebar navigation or its draft indicators.
  const sidebar = useMemo(() => !collapsed && (
    <Sidebar
      search={search}
      toggle={toggle}
      activity={activity}
      rooms={rooms}
      grouped={grouped}
      groups={projects}
      marks={marks}
      selection={selection}
      focus={focus}
      rememberedThread={rememberedThread}
      permissionRooms={permissionRooms}
      permissionTargets={permissionTargets}
      pinnedExpanded={pinnedExpanded}
      pinned={pins}
      togglePin={togglePin}
      chatPins={chatPins}
      toggleChatPin={toggleChatPin}
      rename={setRenaming}
      remove={setRemoving}
      transientOpen={transientOpen}
      expand={expand}
      newThread={newThread}
      openProject={enterProject}
      room={room}
      team={team}
      busy={busyMembers}
      phone={phone}
      open={page => {
        if ((page === 'project' || (typeof page === 'object' && 'projectRoomId' in page)) &&
            document.activeElement instanceof HTMLButtonElement)
          settingsOpener.current = document.activeElement
        setPopup(page)
      }}
      select={(id, member) => {
        const thread = threadFor(id)
        if (!thread) return
        flushSync(() => {
          if (mobile && !window.room.includeContacts && member) {
            const target=thread.room
            if(target.chat?.participants) {
              // With private contacts hidden, a member tap binds an explicit @
              // in this draft and never redirects a subsequent group message.
              const slot=draftKey(id,'')
              const lead=team.find(m=>m.id===target.chat!.memberId)
              setCompose(state=>{
                const current=state.drafts[slot] ?? emptyDraft
                const {text,mentions}=insertMention(current,{start:0,end:0},member)
                return updateDraft(state,target,slot,lead,{...current,text,mentions})
              },slot)
            } else setCompose(state => pickRecipient(state,target,member))
          }
          else if (!isCoordinator(thread.room)) focusMember(thread.room, member)
          select(id)
        })
        const inbox = member ? thread.contactsById?.get(member.id) : thread.main
        if (inbox?.needsReply) focusEntry.current?.(inbox.needsReply)
        else input.current?.focus({ preventScroll: true })
      }}
    />
  ), [collapsed, activity, snapshot, grouped, projects, marks, draftRooms, selection, focus,
    pinnedExpanded, pins, togglePin, chatPins, toggleChatPin, transientOpen, permissionRooms, permissionTargets, rememberedThread, room, team, busyMembers, phone, dispatch, select, focusMember])

  return (
    <MemberNames value={memberNames}>
    <Activity mode={settings ? 'hidden' : 'visible'}>
    <div
      className={'workspace' + (collapsed ? ' collapsed' : '') + (mobile ? ' mobile' : '')}
      data-inspecting={tabs?.expanded || undefined}
      onKeyDown={(event) => {
        if (mobile && event.key === 'Escape') setCollapsed(true)
      }}
    >
      {mobile && !collapsed && (
        <button className="overlay" aria-label="关闭菜单" onClick={() => setCollapsed(true)} />
      )}
      {sidebar}
      <main
        inert={mobile && (!collapsed || !!tabs?.expanded)}
        data-starter={(!!team.length && !visible.length) || undefined}
      >
        <header>
          <div className="head-title">
            {collapsed && toggle}
            {previous && (
              <button
                className={previous.room.kind || returnPerson ? 'back-master' : 'icon'}
                title={'返回 ' + returnName}
                aria-label={'返回 ' + returnName}
                onClick={goBack}
              >
                <ArrowLeft size={17} />
                {(previous.room.kind || returnPerson) && <span className="truncate">返回 {returnName}</span>}
              </button>
            )}
            <div className="headline" hidden={!room}>
              <div className="title-row">
                <h1 className="truncate" title={contactTitle ?? person?.name ?? heading}>
                  {person ? contactTitle ?? memberNames.wide.get(person.id) ?? person.name : heading}
                </h1>
                {!master && !person && !mobile && room && (entries.length > 0 || title) && (
                  <button
                    className="icon rename"
                    title="重命名聊天"
                    aria-label="重命名聊天"
                    onClick={() => setRenaming({room,name:thread?.title ?? heading})}
                  >
                    <PencilLine size={14} />
                  </button>
                )}
              </div>
              {mobile && (
                <small className={'connection' + (online ? '' : ' down')} role="status">
                  {online ? '已连接电脑' : '连接中断'}
                  {(person || (!!entries.length && room?.project)) && (
                    <span className="truncate">· {person ? subtitle : room?.name}</span>
                  )}
                </small>
              )}
              {!mobile && subtitle && (
                <small className={'truncate' + (branch ? ' branch' : '')} title={master && lead ? [subtitle,delegated].join('\n') : subtitle}>
                  {subtitle}
                </small>
              )}
            </div>
          </div>
          {room && !mobile && (
            <div className="project-controls">
              {collapsed && (!master || phone.active) && window.room.phone && (
                <PairTrigger compact state={phone} onClick={() => setPopup('pair')} />
              )}
              {!room.chat && leadPicker}
              {!master && !focus && team.length>1 &&
                <ChatTrigger room={room} members={team} open={()=>setPopup('group')}/>}
              {master && <button
                className="scope-trigger"
                title={room.name + "设置"}
                aria-label={room.name + "设置"}
                onClick={() => setPopup('settings')}
              >
                <Sliders size={18} /><span>助理设置</span>
              </button>}
            </div>
          )}
          {!mobile && collapsed && (
            <button className="icon" title="设置" aria-label="设置" onClick={() => setPopup('preferences')}>
              <Gear size={18} />
            </button>
          )}
          {!!inspector.panes.length && !tabs?.expanded && (
            <button
              ref={inspector.trigger}
              className="icon inspector-toggle"
              aria-label="打开右侧栏"
              title="打开右侧栏"
              aria-expanded={false}
              onClick={() => inspector.show()}
            >
              <PanelRight size={18} />
            </button>
          )}
        </header>
        {mobile && !online && <p className="offline">正在重新连接，当前显示上次收到的内容。</p>}
        {!mobile && phone.pending && (
          <button className="waiting" onClick={() => setPopup('pair')}>
            手机请求连接，请核对配对码
          </button>
        )}
        {!!hiddenAlerts.length && (
          <div className="hidden-alerts">
            {hiddenAlerts.map(({entry, reason}) => (
              <button key={entry.id} className="waiting" onClick={() => locate(entry.roomId, entry.id)}>
                {reason} · {snapshot.members.find(m => m.id === entry.memberId)?.name}
              </button>
            ))}
          </div>
        )}
        {firstWaiting && waitingName && (
          <button className="waiting" title={waitingLabel} aria-label={waitingLabel}
            onClick={() => locate(firstWaiting.roomId, firstWaiting.id)}>
            <span className="pending-permission">
              <span className="truncate">{waitingName}</span>
              {waitingMember && <> · <span className="truncate">{waitingMember}</span></>}
              <span> 请求授权</span>
            </span>
          </button>
        )}
        {scanError && (
          <button className="waiting" onClick={scan} disabled={pending} aria-label="重试扫描">
            <span>{scanError}</span> · 重试扫描
          </button>
        )}
        <Failure error={error || creating.error} />
        {projectError && <p className="failure" role="alert">
          {projectError}
          <button className="confirm-version" onClick={() => retryProject.current?.()}>重试</button>
        </p>}
        {room && master && team.length > 0 && !lead && !entries.length && !hasDraft(draft) ? (
          <div className="setup">
            {team.some(canDelegate) ? (
              <button className="btn primary" onClick={() => setPopup('settings')}
                title={'为' + room.name + '选择角色'} aria-label={'为' + room.name + '选择角色'}>
                <NameLabel prefix="为" name={room.name} suffix="选择角色" />
              </button>
            ) : (
              <>
                <Avatar member={team[0]!} />
                <h2>在项目中使用 {team[0]!.description || team[0]!.name}</h2>
                <div className="action-row">
                  <button className="btn primary" onClick={enterProject}>选择项目文件夹</button>
                  <button className="btn secondary" onClick={() => setPopup('lead')}>接入供应商</button>
                </div>
              </>
            )}
          </div>
        ) : room && !team.length && !entries.length && !hasDraft(draft) ? (
          <div className="setup">
            <FolderSearch size={28} />
            <h2>未找到本机编程工具</h2>
            {!mobile && (
              <div className="action-row">
                {!scanError && <button className="btn primary" onClick={scan} disabled={pending}>
                  <RefreshCw size={15} />
                  {pending ? '扫描中…' : '重新扫描'}
                </button>}
                <button className="btn secondary" onClick={() => setPopup('lead')}>
                  接入供应商
                </button>
              </div>
            )}
            {scanResult && (
              <p role="status" className="hint">
                {scanResult}
              </p>
            )}
          </div>
        ) : room ? (
          <>
            <FileNavigation.Provider value={navigation}>
              <ChatNavigation.Provider value={mobile ? undefined : chatReference}>
              <Conversation
                key={readingKey}
                readingKey={readingKey}
                focus={focus}
                ref={focusEntry}
                snapshot={snapshot}
                summaries={summaries}
                waits={waits}
                locate={locate}
                places={places}
                room={room}
                entries={visible}
                allEntries={entries}
                members={snapshot.members}
                live={live}
                onQuote={quoteReply}
                onCite={group && !focus ? messageId => {
                  changeDraft({ ...draft, refs: [...new Set([...(draft.refs ?? []), messageId])] })
                  focusInput()
                } : undefined}
                onEdit={
                  hasDraft(draft)
                    ? undefined
                    : (entry) => {
                      resume(entry.memberId, {
                        text: entry.text,
                        quote: entry.post?.quote,
                      }, entry.post?.contact || (!!entry.direct && !room.chat))
                    }
                }
                dispatch={dispatch}
                onReply={hasDraft(draft) ? undefined : answerQuestion}
                draft={draft.text}
                sent={sent[readingKey] ?? 0}
              />
              </ChatNavigation.Provider>
            </FileNavigation.Provider>
            {person?.archived && !hasDraft(draft) ? <div className="archived-contact">角色已归档</div> : <Composer
              key={'composer-' + key}
              switching={creating.pending}
              room={room}
              input={input}
              members={team}
              draft={draft}
              quoteSource={quoteSource}
              onDirectoryError={watched && window.room.refresh ? () => retryProject.current?.() : undefined}
              directoryBlocked={directoryBlocked}
              removeQuote={() => changeDraft({ ...draft, quote:undefined })}
              onOpen={!master && !mobile && collapsed && !room.project ? enterProject : undefined}
              onSettings={() => setPopup('settings')}
              recipient={to}
              mentioned={mentioned[0]}
              groupOwner={owner}
              permissions={permissionMenu}
              onPermission={(row,option)=>setPermissions(previous=>rememberPermission(previous,row,option))}
              direct={!!target?.direct}
              contact={!!focus}
              toGroup={toGroup}
              problem={problem}
              onConfirm={problem && !draftBlocker(draft, room, to, team, !!focus)
                ? () => changeDraft(confirmDraftVersions(draft, room, to, team, !!focus))
                : undefined}
              onChange={changeDraft}
              onPick={pick}
              active={active}
              blocker={blocker}
              dispatch={dispatch}
              onSent={(toGroup, stillHere) => {
                const cleared = setCompose(state => clearSubmitted(state, room, address, draft))
                if (!cleared || !stillHere) return false
                if (toGroup) {
                  const groupKey = draftKey(room.id, '')
                  const prior = places.get(groupKey)
                  if (prior) places.set(groupKey, { ...prior, top: undefined })
                  focusMember(room)
                } else setSent(old => ({ ...old, [readingKey]: (old[readingKey] ?? 0) + 1 }))
                return true
              }}
            />}
          </>
        ) : (
          <div className="launch">
            {mobile ? (
              <p className="hint">请在电脑端创建项目</p>
            ) : (
              <div className="row">
                <button className="btn secondary" onClick={() => setPopup('newAssistant')}>创建助理</button>
                <button className="btn primary" onClick={() => setPopup('project')}>创建第一个项目</button>
              </div>
            )}
          </div>
        )}
      </main>
      {room && tabs && (
        <Inspector
          key={inspector.key}
          state={inspector}
          room={room}
          entries={entries}
          members={members}
          dispatch={dispatch}
          completed={(projectRuns?.length ?? 0) - Number(!!latestWrite)}
          lastEdit={lastEdit}
          open={id => {
            if (mobile || innerWidth < 1100) inspector.hide(false)
            locate(room.id, id)
          }}
          cite={refs => {
            changeDraft({
              ...draft,
              ...refs,
              ...(refs.boardRefs && {
                boardRefs: [...new Set([...(draft.boardRefs ?? []), ...refs.boardRefs])],
              }),
            })
            if (mobile || innerWidth < 1100) inspector.hide(false)
            focusInput()
          }}
        />
      )}
      {popup === 'group' && room && !master && (
        <ChatMembers room={room} current={to} members={team} close={dismissPopup} dispatch={dispatch}
          saved={member=>{
            setCompose(state=>pickRecipient(state,room,member))
            dismissPopup()
            requestAnimationFrame(()=>input.current?.focus())
          }} />
      )}
      {renaming && <RenameChatDialog target={renaming} dispatch={dispatch} close={()=>setRenaming(undefined)} />}
    </div>
    </Activity>
      {removing && <RemovalDialog target={removing} snapshot={snapshot} dispatch={dispatch}
        keepContacts={marks.contacts.has(removing.room.id)} close={()=>setRemoving(undefined)}
        removed={(ids,removed)=>{
          const {room:target,project,contactId} = removing
          const slot = draftKey(target.id,contactId ?? '')
          const forgotten = (key:string)=>project ? ids.has(key.split('\0',1)[0]!) : key===slot
          setChatPins(old=>new Set([...old].filter(key=>!forgotten(key))))
          for (const key of places.keys()) if (forgotten(key)) places.delete(key)
          setPermissions(old=>new Map([...old].filter(([key])=>!forgotten(key.slice(0,key.lastIndexOf('\0'))))))
          if (!project) setCompose(state=>forgetChat(state,target.id,contactId,removed))
          if (ids.has(room?.id ?? '') && (project || contactId===focus)) {
            const sibling = !project && !contactId ? byRoom.get(target.id)?.threads.find(t=>t.room.id!==target.id)?.room : undefined
            const next = project ? rooms.find(isCoordinator) ?? rooms.find(r=>!ids.has(r.id)) : sibling ?? target
            select(next?.id ?? '')
          }
          setRemoving(undefined)
          removing.done?.()
        }} />}
    {settings && (
        <Settings
          launch={settings}
          room={room}
          snapshot={snapshot}
          members={members}
          grouped={grouped}
          projects={projects}
          remembered={rememberedThread}
          phone={phone}
          setPhone={setPhone}
          catalog={catalog}
          scan={scan}
          scanning={pending}
          result={scanError || scanResult}
          openProject={() => openProject({ stay: true })}
          removeChat={(room,name,done)=>setRemoving({room,name,done})}
          dispatch={dispatch}
          close={() => {
            const trigger = settingsOpener.current
            settingsOpener.current = null
            flushSync(dismissPopup)
            const target = trigger?.isConnected ? trigger : input.current
            target?.focus({ preventScroll: true })
          }}
          created={id => {
            settingsOpener.current = null
            flushSync(() => {
              select(id)
              dismissPopup()
            })
            input.current?.focus({preventScroll:true})
          }}
          removed={id => {
            const prefix = draftKey(id, '')
            setChatPins(old=>new Set([...old].filter(key=>!key.startsWith(prefix))))
            for (const key of places.keys()) if (key.startsWith(prefix)) places.delete(key)
            if (selection.id === id || room?.id === id) {
              const next = rooms.find(r => r.id !== id && isCoordinator(r)) ?? rooms.find(r => r.id !== id)
              select(next?.id ?? '')
            }
          }}
        />
      )}
    </MemberNames>
  )
}

function LeadPicker({
  threadOnly,
  configure,
  room,
  entries,
  lead,
  members,
  dispatch,
}: {
  room: Room
  entries: Entry[]
  lead?: Member
  threadOnly: boolean
  configure: () => void
  members: Member[]
  dispatch: Dispatch
}) {
  const { pending, run, error } = useAction()
  const short = useMemberName()
  const [nextLead, setNextLead] = useState<Member | null>()
  const role = threadOnly ? '聊天负责人' : '项目负责人'
  return (
    <>
      <label
        className="lead-picker"
        title={lead ? '更换' + role + ' · ' + lead.name : '指定' + role}
      >
        <span>{lead ? role : '手动选择成员'}</span>
        {lead && <strong className="truncate" aria-label={lead.name}>{short(lead)}</strong>}
        <ChevronDown size={12} />
        <select
          aria-label={role}
          disabled={pending}
          value={lead?.id ?? ''}
          onChange={(e) => {
            const memberId = e.target.value
            if (memberId === ':settings') return configure()
            if (
              !memberId &&
              room.leadId &&
              affectedHandoffs(entries, [room], { ...room, leadId: '' }) > 0
            ) {
              setNextLead(null)
              return
            }
            const candidate = members.find((m) => m.id === memberId)
            if (entries.some(e => e.roomId === room.id) && candidate && candidate.id !== room.leadId) {
              setNextLead(candidate)
              return
            }
            void run(async () => {
              await dispatch({ type: 'setLead', roomId: room.id, memberId })
            })
          }}
        >
          <option value="">手动选择成员</option>
          {members.map((m) => (
            <option key={m.id} value={m.id} title={m.name} aria-label={m.name}>
              {short(m)}
            </option>
          ))}
          {room.team && <option value=":settings">管理项目成员…</option>}
        </select>
      </label>
      {nextLead !== undefined && (
        <Handover
          room={room}
          entries={entries}
          to={nextLead}
          threadOnly={threadOnly}
          lead={lead}
          dispatch={dispatch}
          onClose={() => setNextLead(undefined)}
        />
      )}
      {error && (
        <span className="failure" role="alert">
          {error}
        </span>
      )}
    </>
  )
}
