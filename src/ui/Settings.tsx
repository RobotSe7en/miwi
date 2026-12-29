import { Activity, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  assignmentRooms,
  chatReaders,
  DEFAULT_COORDINATOR_ID,
  projectLeadId,
  teamIds,
  labelsFor,
  isCoordinator,
  type AgentPreset,
  type Member,
  type PhoneState,
  type Room,
  type Snapshot,
} from '../app/public'
import {
  Avatar,
  DiscardChanges,
  Select,
  SettingsBack,
  Failure,
  useAction,
  useMemberName,
  type Dispatch,
} from './controls'
import {
  ArrowLeft,
  Cable,
  ChevronRight,
  Companion,
  FolderOpen,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  UsersRound,
} from './icons'
import { providerGroups } from './providers'
import { ProviderList, ProviderSettings } from './ProviderSettings'
import { ProviderForm } from './ProviderForm'
import { MemberDetails, PersonaEditor } from './MemberDialog'
import { CreateRole } from './TeamEditor'
import { CoordinatorSettings } from './CoordinatorSettings'
import { ProjectMenu } from './ProjectMenu'
import { NewProject, ProjectSettings } from './ProjectDialog'
import { PairDialog } from './PairDialog'
import { useSettingsRows } from './useSettingsRows'
import {
  preferredThread,
  recentTeam,
  roleSummary,
  searchSidebar,
  threadOption,
  type sidebarProjects,
  type threadGroups,
} from './workspace-view'

type Category = 'assistants' | 'roles' | 'providers' | 'projects' | 'phone'
type Detail =
  | { view: 'room' | 'phone' | 'provider'; id: string }
  | { view: 'role'; member: Member }
  | { view: 'createRole'; member: Member }
  | { view: 'addTool' | 'newProject' | 'newAssistant' }

type Projects = ReturnType<typeof sidebarProjects>
type Props = {
  launch:
    'preferences' | 'newAssistant' | 'settings' | 'project' | 'member' | 'lead' | 'pair' | Member | { projectRoomId: string }
  room?: Room
  snapshot: Snapshot
  members: Member[]
  grouped: ReturnType<typeof threadGroups>
  projects: Projects
  remembered: Record<string, string>
  phone: PhoneState
  setPhone: (value: PhoneState) => void
  catalog: AgentPreset[]
  scan: () => void
  scanning: boolean
  result: string
  openProject: () => Promise<string | undefined>
  created: (id: string) => void
  removed: (id: string) => void
  removeChat: (room: Room, name:string, done:()=>void) => void
  close: () => void
  dispatch: Dispatch
}

const categories = [
  { id: 'assistants', title: '助理', icon: Companion },
  { id: 'roles', title: '角色库', icon: UsersRound },
  { id: 'providers', title: '供应商', icon: Cable },
  { id: 'projects', title: '项目', icon: FolderOpen },
  { id: 'phone', title: '手机连接', icon: Smartphone },
] as const

function initialPage({ launch, room, phone }: Props): { section: Category; detail?: Detail } {
  if (typeof launch === 'object' && 'projectRoomId' in launch)
    return { section: 'projects', detail: { view: 'room', id: launch.projectRoomId } }
  if (typeof launch === 'object')
    return { section: 'roles', detail: { view: 'role', member: launch } }
  if (launch === 'project') return { section: 'projects', detail: { view: 'newProject' } }
  if (launch === 'member' || launch === 'lead')
    return { section: 'providers', detail: { view: 'addTool' } }
  if (launch === 'pair' && (phone.roomId || room))
    return { section: 'phone', detail: { view: 'phone', id: phone.roomId ?? room!.id } }
  if (launch === 'settings' && room)
    return {
      section: isCoordinator(room) ? 'assistants' : 'projects',
      detail: { view: 'room', id: room.id },
    }
  return {
    section: 'assistants',
    detail: launch === 'newAssistant' ? { view: 'newAssistant' } : undefined,
  }
}

