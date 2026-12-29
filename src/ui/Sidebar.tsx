import { useCallback, useContext, type ReactNode, type RefObject, useState, useLayoutEffect, useMemo, useRef } from 'react'
import {
  ChevronRight, ChevronDown, CircleX, SquarePen, LoaderCircle, Clock3, Square, FolderOpen,
  MessageCircleQuestion, ShieldAlert, CircleAlert, MessagesSquare, MessageSquare, Search, Ellipsis, Plus, Companion, Gear, Link2,
} from './icons'
import { isCoordinator, labelsFor, teamIds } from '../app/public'
import type { Member, PhoneState, Room } from '../app/public'
import { useMemberName, MemberNames, Avatar, Mark, Failure, useAction } from './controls'
import { draftKey, type draftIndicators } from './drafts'
import { PairTrigger } from './PairDialog'
import { ProjectMenu } from './ProjectMenu'
import {
  compactHistory, ongoingStatus, type RunningStatus, type SearchPosition, reconcileSearch,
  type ChatActivity, type threadGroups, sidebarProjects, searchTargets, preferredThread, memberSubtitle,
} from './workspace-view'

export type Popup =
  'group' | 'pair' | 'project' | 'member' | 'lead' | 'rename' | 'settings' | 'preferences' | 'newAssistant' | Member | { projectRoomId: string }

function DraftDot() {
  return <span className="draft-dot" role="img" aria-label="有未发草稿" title="有未发草稿" />
}

function Activity({ threads, permission, linked, draft }: {
  threads: ChatActivity[]; permission: boolean; linked?: string; draft?: boolean
}) {
  const warning = permission ? '待授权'
    : threads.some(t => t.needsReply) ? '待回复' : threads.some(t => t.needsCheck) ? '待核对' : ''
  if (warning) {
    const Icon = warning==='待授权' ? ShieldAlert : warning==='待核对' ? CircleAlert : MessageCircleQuestion
    return <Icon className="needs-reply" size={15} role="img" aria-label={warning}>
      <title>{warning}</title>
    </Icon>
  }
  const status = threads.reduce<RunningStatus | undefined>((state, t) => ongoingStatus(state,t.active),undefined)
  if (status === 'queued') return <Clock3 size={14} role="img" aria-label="排队中"><title>排队中</title></Clock3>
  if (status === 'stopping') return <Square size={11} role="img" aria-label="正在停止"><title>正在停止</title></Square>
  if (status === 'running') return <LoaderCircle size={14} className="spin" role="img" aria-label="运行中"><title>运行中</title></LoaderCircle>
  const label = '由' + linked + '协调'
  return <>
    {linked && <Link2 size={14} className="linked" role="img" aria-label={label}>
      <title>{label}</title>
    </Link2>}
    {draft && <DraftDot />}
  </>
}

function MobileMembers({ room, team, busy, select, hasDrafts }: {
  hasDrafts: boolean
  room?: Room; team: Member[]; busy: Set<string>; select: (id: string, member?: Member) => void
}) {
  const short = useMemberName()
  const [all, setAll] = useState(false)
  const [confirm, ask] = useState(false)
  const disconnect = window.room.disconnect
  const contacts = window.room.includeContacts
  const participants = !contacts && room?.chat?.participants
  const people = participants ? team.filter(m => participants.includes(m.id)) : team
  const ids = room?.team && teamIds(room)
  if (confirm && disconnect)
    return <Disconnect hasDrafts={hasDrafts} cancel={() => ask(false)} disconnect={disconnect} />
  return <div className="sidebar-lists">
    <div className="section-title"><h2>{participants ? '点名群成员' : !contacts ? '收件人' : ids ? '项目成员' : '成员'}</h2></div>
    <nav aria-label="成员" className="members">
      {contacts && room && !isCoordinator(room) && <div className="member-line">
        <button onClick={() => select(room.id)}><FolderOpen size={20} />项目聊天</button>
      </div>}
      {people.filter(m => participants || all || !ids || ids.has(m.id)).map(m =>
        <div className="member-line" key={m.id}>
          <button aria-label={'@' + m.name} onClick={() => room && select(room.id, m)}>
            <Avatar member={m} />
            <span className="member-name">
              <span className="truncate" title={m.name}>{short(m)}</span>
              <small className="truncate">{room?.team?.find(a => a.memberId === m.id)?.duty || memberSubtitle(m, [], true)}</small>
            </span>
            {busy.has(m.id) && <span role="img" aria-label="正在工作" className="activity-dot" />}
            {room && <span className="lead-tag truncate">{labelsFor(room, m.id).filter(x => x === '项目负责人').join(' · ')}</span>}
            <ChevronRight size={15} />
          </button>
        </div>)}
      {!participants && ids && ids.size < people.length && <button className="show-others" onClick={() => setAll(!all)} aria-expanded={all}>
        {all ? '收起其他成员' : '其他成员'}<ChevronDown size={14} />
      </button>}
    </nav>
    {disconnect && <button className="disconnect" onClick={() => ask(true)}>断开连接</button>}
  </div>
}

