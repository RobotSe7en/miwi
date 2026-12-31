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
  compactDistinct,
  canDelegate,
  isCoordinator,
  suspended,
  projectKey,
  projectLeadId,
  DEFAULT_COORDINATOR_ID,
  authorName,
  visibleReply,
  messageBlocker,
  messageProject,
  pendingUserInput,
  approvalLabel,
  projectUnavailable,
  queuedBlockers,
  affectedWaits,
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
import {
  Avatar,
  MemberNames,
  useMemberName,
  NameLabel,
  type Dispatch,
  Failure,
  useAction,
} from './controls'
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
import { useChatRooms } from './useChatRooms'
import {
  destination,
  draftKey,
  draftIndicators,
  draftProblem,
  confirmDraftVersions,
  draftBlocker,
  resumeDraft,
  updateDraft,
  hasDraft,
  pickRecipient,
  clearSubmitted,
  forgetChat,
  type Draft,
  type Address,
  reconcileAddress,
} from './drafts'
import {
  sidebarProjects,
  prunePreferences,
  defaultLead,
  projectFor,
  projectMembers,
  threadGroups,
} from './workspace-view'

function stored(key: string) {
  if (!window.room.mobile) {
    try {
      return JSON.parse(localStorage.getItem(key) ?? 'null') as unknown
    } catch {
      return null
    }
  }
}