export function Settings(props: Props) {
  const [initial] = useState(() => initialPage(props))
  const [saving, setSaving] = useState(false)
  // Keep the originating section visible while a save resolves. A late
  // completion must never close a different page or discard its edits.
  const dispatch: Dispatch = async (command) => {
    setSaving(true)
    try {
      return await props.dispatch(command)
    } finally {
      setSaving(false)
    }
  }
  const [section, select] = useState(initial.section)
  const [visited, remember] = useState(() => new Set([initial.section]))
  const available = categories.filter((c) => c.id !== 'phone' || window.room.phone)
  const back = useRef<(() => void) | undefined>(undefined)
  const direct = useRef(!!initial.detail)
  const [edits] = useState(() => new Set<symbol>())
  const lastField = useRef(new Map<Category, HTMLElement>())
  const resumeField = useRef<HTMLElement | null>(null)
  const hiddenEdits = useRef(new Set<Category>())
  const [leaving, ask] = useState<{
    sections: Category[]
    leave: () => void
    focus: Element | null
  }>()
  function confirm(leave: () => void, sections: Category[] = [section]) {
    if (!sections.length) return leave()
    ask({ sections, leave, focus: lastField.current.get(sections[0]!) ?? document.activeElement })
  }
  function toChat() {
    confirm(props.close, [...(edits.size ? [section] : []), ...hiddenEdits.current])
  }
  function resume() {
    if (!leaving) return
    const target = leaving.sections[0]!
    resumeField.current = leaving.focus instanceof HTMLElement ? leaving.focus : null
    ask(undefined)
    if (target !== section) change(target)
  }
  // Once the page is visible and no longer inert, restore the field before the
  // next keystroke or click can move focus elsewhere.
  useLayoutEffect(() => {
    const el = resumeField.current
    resumeField.current = null
    if (!el?.isConnected) return
    el.focus({ preventScroll: true })
    el.scrollIntoView({ block: 'nearest' })
  }, [leaving])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (saving || event.defaultPrevented || event.isComposing || event.key !== 'Escape') return
      if (
        event.target instanceof HTMLInputElement &&
        event.target.type === 'search' &&
        event.target.value
      )
        return
      if (document.querySelector('dialog[open],:popover-open')) return
      event.preventDefault()
      if (leaving) resume()
      else (back.current ?? toChat)()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  })
  function change(next: Category) {
    if (next === section) return
    direct.current = false
    // Activity suspends effects in hidden categories. Remember unsaved work
    // until that category becomes visible and registers its forms again.
    if (edits.size) hiddenEdits.current.add(section)
    hiddenEdits.current.delete(next)
    if (!visited.has(next)) remember(new Set([...visited, next]))
    select(next)
  }
  return (
    <section className="settings-shell" aria-label="设置">
      <aside className="settings-navigation">
        <div className="brand" />
        <button
          type="button"
          className="return-chat"
          disabled={saving || !!leaving}
          onClick={toChat}
        >
          <ArrowLeft size={17} />
          返回聊天
        </button>
        <h1>设置</h1>
        <nav aria-label="设置分类">
          {available.map(({ id, icon: Icon, title }) => (
            <button
              type="button"
              key={id}
              disabled={saving || !!leaving}
              aria-current={section === id ? 'page' : undefined}
              onClick={() => change(id)}
            >
              <Icon size={17} />
              {title}
            </button>
          ))}
        </nav>
      </aside>
      <main className="settings-main" inert={saving} aria-busy={saving}>
        {leaving && (
          <DiscardChanges
            subject={leaving.sections
              .map((id) => categories.find((c) => c.id === id)!.title)
              .join('、')}
            discard={() => {
              ask(undefined)
              leaving.leave()
            }}
            resume={resume}
          />
        )}
        <div
          className="settings-pages"
          inert={!!leaving}
          aria-hidden={leaving ? true : undefined}
          onFocusCapture={({ target }) => {
            if (target.matches('input,textarea,select')) lastField.current.set(section, target)
          }}
        >
          <SettingsBack value={{ back, edits, confirm }}>
            {[...visited].map((id) => (
              <Activity mode={section === id ? 'visible' : 'hidden'} key={id}>
                <SettingsSection
                  {...props}
                  dispatch={dispatch}
                  section={id}
                  initial={id === initial.section ? initial.detail : undefined}
                  direct={direct}
                  created={(id) => confirm(() => props.created(id), [...hiddenEdits.current])}
                />
              </Activity>
            ))}
          </SettingsBack>
        </div>
      </main>
    </section>
  )
}