function Disconnect({ hasDrafts, cancel, disconnect }: {
  hasDrafts: boolean; cancel: () => void; disconnect: () => Promise<void>
}) {
  const {pending, run, error} = useAction()
  return <div className="disconnect-confirm" role="group" aria-label="断开与电脑的连接">
    <h2>断开与电脑的连接？</h2>
    {hasDrafts && <p>这部手机上未发送的草稿会丢失。</p>}
    <Failure error={error} />
    <div className="action-row">
      <button className="btn secondary" autoFocus disabled={pending} onClick={cancel}>取消</button>
      <button className="btn danger" disabled={pending} onClick={() => void run(disconnect)}>
        {pending ? '断开中…' : '确认断开'}
      </button>
    </div>
  </div>
}

export function Sidebar({
  toggle, search, rooms, grouped, groups, marks, newThread, openProject, room, team, busy, phone,
  open, select, activity, focus, selection, rememberedThread,
  permissionRooms, permissionTargets, pinnedExpanded, transientOpen, expand,
}: {
  permissionRooms: Set<string>
  permissionTargets: Set<string>
  pinnedExpanded: Set<string>
  transientOpen?: string
  expand: (key: string, value: boolean) => void
  focus?: string
  selection: { id: string }
  rememberedThread: Record<string, string>
  toggle: ReactNode
  search: RefObject<HTMLInputElement | null>
  rooms: Room[]
  grouped: ReturnType<typeof threadGroups>
  groups: ReturnType<typeof sidebarProjects>
  marks: ReturnType<typeof draftIndicators>
  newThread: (room: Room) => void
  openProject: () => void
  room?: Room
  team: Member[]
  busy: Set<string>
  phone: PhoneState
  open: (popup: Popup) => void
  select: (id: string, member?: Member) => void
  activity: Map<string,string>
}) {
  const names = useContext(MemberNames).narrow
  const mobile = !!window.room.mobile
  const { draftRooms } = marks
  const [fullHistory, setFullHistory] = useState(() => new Set<string>())
  const [query, setQuery] = useState('')
  const assistants = useMemo(()=>rooms.filter(isCoordinator),[rooms])
  const owners = useMemo(()=>{
    const index = new Map<string,string[]>()
    for (const assistant of assistants) for (const id of assistant.coordinated ?? []) {
      const names = index.get(id) ?? []
      names.push(assistant.name)
      index.set(id,names)
    }
    return index
  },[assistants])
  const coordinated = [...owners.keys()]
  const assistantNames = new Set(assistants.map(r=>r.name))
  const assistantList = useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    assistantList.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  },[selection])
  const showMain = useCallback((candidate:Room) =>
    (candidate.id===room?.id && !focus) || marks.hasSlotDraft(candidate.id,'') || owners.has(candidate.id),
    [room?.id,focus,marks,owners])
  const term = query.trim()
  const [position, setPosition] = useState<SearchPosition>({ term: '', keys: [] })
  const live = useMemo(() => term
    ? searchTargets(sidebarProjects(grouped, team, term, marks.contacts), team, term, assistants, room, rememberedThread,
      term === position.term ? position.keys : [],showMain)
    : [], [grouped, team, term, assistants, room, rememberedThread, position.term, position.keys, marks,showMain])
  const { targets, activeKey, keys } = reconcileSearch(position, term, live)
  if (term !== position.term || keys.length !== position.keys.length ||
      keys.some((id, i) => id !== position.keys[i])) {
    setPosition({ term, keys, activeKey })
  }
  const selected = targets.findIndex(t => t.key === activeKey)
  const list = useRef<HTMLElement>(null)
  const composing = useRef(false)
  const project = room && !isCoordinator(room)
  const browsing = useRef(0)
  const restoreScroll = useRef(false)
  const [navigation, setNavigation] = useState(selection)
  const revealResult = useRef(false)
  useLayoutEffect(() => {
    if (selection === navigation) return
    setQuery('')
    // Reveal only after the selected project has been unfolded and search has closed.
    setNavigation(selection)
  }, [selection, navigation])
  const revealed = useRef<{ navigation: typeof navigation; focus: typeof focus }>(undefined)
  useLayoutEffect(() => {
    if (revealed.current?.navigation === navigation && revealed.current.focus === focus) return
    revealed.current = {navigation,focus}
    const selected = list.current?.querySelector('[aria-current]')
    if (term || !selected) return
    const group = selected.closest('.thread-group')!
    const toggle = group.querySelector('.history-toggle')
    const last = toggle?.getAttribute('aria-expanded') === 'true'
      ? group.querySelector('.thread[data-target=true]')
      : toggle ?? group.querySelector('.thread:last-child,.project-person:last-child')
    last?.scrollIntoView({ block: 'nearest' })
    group.querySelector('.project-row')?.scrollIntoView({ block: 'nearest' })
    selected.scrollIntoView({ block: 'nearest' })
  }, [navigation, focus])
  useLayoutEffect(() => {
    const nav = list.current
    if (!nav) return
    if (term && revealResult.current)
      nav.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
    if (!term && restoreScroll.current) nav.scrollTop = browsing.current
    revealResult.current = false
    restoreScroll.current = false
  }, [term, activeKey])
  function changeQuery(value: string) {
    const next = value.trim()
    if (!term && next) browsing.current = list.current?.scrollTop ?? 0
    if (term && !next) restoreScroll.current = true
    revealResult.current = !!next && next !== term
    setQuery(value)
  }
  function choose(target: Room, member?: Member) {
    setQuery('')
    select(target.id, member)
  }
  function activate(id?: string) {
    const target = live.find(t => t.key === id)
    if (!target || composing.current) return
    if (target.room) choose(target.room, target.member)
    else if (target.member) {
      changeQuery('')
      open(target.member)
    }
  }
  return <aside aria-label="项目与成员" role={mobile ? 'dialog' : undefined} aria-modal={mobile || undefined}>
    <div className="brand">
      {mobile && <><Mark /><strong>wim</strong></>}
      {toggle}
    </div>
    {mobile ? <MobileMembers room={room} team={team} busy={busy} select={select} hasDrafts={marks.hasDrafts} /> : <>
      <div className="sidebar-search" onClick={() => search.current?.focus()}>
        <Search size={16} />
        <input ref={search} type="search" aria-label="搜索助理、项目、聊天或成员" placeholder="搜索"
          autoComplete="off" spellCheck={false} value={query}
          aria-controls={term ? 'sidebar-results' : undefined}
          aria-activedescendant={targets[selected] ? 'result-' + selected : undefined}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onChange={e => changeQuery(e.target.value)}
          onKeyDown={e => {
            if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Escape') { e.preventDefault(); changeQuery('') }
            if (!targets.length) return
            if (e.key === 'Enter') { e.preventDefault(); activate(activeKey) }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const down = e.key === 'ArrowDown'
              const index = selected < 0 ? (down ? 0 : keys.length - 1)
                : (selected + (down ? 1 : -1) + keys.length) % keys.length
              revealResult.current = true
              setPosition({ ...position, activeKey: keys[index] })
            }
          }} />
        {query ? <button aria-label="清空搜索" onClick={() => changeQuery('')}><CircleX size={15} /></button>
          : <kbd aria-hidden="true">{navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K'}</kbd>}
      </div>
      {!term && <>
        <div className="section-title project-title assistant-title">
          <h2>助理</h2>
          <button type="button" className="icon" title="新建助理" aria-label="新建助理" onClick={()=>open('newAssistant')}>
            <Plus size={16} />
          </button>
        </div>
        <nav ref={assistantList} className="assistant-list" aria-label="助理">
          {assistants.map(assistant=>{
            const member = team.find(m=>m.id===assistant.leadId)
            const count = assistant.coordinated?.length ?? 0
            const state = activity.get(assistant.id)
            const status = state ?? (room !== assistant && marks.hasSlotDraft(assistant.id, assistant.leadId) ? '草稿'
              : room!==assistant && count ? count+' 个项目' : '')
            return <button key={assistant.id} className="master-link" aria-label={assistant.name} title="跨项目"
              aria-description={[member?.name,status].filter(Boolean).join(' · ')}
              aria-current={room === assistant || undefined} onClick={()=>choose(assistant)}>
              {member ? <Avatar member={member} /> : <Companion size={17}/>}
              <span className="truncate" title={assistant.name}>{assistant.name}</span>
              {status && <small data-attention={state?.startsWith('待') || undefined}>{status}</small>}
            </button>
          })}
        </nav>
      </>}
      <div className="section-title project-title">
        {term ? <h2>搜索结果</h2> : <>
        <h2>项目</h2>
        <ProjectMenu compact openFolder={openProject} newProject={() => open('project')} />
        </>}
      </div>
      <div className="sidebar-lists">
        <nav ref={list} aria-label="项目" className="projects">
          {term && <div className="thread-group results" id="sidebar-results" role="listbox" aria-label="搜索结果">
            {targets.map((target, index) =>
              <button key={target.key} role="option" id={'result-' + index}
                aria-label={[target.name,target.badge,target.subtitle,target.context].filter(Boolean).join(' · ')}
                title={[target.name, target.badge, target.fullTitle, target.fullRole].filter(Boolean).join(' · ')}
                aria-selected={target.key === activeKey} onClick={() => activate(target.key)}>
                <span className="result-row">
                  {target.member && !target.room && <Avatar member={target.member} />}
                  <span className="result-name truncate">{target.shortName ?? (target.member && !target.room ? names.get(target.member.id) : undefined) ?? target.name}</span>
                  {target.badge && <span className="result-badge">
                    {target.member && target.room && <Avatar member={target.member} />}
                    <span className="truncate">{target.badgeId ? names.get(target.badgeId) : target.badge}</span>
                  </span>}
                </span>
                {target.subtitle && <span className="result-title truncate">{target.subtitle}</span>}
                {target.context && <small className="truncate">{target.context}</small>}
              </button>)}
            {!targets.length && <p className="search-empty">没有匹配结果</p>}
          </div>}
          {groups.map(group => {
            const { key, label, threads } = group
            const coordinators = [...new Set(threads.flatMap(t => owners.get(t.room.id) ?? []))]
            const closed = !(pinnedExpanded.has(key) || transientOpen === key)
            const current = threads.find(t => t.room === room)
            const target = preferredThread(group, room, rememberedThread)
            const activePerson = current && focus ? team.find(m => m.id === focus) : undefined
            const people = new Set([...target.people, ...target.contacts])
            if (activePerson) people.add(activePerson)
            const history: (typeof target & { contact?: Member })[] = []
            if (!closed && group.showThreads) for (const t of threads) {
              if (!t.singleChats.length) {
                if (t === target || t.hasEntries || !group.shared || !t.projectPlaceholder ||
                  draftRooms.includes(t.room.id) || owners.has(t.room.id)) history.push(t)
                continue
              }
              if (showMain(t.room))
                history.push(t)
              for (const {member, title, timestamp} of t.singleChats) {
                if (t === target && people.has(member)) continue
                history.push({...t,contact:member,title,shortTitle:title,qualifier:undefined,timestamp})
              }
            }
            const featured = history.includes(target) ? target : history[0]
            const compact: typeof history = featured ? compactHistory(history, featured, permissionRooms, draftRooms, coordinated) : []
            const more = history.length - compact.length
            const full = fullHistory.has(key)
            // Appending the remaining rows keeps the target and its team together even in full history.
            const visible = full && compact.length ? [...new Set([...compact, ...history])] : compact
            const expandable = people.size > 0 || group.showThreads
            const rootSelected = !!current && (closed || (!group.showThreads && !activePerson))
            return <div hidden={!!term} className="thread-group" key={key}>
              <div className="project-row" data-current={!!current || undefined}>
                <button className="repo-name" title={assistantNames.has(label) ? '项目 · ' + label : label}
                  aria-label={assistantNames.has(label) ? '项目 ' + label : label} aria-current={rootSelected || undefined}
                  aria-description={coordinators.length ? '由' + coordinators.join('、') + '协调' : undefined}
                  aria-expanded={expandable ? !closed : undefined}
                  onClick={() => {
                    if (current && expandable && (!focus || target.singleChats.length)) expand(key, closed)
                    else choose(target.room)
                  }}
                  onKeyDown={e => {
                    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return
                    e.preventDefault()
                    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                      if (expandable) expand(key, e.key === 'ArrowRight')
                      return
                    }
                    const rows = Array.from(list.current!.querySelectorAll<HTMLButtonElement>('.repo-name'))
                    rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
                  }}>
                  <FolderOpen size={17} /><span className="truncate">{group.shortLabel}</span>
                  {(closed || !group.showThreads) && <Activity
                    threads={closed ? threads : target.main ? [target.main] : []}
                    permission={closed ? threads.some(t=>permissionRooms.has(t.room.id)) :
                      permissionTargets.has(draftKey(target.room.id,''))}
                    draft={closed ? marks.hasProjectDraft(threads) : marks.hasSlotDraft(target.room.id,'')} />}
                </button>
                <button className="icon project-settings" aria-label={label + '的项目设置'}
                  title="项目设置" onClick={() => open({ projectRoomId: target.room.id })}>
                  <Ellipsis size={17} />
                </button>
                <button className="icon new-chat" aria-label={'在'+label+'中新建聊天'}
                  title="新建聊天" onClick={() => newThread(target.room)}>
                  <SquarePen size={16} />
                </button>
              </div>
              {!closed && [...people].map(m => {
                const name = ['@' + m.name, label, target.title].join(' · ')
                const status = target.contactsById?.get(m.id)
                const roles = target.people.includes(m) ? labelsFor(target.room, m.id) : ['单聊']
                return <button key={m.id} className="project-person" aria-label={name}
                  title={[name, ...roles].join(' · ')}
                  aria-current={target === current && m === activePerson || undefined}
                  data-current-room={target.room === room} onClick={() => choose(target.room, m)}>
                  <Avatar member={m} /><span className="truncate person-name">{names.get(m.id)}</span>
                  {status && <Activity threads={[status]} permission={permissionTargets.has(draftKey(target.room.id,m.id))} />}
                  {marks.hasSlotDraft(target.room.id, m.id) && <DraftDot />}
                  {roles[0] && <small className="truncate" data-lead={m.id===target.room.leadId || undefined}>{roles[0]}</small>}
                </button>
              })}
              {!closed && group.showThreads && <>
                {visible.map(t => {
                  const draft = t === target || t.singleChats.length
                    ? marks.hasSlotDraft(t.room.id, t.contact?.id ?? '') : draftRooms.includes(t.room.id)
                  const separate = t === target || !!t.singleChats.length
                  const status = t.contact ? t.contactsById?.get(t.contact.id) : separate ? t.main : t
                  const permission = separate ? permissionTargets.has(draftKey(t.room.id,t.contact?.id ?? ''))
                    : permissionRooms.has(t.room.id)
                  const suffix = t.qualifier ? ' · ' + t.qualifier : ''
                  const numbered = t.qualifier && /^#\d+$/.test(t.qualifier)
                  return <button key={t.room.id + ':' + (t.contact?.id ?? '')} className="thread" data-target={t === target}
                    aria-current={t.room === room && t.contact?.id === focus || undefined} aria-label={t.title + suffix}
                    title={t.title} aria-description={status?.needsReply ? '待回复' : undefined}
                    onClick={() => choose(t.room, t.contact)}>
                    {t.room.chat?.participants ? <MessagesSquare className="chat-symbol" size={15} aria-label="群聊"/> :
                      <MessageSquare className="chat-symbol" size={15} />}
                    <span className="truncate">{t.shortTitle}</span>
                    {numbered && <small className="thread-number">{t.qualifier}</small>}
                    <Activity threads={status ? [status] : []} permission={permission}
                      linked={t.contact ? undefined : owners.get(t.room.id)?.join('、')} />
                    {draft && (t.qualifier ? <DraftDot /> : <small className="draft-flag">草稿</small>)}
                    {t.qualifier && !numbered && <small className="qualifier truncate">{t.qualifier}</small>}
                  </button>
                })}
                {more > 0 && <button className="history-toggle" aria-expanded={full} onClick={e => {
                  const next = new Set(fullHistory)
                  if (full) next.delete(key)
                  else next.add(key)
                  setFullHistory(next)
                  const button = e.currentTarget
                  if (full) requestAnimationFrame(() => button.scrollIntoView({ block:'nearest' }))
                }}>{full ? '收起较早历史' : '展开其余 ' + more + ' 条历史'}</button>}
              </>}
            </div>
          })}
        </nav>
      </div>
      <div className="sidebar-bottom">
        <button className="settings-trigger" aria-label="设置" title="设置" aria-keyshortcuts="Meta+, Control+," onClick={() => open('preferences')}><Gear size={17} />设置</button>
        {room && window.room.phone && (project || phone.active) && <PairTrigger compact={!phone.active} state={phone} onClick={() => open('pair')} />}
      </div>
    </>}
  </aside>
}