function usePins(preference: string) {
  const [pins, setPins] = useState(() => {
    const value = stored(preference)
    return new Set<string>(
      Array.isArray(value) ? value.filter((key) => typeof key === 'string') : [],
    )
  })
  const toggle = useCallback((key: string) => {
    setPins((old) =>
      old.has(key) ? new Set([...old].filter((id) => id !== key)) : new Set([key, ...old]),
    )
  }, [])
  useLayoutEffect(() => {
    if (!window.room.mobile) localStorage.setItem(preference, JSON.stringify([...pins]))
  }, [pins, preference])
  return [pins, toggle, setPins] as const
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
  const { state: phone, setState: setPhone, online } = usePairing()
  const mobile = !!window.room.mobile
  const members = useMemo(() => snapshot.members.filter((m) => !m.archived), [snapshot.members])
  const memberNames = useMemo(() => {
    const labels = members.map((m) => ({ id: m.id, label: m.name }))
    return { narrow: compactDistinct(labels), wide: compactDistinct(labels, 34) }
  }, [members])
  // Selecting the same room again must also reveal it after a fold or a search.
  const [selection, setSelection] = useState(() => ({
    id: mobile ? '' : (localStorage.getItem('lastRoom') ?? ''),
  }))
  const { rooms, sources, start, drafts, addresses, draftRooms, slots, setCompose, focusMember } =
    useChatRooms(snapshot, members, selection.id)
  const [memory, setRememberedThread] = useState<Record<string, string>>(() => {
    const value = stored('rememberedThread')
    return value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([, id]) => typeof id === 'string'))
      : {}
  })
  const [transientOpen, setTransientOpen] = useState<string>()
  const [pins, togglePin, setPins] = usePins('pinnedProjects')
  const [chatPins, toggleChatPin, setChatPins] = usePins('pinnedChats')
  const [storedExpanded, setPinnedExpanded] = useState(() => {
    const value = stored('expandedProjects')
    return new Set<string>(Array.isArray(value) ? value.filter((k) => typeof k === 'string') : [])
  })
  const { expandedProjects: pinnedExpanded, rememberedThread } = useMemo(
    () => prunePreferences(rooms, storedExpanded, memory),
    [rooms, storedExpanded, memory],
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
    if (!open) setTransientOpen((old) => (old === key ? undefined : old))
    setPinnedExpanded((old) => {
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
  const [removing, setRemoving] = useState<RemovalTarget & { done?: () => void }>()
  const settingsOpener = useRef<HTMLElement | null>(null)
  const settings = !mobile && popup && popup !== 'group' ? popup : undefined
  const dismissPopup = useCallback(() => setPopup(undefined), [])
  const { run, pending, error } = useAction()
  const [scanResult, setScanResult] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const [sent, setSent] = useState<Record<string, number>>({})
  const [permissions, setPermissions] = useState<PermissionMemory>(() => new Map())
  const input = useRef<HTMLTextAreaElement>(null)
  const focusEntry = useRef<(entryId: string, details?: boolean, passage?: Passage) => void>(null)
  const questions = Object.values(live).some((item) => item.userInput) ? live : undefined
  const grouped = useMemo(
    () => threadGroups(rooms, snapshot.entries, snapshot.members, questions),
    [rooms, snapshot.entries, snapshot.members, questions],
  )
  const room =
    rooms.find((r) => r.id === selection.id) ??
    rooms.find(isCoordinator) ??
    (mobile ? rooms.find((r) => r.id === r.projectKey) : undefined) ??
    rooms[0]
  const source = sources.get(selection.id)
  const savedRoom = source ?? room
  const savedId = source?.id ?? selection.id
  const selectedKey =
    room && !isCoordinator(room) && room.id === selection.id ? projectKey(room) : undefined
  const initialSelection = useRef(selection)
  useLayoutEffect(() => {
    if (mobile) return
    if (savedId) localStorage.setItem('lastRoom', savedId)
    else localStorage.removeItem('lastRoom')
    setTransientOpen(selection === initialSelection.current ? undefined : selectedKey)
    if (!selectedKey) return
    setRememberedThread((old) =>
      old[selectedKey] === savedId ? old : { ...old, [selectedKey]: savedId },
    )
  }, [selection, selectedKey, savedId, mobile])
  const master = room && isCoordinator(room)
  const [projectError, setProjectError] = useState('')
  const retryProject = useRef<() => void>(null)
  const address = (!master && room ? addresses[room.id] : undefined) ?? defaultAddress
  const focus = address.focus
  const inspector = useInspector(room, focus, savedRoom?.id)
  const { tabs, navigation } = inspector
  const watchingChanges = tabs?.expanded && tabs.active === 'changes'
  const watched = savedRoom?.project && !watchingChanges ? savedRoom.id : undefined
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
  const returnPerson =
    back?.address.focus && snapshot.members.find((m) => m.id === back.address.focus)
  const returnName = returnPerson ? (previous?.room.title ?? returnPerson.name) : previous?.title
  const team = useMemo(() => projectMembers(members, room), [members, room])
  const lead = members.find((m) => m.id === room?.leadId && (!master || canDelegate(m)))
  const entries = useMemo(
    () => snapshot.entries.filter((e) => e.roomId === room?.id),
    [snapshot.entries, room?.id],
  )
  const roomRuns = useMemo(
    () =>
      entries
        .filter((e) => e.status === 'running' || e.status === 'stopping' || suspended(e, entries))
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
      tabs?.expanded && room?.project
        ? snapshot.entries.filter((e) => e.project?.root === room?.project?.root && e.startedAt)
        : undefined,
    [tabs?.expanded, snapshot.entries, room?.project?.root],
  )
  const latestWrite = projectRuns?.find(
    (e) => e.status === 'running' || e.status === 'stopping' || suspended(e, entries),
  )
  const lastEdit =
    latestWrite &&
    live[latestWrite.id]?.steps?.findLast(
      (step) => step.state !== 'running' && ['edit', 'move', 'delete'].includes(step.kind),
    )
  const target = room && destination(room, address)
  const key = target?.key ?? ''
  const marks = useMemo(() => draftIndicators(slots, key), [slots, key])
  const draft = drafts[key] ?? emptyDraft
  const to = master ? lead : snapshot.members.find((m) => m.id === target?.id)
  const mentioned = useMemo(() => mentionedMembers(draft, team), [draft, team])
  const recipients = useMemo(() => (mentioned.length ? mentioned : to ? [to] : []), [mentioned, to])
  // The private draft stays put until it is sent. The displayed permissions
  // always belong to the conversation that will receive this message.
  const toGroup = !!room?.dmMemberId && mentioned.some((m) => m.id !== room.dmMemberId)
  const group = !!room?.participants && (!focus || toGroup)
  const owner =
    room && (group || mentioned.some((m) => m.id !== to?.id))
      ? team.find((m) => m.id === projectLeadId(room))
      : undefined
  const permissionKey = room && toGroup ? draftKey(room.id, 'group') : key
  const permissionMenu = useMemo(
    () => (mobile ? [] : permissionRows(permissionKey, recipients, undefined, permissions)),
    [mobile, permissionKey, recipients, permissions],
  )
  const permission = permissionMenu[0]
  const userInput =
    questions && room && !source && !toGroup
      ? pendingUserInput(entries, room, recipients, questions, permission?.override?.id)
      : undefined
  const activeMode =
    userInput?.approval && permission
      ? { id: userInput.approval, label: approvalLabel(permission.provider, userInput.approval) }
      : undefined
  const replyProblem =
    userInput && draft.quote
      ? '请先移除引用，再直接回复上方提问。'
      : userInput?.approvalChanged
        ? '请在上方答复提问，或将执行权限切回' +
          (activeMode ? '「' + activeMode.label + '」' : '原设置') + '。'
        : undefined
  const problem =
    room && (group || target?.id || draft.mentions?.length) && (!master || lead)
      ? draftProblem(draft, room, to, team, !!focus)
      : undefined
  const readingKey = room ? draftKey(room.id, focus ?? '') : ''
  const person = snapshot.members.find((m) => m.id === (room?.dmMemberId ?? focus))
  const active = roomRuns.filter(
    ({ entry }) => !entry.batchId || !roomRuns.some((r) => r.entry.id === entry.batchId),
  )
  const projects = useMemo(() => {
    const list = sidebarProjects(grouped, members, '', marks)
    if (!pins.size) return list
    const index = new Map(list.map((g) => [g.key, g]))
    return [
      ...[...pins].flatMap((key) => index.get(key) ?? []),
      ...list.filter((g) => !pins.has(g.key)),
    ]
  }, [grouped, members, marks, pins])
  const settingsGroups = useMemo(
    () =>
      settings && sources.size
        ? threadGroups(snapshot.rooms, snapshot.entries, snapshot.members)
        : grouped,
    [settings, sources, snapshot, grouped],
  )
  useLayoutEffect(() => {
    if (mobile || !pins.size) return
    const active = projects.filter((g) => pins.has(g.key))
    if (active.length !== pins.size) setPins(new Set(active.map((g) => g.key)))
  }, [mobile, pins, projects])
  const byRoom = useMemo(() => {
    const index = new Map<string, (typeof projects)[number]>()
    for (const group of projects) for (const t of group.threads) index.set(t.room.id, group)
    return index
  }, [projects])
  const current = room && byRoom.get(room.id)
  const label = mobile ? room?.name : current?.label
  const qualifier = current?.threads.find((t) => t.room === room)?.qualifier
  const heading = master
    ? room.name
    : current && !current.showThreads
      ? current.label
      : thread?.title || room?.name || 'wim'
  const contactTitle = person && room?.title
  const scope = (room?.coordinated ?? []).flatMap((id) => {
    const group = byRoom.get(id)
    return group ? [group.label] : []
  })
  const branch =
    room?.project && room.project.kind !== 'folder'
      ? room.project.branch || room.project.head.slice(0, 7)
      : ''
  const allProjects = master && room.id === DEFAULT_COORDINATOR_ID
  const delegated = scope.length ? '可委托 ' + scope.join('、') : '未选择委托项目'
  const subtitle = master
    ? !lead
      ? '未指定角色'
      : lead.name +
        ' · ' +
        (allProjects
          ? '可查阅全部项目'
          : scope.length
            ? scope.slice(0, 2).join('、') + (scope.length > 2 ? ' 等' : '')
            : '未选项目')
    : [
        person || label !== heading ? label : undefined,
        contactTitle && person?.name,
        person && title !== label && title,
        qualifier,
        branch,
      ]
        .filter(Boolean)
        .join(' · ')
  const waits = useMemo(
    () =>
      entries.some((e) => e.status === 'queued')
        ? queuedBlockers(snapshot.entries, snapshot.members, snapshot.readOnlyDrivers)
        : undefined,
    [entries, snapshot.entries, snapshot.members, snapshot.readOnlyDrivers],
  )
  const blocker = useMemo(
    () =>
      room && to
        ? messageBlocker(
            snapshot.entries,
            members,
            room,
            to,
            mentioned,
            snapshot.readOnlyDrivers,
            draft.allowWrite,
          )
        : undefined,
    [snapshot.entries, members, room, to, mentioned, snapshot.readOnlyDrivers, draft.allowWrite],
  )
  const directoryBlocked =
    !!projectError && !!room?.project && recipients.some((member) => !!messageProject(member, room))
  const quoteSource = draft.quote && entries.find((e) => e.id === draft.quote!.entryId)
  const firstWaiting = snapshot.entries.find(
    (e) =>
      e.roomId !== room?.id &&
      e.status === 'running' &&
      (live[e.id]?.permission || live[e.id]?.userInput),
  )
  const waitingName =
    firstWaiting &&
    (byRoom.get(firstWaiting.roomId)?.label ??
      rooms.find((r) => r.id === firstWaiting.roomId)?.name ??
      '其他聊天')
  const waitingMember =
    firstWaiting &&
    (firstWaiting.actor?.name || snapshot.members.find((m) => m.id === firstWaiting.memberId)?.name)
  const waitingSource = [waitingName, waitingMember].filter(Boolean).join(' · ')
  const waitingAction = firstWaiting && live[firstWaiting.id]?.permission ? ' 请求授权' : ' 待回复'
  const waitingLabel = waitingSource + waitingAction
  const deliveries = useMemo(() => {
    const byId = new Map(snapshot.entries.map((e) => [e.id, e]))
    return snapshot.entries.flatMap((e) => {
      const root = e.rootId && byId.get(e.rootId)
      if (!root || root.roomId === e.roomId) return []
      const active = e.status === 'running' ? live[e.id] : undefined
      const status = active?.permission ? 'permission' : active?.userInput ? 'userInput' : e.status
      return [{ masterRoomId: root.roomId, status }]
    })
  }, [snapshot.entries, live])
  const { permissionRooms, permissionTargets } = useMemo(() => {
    const permissionRooms = new Set<string>()
    const permissionTargets = new Set<string>()
    for (const e of snapshot.entries)
      if (live[e.id]?.permission) {
        permissionRooms.add(e.roomId)
        permissionTargets.add(draftKey(e.roomId, ''))
      }
    return { permissionRooms, permissionTargets }
  }, [snapshot.entries, live])
  const activity = useMemo(
    () =>
      assistantActivity(
        grouped.flatMap((group) => group.threads).filter((t) => isCoordinator(t.room)),
        deliveries,
        permissionRooms,
      ),
    [grouped, deliveries, permissionRooms],
  )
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
      onClick={() => {
        restoreToggle.current = !mobile
        setCollapsed(!collapsed)
      }}
    >
      {!mobile ? <PanelLeft size={18} /> : collapsed ? <UsersRound size={22} /> : <X size={20} />}
    </button>
  )
  const leadPicker =
    !mobile &&
    !master &&
    !person &&
    room &&
    (members.length > 1 || (!lead && members.length > 0)) ? (
      <LeadPicker
        key={room.id}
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
    const existing =
      rooms.find((r) => r.id === rememberedThread[repo.root] && r.project?.root === repo.root) ??
      projectFor(rooms, repo, snapshot.entries)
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
    void run(async () => {
      await openProject()
    })
  }

  function newThread(room: Room | undefined) {
    if (!room || isCoordinator(room)) return
    // Focus the new composer before a later shortcut can move focus elsewhere.
    flushSync(() => {
      select(start(room))
      expand(projectKey(room), true)
    })
    input.current?.focus()
  }

  const dispatchChat: Dispatch = async (command) => {
    if (command.type !== 'chat' && command.type !== 'setChat') return dispatch(command)
    if (source) return dispatch({ ...command, roomId: source.id, newChatId: command.roomId })
    if (!mobile && room?.kind === 'dm' && (command.type === 'setChat' || toGroup)) {
      if (command.type === 'chat' && command.quote) throw Error('请先移除单聊引用，再发起群聊')
      const newChatId = crypto.randomUUID()
      const result = await dispatch(
        command.type === 'setChat'
          ? { ...command, newChatId, version: 1 }
          : { ...command, newChatId, chatVersion: 1 },
      )
      select(newChatId)
      return result
    }
    return dispatch(command)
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
    settings: () => {
      if (!mobile) setPopup('preferences')
    },
    compose: focusInput,
    newProject: () => setPopup('project'),
    newThread: () => newThread(room),
    openProject: enterProject,
  })

  const select = useCallback(
    (id: string) => {
      setBack(undefined)
      if (mobile) setCollapsed(true)
      setSelection({ id })
    },
    [mobile],
  )

  const locate = useCallback(
    (roomId: string, entryId: string, details = false, passage?: Passage) => {
      const target = rooms.find((r) => r.id === roomId)
      if (!room || !target) return
      const crossing = roomId !== room.id || !entries.some((e) => e.id === entryId)
      if (crossing) {
        const source = snapshot.entries.find((e) => e.roomId === roomId && e.id === entryId)
        if (!source) return
        flushSync(() => {
          if (!isCoordinator(target)) focusMember(target)
          select(roomId)
          setBack({ room, address })
        })
      }
      focusEntry.current?.(entryId, details, passage)
    },
    [rooms, room, snapshot.entries, snapshot.members, entries, focusMember, select, address],
  )

  const chatReference = useCallback(
    (source: ChatSource) => {
      const row = snapshot.entries.find((e) => e.id === source.entryId)
      if (!row || row.version < source.version) return
      const target = threadFor(row.roomId)
      if (!target || isCoordinator(target.room)) return
      const { part, start, end } = source
      if (part === 'result' && (row.status !== 'done' || row.version !== source.version)) return
      const text = part === 'quote' ? row.quote?.text : row[part]
      if (!text || start < 0 || end > text.length || start >= end) return
      const label = room?.id === row.roomId ? '当前聊天' : target.title
      const snippet = text.slice(Math.max(0, start - 24), Math.min(start + 100, end + 40))
      const speaker =
        part === 'quote'
          ? '引用'
          : part === 'text'
            ? (row.sender?.name ?? '我')
            : authorName(
                snapshot.members.find((m) => m.id === row.memberId)!,
                row,
              )
      return {
        title: master ? target.room.name + ' · ' + label : label,
        excerpt:
          speaker +
          ' · ' +
          (part === 'result' ? visibleReply(snippet) : snippet).replace(/\s+/gu, ' ').trim(),
        open() {
          const segment = text.slice(start, end)
          locate(row.roomId, row.id, false, {
            part,
            text: part === 'result' ? visibleReply(segment) : segment,
          })
        },
      }
    },
    [snapshot.entries, snapshot.members, grouped, master, locate, room?.id, focus],
  )

  function goBack() {
    if (!previous || !back) return
    if (!isCoordinator(previous.room)) {
      setCompose((state) => ({
        ...state,
        addresses: {
          ...state.addresses,
          [previous.room.id]: reconcileAddress(
            back.room,
            previous.room,
            members,
            state.drafts,
            back.address,
          ),
        },
      }))
    }
    select(previous.room.id)
  }

  const changeDraft = useCallback(
    (next: Draft) => {
      if (!room) return
      setCompose((state) => updateDraft(state, room, key, to, next), key)
    },
    [key, room, to, setCompose],
  )

  const quoteReply = useCallback(
    (quote: Quotation) => {
      if (!room) return
      setCompose(
        (state) =>
          updateDraft(state, room, key, to, {
            ...(state.drafts[key] ?? emptyDraft),
            quote,
          }),
        key,
      )
      focusInput()
    },
    [room, key, to, setCompose, focusInput],
  )

  function pick(member: Member) {
    if (!room) return
    if (!source && room.kind === 'dm' && member.id !== room.dmMemberId) {
      if (mobile) {
        const target = rooms.find((r) => r.kind === 'dm' && r.dmMemberId === member.id)
        if (target) select(target.id)
        return
      }
      void run(async () => {
        const existing = rooms.find(
          (r) => r.dmMemberId === member.id && projectKey(r) === projectKey(room),
        )
        select(
          existing?.id ??
            (await dispatch({
              type: 'createRoom',
              fromRoomId: room.id,
              memberId: member.id,
              dm: true,
              path: room.project?.root,
              name: room.name,
            })),
        )
      })
      return
    }
    setCompose((state) => pickRecipient(state, room, member))
    if (
      !source &&
      room.chatVersion &&
      !room.participants &&
      !mobile &&
      !focus &&
      member.id !== (room.dmMemberId ?? room.leadId)
    )
      void run(async () => {
        await dispatch({
          type: 'setChat',
          roomId: room.id,
          memberId: member.id,
          version: room.chatVersion,
        })
      })
  }

  function resume(id: string, next: Draft, contact = false) {
    const member = members.find((m) => m.id === id)
    if (!room || !member || (master && member !== lead)) return
    setCompose((state) => resumeDraft(state, room, member, next, contact))
    focusInput()
  }

  // Text edits do not change sidebar navigation or its draft indicators.
  const sidebar = useMemo(
    () =>
      !collapsed && (
        <Sidebar
          search={search}
          toggle={toggle}
          activity={activity}
          rooms={rooms}
          sources={sources}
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
          open={(page) => {
            if (
              (page === 'project' || (typeof page === 'object' && 'projectRoomId' in page)) &&
              document.activeElement instanceof HTMLButtonElement
            )
              settingsOpener.current = document.activeElement
            setPopup(page)
          }}
          select={(id, member) => {
            const thread = threadFor(id)
            if (!thread) return
            if (member) {
              const dm = rooms.find(
                (r) =>
                  r.kind === 'dm' &&
                  r.dmMemberId === member.id &&
                  projectKey(r) === projectKey(thread.room),
              )
              if (dm) {
                select(dm.id)
                return
              }
              if (!mobile) {
                const origin = sources.get(id) ?? thread.room
                void run(async () => {
                  const created = await dispatch({
                    type: 'createRoom',
                    name: origin.name,
                    fromRoomId: origin.id,
                    path: origin.project?.root,
                    memberId: member.id,
                    dm: true,
                  })
                  select(created)
                })
                return
              }
            }
            flushSync(() => {
              if (mobile && member) {
                const target = thread.room
                if (target.participants) {
                  // With private contacts hidden, a member tap binds an explicit @
                  // in this draft and never redirects a subsequent group message.
                  const slot = draftKey(id, '')
                  const lead = team.find((m) => m.id === target.leadId)
                  setCompose((state) => {
                    const current = state.drafts[slot] ?? emptyDraft
                    const { text, mentions } = insertMention(current, { start: 0, end: 0 }, member)
                    return updateDraft(state, target, slot, lead, { ...current, text, mentions })
                  }, slot)
                } else setCompose((state) => pickRecipient(state, target, member))
              } else if (!isCoordinator(thread.room)) focusMember(thread.room, member)
              select(id)
            })
            const inbox = thread.main
            if (inbox?.needsReply) focusEntry.current?.(inbox.needsReply)
            else input.current?.focus({ preventScroll: true })
          }}
        />
      ),
    [
      collapsed,
      activity,
      snapshot,
      grouped,
      projects,
      marks,
      draftRooms,
      selection,
      focus,
      pinnedExpanded,
      pins,
      togglePin,
      chatPins,
      toggleChatPin,
      transientOpen,
      permissionRooms,
      permissionTargets,
      rememberedThread,
      room,
      team,
      busyMembers,
      phone,
      dispatch,
      select,
      focusMember,
    ],
  )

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
            data-starter={(!!team.length && !entries.length) || undefined}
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
                    {(previous.room.kind || returnPerson) && (
                      <span className="truncate">返回 {returnName}</span>
                    )}
                  </button>
                )}
                <div className="headline" hidden={!room}>
                  <div className="title-row">
                    <h1 className="truncate" title={contactTitle ?? person?.name ?? heading}>
                      {person
                        ? (contactTitle ?? memberNames.wide.get(person.id) ?? person.name)
                        : heading}
                    </h1>
                    {!master && !person && !mobile && room && (entries.length > 0 || title) && (
                      <button
                        className="icon rename"
                        title="重命名聊天"
                        aria-label="重命名聊天"
                        onClick={() => setRenaming({ room, name: thread?.title ?? heading })}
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
                    <small
                      className={'truncate' + (branch ? ' branch' : '')}
                      title={master && lead ? [subtitle, delegated].join('\n') : subtitle}
                    >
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
                  {!source && room.kind === 'chat' && leadPicker}
                  {!master && !focus && team.length > 1 && (
                    <ChatTrigger room={room} members={team} open={() => setPopup('group')} />
                  )}
                  {master && (
                    <button
                      className="scope-trigger"
                      title={room.name + '设置'}
                      aria-label={room.name + '设置'}
                      onClick={() => setPopup('settings')}
                    >
                      <Sliders size={18} />
                      <span>助理设置</span>
                    </button>
                  )}
                </div>
              )}
              {!mobile && collapsed && (
                <button
                  className="icon"
                  title="设置"
                  aria-label="设置"
                  onClick={() => setPopup('preferences')}
                >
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
            {firstWaiting && waitingName && (
              <button
                className="waiting"
                title={waitingLabel}
                aria-label={waitingLabel}
                onClick={() => locate(firstWaiting.roomId, firstWaiting.id)}
              >
                <span className="pending-permission">
                  <span className="truncate">{waitingName}</span>
                  {waitingMember && (
                    <>
                      {' '}
                      · <span className="truncate">{waitingMember}</span>
                    </>
                  )}
                  <span>{waitingAction}</span>
                </span>
              </button>
            )}
            {scanError && (
              <button className="waiting" onClick={scan} disabled={pending} aria-label="重试扫描">
                <span>{scanError}</span> · 重试扫描
              </button>
            )}
            <Failure error={error} />
            {projectError && (
              <p className="failure" role="alert">
                {projectError}
                <button className="confirm-version" onClick={() => retryProject.current?.()}>
                  重试
                </button>
              </p>
            )}
            {room && master && team.length > 0 && !lead && !entries.length && !hasDraft(draft) ? (
              <div className="setup">
                {team.some(canDelegate) ? (
                  <button
                    className="btn primary"
                    onClick={() => setPopup('settings')}
                    title={'为' + room.name + '选择角色'}
                    aria-label={'为' + room.name + '选择角色'}
                  >
                    <NameLabel prefix="为" name={room.name} suffix="选择角色" />
                  </button>
                ) : (
                  <>
                    <Avatar member={team[0]!} />
                    <h2>在项目中使用 {team[0]!.description || team[0]!.name}</h2>
                    <div className="action-row">
                      <button className="btn primary" onClick={enterProject}>
                        选择项目文件夹
                      </button>
                      <button className="btn secondary" onClick={() => setPopup('lead')}>
                        接入供应商
                      </button>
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
                    {!scanError && (
                      <button className="btn primary" onClick={scan} disabled={pending}>
                        <RefreshCw size={15} />
                        {pending ? '扫描中…' : '重新扫描'}
                      </button>
                    )}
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
                      waits={waits}
                      locate={locate}
                      places={places}
                      room={room}
                      entries={entries}
                      members={snapshot.members}
                      live={live}
                      onQuote={quoteReply}
                      onEdit={
                        hasDraft(draft)
                          ? undefined
                          : (entry) => {
                              resume(entry.memberId, {
                                text: entry.text,
                                quote: entry.quote,
                              })
                            }
                      }
                      dispatch={dispatch}
                      sent={sent[readingKey] ?? 0}
                    />
                  </ChatNavigation.Provider>
                </FileNavigation.Provider>
                {person?.archived && !hasDraft(draft) ? (
                  <div className="archived-contact">角色已归档</div>
                ) : (
                  <Composer
                    key={'composer-' + key}
                    room={room}
                    projectRoomId={savedRoom?.id}
                    input={input}
                    members={team}
                    draft={draft}
                    userInput={userInput?.request}
                    quoteSource={quoteSource}
                    onDirectoryError={
                      watched && window.room.refresh ? () => retryProject.current?.() : undefined
                    }
                    directoryBlocked={!userInput && directoryBlocked}
                    removeQuote={() => changeDraft({ ...draft, quote: undefined })}
                    onOpen={
                      !master && !mobile && collapsed && !room.project ? enterProject : undefined
                    }
                    onSettings={() => setPopup('settings')}
                    recipient={to}
                    mentioned={mentioned.length === 1 ? mentioned[0] : undefined}
                    groupOwner={owner}
                    permissions={
                      activeMode && permission && !permission.override
                        ? [{ ...permission, override: activeMode }]
                        : permissionMenu
                    }
                    onPermission={(row, option) =>
                      setPermissions((previous) => rememberPermission(previous, row, option))
                    }
                    contact={!!focus}
                    toGroup={toGroup}
                    problem={problem || replyProblem}
                    onConfirm={
                      problem && !draftBlocker(draft, room, to, team, !!focus)
                        ? () => changeDraft(confirmDraftVersions(draft, room, to, team, !!focus))
                        : undefined
                    }
                    onChange={changeDraft}
                    onPick={pick}
                    active={active}
                    blocker={blocker}
                    dispatch={dispatchChat}
                    onSent={(toGroup, stillHere) => {
                      const cleared = setCompose((state) =>
                        clearSubmitted(state, room, address, draft),
                      )
                      if (toGroup)
                        setPermissions(
                          (previous) =>
                            new Map(
                              [...previous].filter(([k]) => !k.startsWith(permissionKey + '\0')),
                            ),
                        )
                      if (!cleared || !stillHere) return false
                      if (toGroup) {
                        const groupKey = draftKey(room.id, '')
                        const prior = places.get(groupKey)
                        if (prior) places.set(groupKey, { ...prior, top: undefined })
                        focusMember(room)
                      } else
                        setSent((old) => ({ ...old, [readingKey]: (old[readingKey] ?? 0) + 1 }))
                      return true
                    }}
                  />
                )}
              </>
            ) : (
              <div className="launch">
                {mobile ? (
                  <p className="hint">请在电脑端创建项目</p>
                ) : (
                  <div className="row">
                    <button className="btn secondary" onClick={() => setPopup('newAssistant')}>
                      创建助理
                    </button>
                    <button className="btn primary" onClick={() => setPopup('project')}>
                      创建第一个项目
                    </button>
                  </div>
                )}
              </div>
            )}
          </main>
          {room && tabs && (
            <Inspector
              key={inspector.key}
              state={inspector}
              room={savedRoom!}
              dispatch={dispatch}
              completed={(projectRuns?.length ?? 0) - Number(!!latestWrite)}
              lastEdit={lastEdit}
            />
          )}
          {popup === 'group' && room && !master && (
            <ChatMembers
              room={room}
              current={to}
              members={team}
              close={dismissPopup}
              dispatch={dispatchChat}
              saved={(member) => {
                if (room.kind !== 'dm') setCompose((state) => pickRecipient(state, room, member))
                dismissPopup()
                requestAnimationFrame(() => input.current?.focus())
              }}
            />
          )}
          {renaming && (
            <RenameChatDialog
              target={renaming}
              dispatch={dispatch}
              close={() => setRenaming(undefined)}
            />
          )}
        </div>
      </Activity>
      {removing && (
        <RemovalDialog
          target={removing}
          snapshot={snapshot}
          dispatch={dispatch}
          close={() => setRemoving(undefined)}
          removed={(ids, removed) => {
            const { room: target, project } = removing
            const forgotten = (key: string) => ids.has(key.split('\0', 1)[0]!)
            setChatPins((old) => new Set([...old].filter((key) => !forgotten(key))))
            for (const key of places.keys()) if (forgotten(key)) places.delete(key)
            setPermissions(
              (old) =>
                new Map(
                  [...old].filter(([key]) => !forgotten(key.slice(0, key.lastIndexOf('\0')))),
                ),
            )
            setCompose((state) => forgetChat(state, ids, removed))
            if (ids.has(room?.id ?? '')) {
              const sibling = !project
                ? byRoom
                    .get(target.id)
                    ?.threads.find((t) => t.room.id !== target.id && t.room.kind !== 'dm')?.room
                : undefined
              const onlyDM = byRoom
                .get(target.id)
                ?.threads.find((t) => t.room.id !== target.id)?.room
              const next = project
                ? (rooms.find(isCoordinator) ?? rooms.find((r) => !ids.has(r.id)))
                : (sibling ?? (onlyDM ? (rooms.find(isCoordinator) ?? onlyDM) : target))
              select(next?.id ?? '')
            }
            setRemoving(undefined)
            removing.done?.()
          }}
        />
      )}
      {settings && (
        <Settings
          launch={settings}
          room={savedRoom}
          snapshot={snapshot}
          members={members}
          grouped={settingsGroups}
          projects={
            settingsGroups === grouped
              ? projects
              : sidebarProjects(settingsGroups, members, '', marks)
          }
          remembered={rememberedThread}
          phone={phone}
          setPhone={setPhone}
          catalog={catalog}
          scan={scan}
          scanning={pending}
          result={scanError || scanResult}
          openProject={() => openProject({ stay: true })}
          removeChat={(room, name, done) => setRemoving({ room, name, done })}
          dispatch={dispatch}
          close={() => {
            const trigger = settingsOpener.current
            settingsOpener.current = null
            flushSync(dismissPopup)
            const target = trigger?.isConnected ? trigger : input.current
            target?.focus({ preventScroll: true })
          }}
          created={(id) => {
            settingsOpener.current = null
            flushSync(() => {
              select(id)
              dismissPopup()
            })
            input.current?.focus({ preventScroll: true })
          }}
          removed={(id) => {
            const prefix = draftKey(id, '')
            setChatPins((old) => new Set([...old].filter((key) => !key.startsWith(prefix))))
            for (const key of places.keys()) if (key.startsWith(prefix)) places.delete(key)
            if (selection.id === id || room?.id === id) {
              const next =
                rooms.find((r) => r.id !== id && isCoordinator(r)) ?? rooms.find((r) => r.id !== id)
              select(next?.id ?? '')
            }
          }}
        />
      )}
    </MemberNames>
  )
}

function LeadPicker({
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
  configure: () => void
  members: Member[]
  dispatch: Dispatch
}) {
  const { pending, run, error } = useAction()
  const short = useMemberName()
  const [nextLead, setNextLead] = useState<Member | null>()
  const role = '项目负责人'
  return (
    <>
      <label
        className="lead-picker"
        title={lead ? '更换' + role + ' · ' + lead.name : '指定' + role}
      >
        <span>{lead ? role : '手动选择成员'}</span>
        {lead && (
          <strong className="truncate" aria-label={lead.name}>
            {short(lead)}
          </strong>
        )}
        <ChevronDown size={12} />
        <select
          aria-label={role}
          disabled={pending}
          value={lead?.id ?? ''}
          onChange={(e) => {
            const memberId = e.target.value
            if (memberId === ':settings') return configure()
            if (!memberId && room.leadId && affectedWaits(entries, [room]) > 0) {
              setNextLead(null)
              return
            }
            const candidate = members.find((m) => m.id === memberId)
            if (
              entries.some((e) => e.roomId === room.id) &&
              candidate &&
              candidate.id !== room.leadId
            ) {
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