// Browsing another project never makes it the conversation's destination.
function SettingsSection(
  props: Props & { section: Category; initial?: Detail; direct: { current: boolean } },
) {
  const {
    launch,
    room,
    snapshot,
    members,
    projects,
    grouped,
    remembered,
    phone,
    setPhone,
    catalog,
    scan,
    scanning,
    result,
    dispatch,
    created,
    removed,
    close,
    openProject,
  } = props
  const section = props.section
  const [detail, show] = useState<Detail | undefined>(props.initial)
  const projectButton = useRef<HTMLButtonElement>(null)
  const returnToAdd = useRef(false)
  const [assignmentId, editAssignment] = useState<string>()
  const [query, setQuery] = useState('')
  const [choices, choose] = useState<Record<string, string>>({})
  const { run, error, pending } = useAction()
  const wide = useMemberName(true)
  const assistants = snapshot.rooms.filter(isCoordinator)
  const target =
    detail?.view === 'room' ? snapshot.rooms.find((r) => r.id === detail.id) : undefined
  const { rows, rememberRow, revealCreated } = useSettingsRows(
    section === 'roles' && query
      ? {
          reveal: (id) => members.some((member) => member.id === id),
          clear: () => setQuery(''),
        }
      : undefined,
  )

  useLayoutEffect(() => {
    if (detail || pending || !returnToAdd.current) return
    returnToAdd.current = false
    projectButton.current?.focus({ preventScroll: true })
  }, [detail, pending])

  function rowAction(rowId: string, next: Detail) {
    return {
      rowId,
      open() {
        rememberRow(rowId)
        show(next)
      },
    }
  }

  function back() {
    if (!props.direct.current) show(undefined)
    else close()
  }
  function openCreated(id: string) {
    show(undefined)
    created(id)
  }
  function deleted() {
    if (target) removed(target.id)
    back()
  }
  if (detail?.view === 'newAssistant' || (target && isCoordinator(target))) {
    return (
      <CoordinatorSettings
        key={target?.id ?? 'new'}
        room={target}
        members={members}
        snapshot={snapshot}
        dispatch={dispatch}
        catalog={catalog}
        close={back}
        projects={projects}
        openProject={openProject}
        created={openCreated}
        deleted={deleted}
      />
    )
  }
  const group = target && projects.find((p) => p.threads.some((t) => t.room.id === target.id))
  if (target && group) {
    const thread = group.threads.find((t) => t.room.id === target.id)!
    return (
      <ProjectSettings
        key={target.id}
        revision={snapshot.revision}
        removeChat={()=>props.removeChat(target,thread.title,back)}
        catalog={catalog}
        room={target}
        recent={recentTeam(target, grouped, members)}
        related={group.threads.map((t) => t.room)}
        entries={snapshot.entries}
        title={group.showThreads ? thread.title : group.label}
        projectName={group.label}
        readers={chatReaders(snapshot, target)}
        linkedAssistants={assistants
          .filter((a) => a.coordinated?.includes(target.id))
          .map((a) => a.name)}
        members={members}
        dispatch={dispatch}
        onClose={back}
        deleteBlock={phone.roomId === target.id ? '手机共享中' : undefined}
        onDeleted={deleted}
      />
    )
  }
  if (detail?.view === 'role' || detail?.view === 'provider') {
    const assignment = assignmentId && snapshot.rooms.find((r) => r.id === assignmentId)
    const reviewUsage = (ids: string[]) => {
      const assigned = assignmentRooms(snapshot.rooms, ids)
      if (!assigned.length) return null
      return (
        <div className="assignment-links">
          <h3>请先调整以下分工</h3>
          {assigned.map((r) => {
            const assistant = isCoordinator(r)
            const group = !assistant
              ? projects.find((p) => p.threads.some((t) => t.room.id === r.id))
              : undefined
            const thread = group?.threads.find((t) => t.room.id === r.id)
            const title = group?.label || r.name
            const name =
              group && thread && group.threads.length > 1
                ? title + ' · ' + threadOption(thread)
                : title
            const kind = assistant ? '助理' : '项目'
            const inRoom = teamIds(r)
            const roles = members
              .filter((m) => ids.includes(m.id) && inRoom.has(m.id))
              .map((m) => {
                const duties = assistant ? [] : labelsFor(r, m.id)
                return [m.name, ...duties].join(' · ')
              })
              .join('、')
            return (
              <button
                type="button"
                key={r.id}
                className="settings-row"
                aria-label={'调整' + kind + ' ' + name}
                title={name + ' · ' + roles}
                aria-description={roles}
                onClick={() => editAssignment(r.id)}
              >
                {assistant ? <Companion size={17} /> : <FolderOpen size={17} />}
                <span className="settings-name truncate">{name}</span>
                <span className="settings-detail truncate">{roles}</span>
                <ChevronRight size={14} />
              </button>
            )
          })}
        </div>
      )
    }
    return (
      <>
        <Activity mode={assignment ? 'hidden' : 'visible'}>
          {detail.view === 'role' ? (
            <MemberDetails
              member={detail.member}
              members={snapshot.members}
              reviewUsage={reviewUsage}
              created={revealCreated}
              dispatch={dispatch}
              onClose={back}
            />
          ) : (
            <ProviderSettings
              group={providerGroups(members, catalog).find((g) => g.preset.key === detail.id)!}
              members={members}
              catalog={catalog}
              reviewUsage={reviewUsage}
              dispatch={dispatch}
              back={back}
            />
          )}
        </Activity>
        {assignment && (
          <SettingsSection
            {...props}
            key={assignment.id}
            section={isCoordinator(assignment) ? 'assistants' : 'projects'}
            direct={{ current: true }}
            initial={{ view: 'room', id: assignment.id }}
            close={() => editAssignment(undefined)}
          />
        )}
      </>
    )
  }
  if (detail?.view === 'createRole')
    return (
      <PersonaEditor
        member={detail.member}
        mode="create"
        saved={revealCreated}
        members={members}
        dispatch={dispatch}
        onClose={back}
        back={back}
      />
    )
  const providers = section === 'providers' ? providerGroups(members, catalog) : []
  if (detail?.view === 'addTool')
    return (
      <ProviderForm
        members={members}
        catalog={catalog}
        dispatch={dispatch}
        onClose={back}
        leadFor={launch === 'lead' ? room : undefined}
        requireDelegation={launch === 'lead' && room && isCoordinator(room)}
      />
    )
  if (detail?.view === 'newProject')
    return (
      <NewProject
        members={members}
        currentLead={room && isCoordinator(room) && !room.leadId ? undefined : room?.leadId}
        dispatch={dispatch}
        existing={(root) => {
          const group = projects.find((g) => g.key === root)
          return (
            group && {
              id: preferredThread(group, room, remembered).room.id,
              name: group.label,
              action: '打开已有项目',
            }
          )
        }}
        onCreated={openCreated}
        onClose={back}
      />
    )
  if (detail?.view === 'phone') {
    const selected = projects
      .flatMap((p) => p.threads)
      .find((t) => t.room.id === (phone.roomId ?? detail.id))
    if (selected)
      return <PairDialog thread={selected} state={phone} onUpdate={setPhone} onClose={back} />
  }

  const current = categories.find((c) => c.id === section)!
  const people = searchSidebar([], members, query).people
  const pairing = section === 'phone'
  const groups =
    pairing && phone.roomId
      ? projects.filter((p) => p.threads.some((t) => t.room.id === phone.roomId))
      : projects
  const addAssistant = () => show({ view: 'newAssistant' })
  return (
    <section className="settings-index" aria-label={current.title} tabIndex={-1}>
      <div className="settings-heading">
        <h2>{current.title}</h2>
        {section === 'assistants' && (
          <button className="btn secondary" onClick={addAssistant}>
            <Plus size={15} />
            新建助理
          </button>
        )}
        {section === 'projects' && (
          <ProjectMenu
            ref={projectButton}
            disabled={pending}
            openFolder={() => void run(async () => {
              const key = await openProject()
              if (key) revealCreated(key)
              else returnToAdd.current = true
            })}
            newProject={() => {
              returnToAdd.current = true
              show({ view: 'newProject' })
            }}
          />
        )}
        {section === 'providers' && (
          <button className="btn secondary" disabled={scanning} onClick={scan}>
            <RefreshCw size={15} className={scanning ? 'spin' : undefined} />
            {scanning ? '扫描中…' : '重新扫描'}
          </button>
        )}
        {section === 'roles' && !!members.length && (
          <CreateRole members={members} create={(member) => show({ view: 'createRole', member })} />
        )}
      </div>
      {section === 'roles' && (
        <>
          <label className="library-search">
            <Search size={16} />
            <input
              type="search"
              aria-label="搜索角色"
              placeholder="搜索角色"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </>
      )}
      {section === 'providers' && result && (
        <p role="status" className="scan-result">
          {result}
        </p>
      )}
      <div className="settings-rows" key={section} ref={rows}>
        {section === 'providers' && (
          <ProviderList
            groups={providers}
            open={(key) => rowAction(key, { view: 'provider', id: key }).open()}
          />
        )}
        {section === 'assistants' &&
          assistants.map((assistant) => {
            const lead = members.find((m) => m.id === assistant.leadId)
            const labels = projects
              .filter((g) => g.threads.some((t) => assistant.coordinated?.includes(t.room.id)))
              .map((g) => g.label)
            return (
              <SettingsRow
                key={assistant.id}
                icon={lead ? <Avatar member={lead} /> : <Companion size={19} />}
                name={assistant.name}
                detail={lead ? wide(lead) : '未指定角色'}
                action={'编辑助理 ' + assistant.name}
                {...rowAction(assistant.id, { view: 'room', id: assistant.id })}
                hint={assistant.id === DEFAULT_COORDINATOR_ID
                  ? '可查阅全部项目' : labels.length ? labels.join('、') : '未选项目'}
              />
            )
          })}
        {section === 'assistants' && !assistants.length && <p className="search-empty">暂无助理</p>}
        {section === 'roles' &&
          people.map((m) => (
            <SettingsRow
              key={m.id}
              icon={<Avatar member={m} />}
              name={m.name}
              detail={roleSummary(m, catalog)}
              action={m.name + ' 角色详情'}
              {...rowAction(m.id, { view: 'role', member: m })}
            />
          ))}
        {section === 'roles' && !people.length && (
          <p className="search-empty">{members.length ? '没有匹配的角色' : '未找到本机编程工具'}</p>
        )}
        {(section === 'projects' || pairing) &&
          groups.map((group) => {
            const { key, label, threads } = group
            const chosen =
              threads.find((t) => t.room.id === ((pairing && phone.roomId) || choices[key])) ??
              preferredThread(group, room, remembered)
            const person = members.find((m) => m.id === projectLeadId(chosen.room))
            const detail = pairing
              ? phone.pending
                ? '确认手机配对'
                : phone.connected
                  ? '已连接'
                  : phone.active
                    ? '等待连接'
                    : threadOption(chosen)
              : person
                ? '项目负责人 ' + wide(person)
                : '未指定项目负责人'
            return (
              <div className="settings-project" key={key}>
                <SettingsRow
                  icon={<FolderOpen size={19} />}
                  name={label}
                  detail={detail}
                  {...rowAction(key, { view: pairing ? 'phone' : 'room', id: chosen.room.id })}
                  action={(pairing ? '连接手机 ' : '设置项目 ') + label}
                />
                {threads.length > 1 && !(pairing && phone.active) && (
                  <Select
                    aria-label={label + ' 的聊天'}
                    value={chosen.room.id}
                    onChange={(e) => choose({ ...choices, [key]: e.target.value })}
                  >
                    {threads.map((t) => (
                      <option key={t.room.id} value={t.room.id}>
                        {threadOption(t)}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            )
          })}
        {(section === 'projects' || pairing) && !groups.length && (
          <p className="search-empty">{pairing ? '暂无可连接的项目聊天' : '暂无项目'}</p>
        )}
      </div>
      <Failure error={error} />
    </section>
  )
}

function SettingsRow({
  rowId,
  icon,
  name,
  detail,
  action,
  open,
  hint,
}: {
  rowId: string
  icon: ReactNode
  name: string
  detail: string
  action: string
  open: () => void
  hint?: string
}) {
  return (
    <button
      className="settings-row"
      data-row-id={rowId}
      aria-label={action}
      title={[name, detail, hint].filter(Boolean).join(' · ')}
      onClick={open}
    >
      {icon}
      <span className="settings-name truncate">{name}</span>
      <span className="settings-detail truncate">{detail}</span>
      {hint && <span className="settings-scope truncate">{hint}</span>}
      <ChevronRight size={14} />
    </button>
  )
}
