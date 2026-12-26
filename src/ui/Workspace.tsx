import { useCallback, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ChevronDown,
  Ellipsis,
  X,
  Menu,
  Unplug,
  FlaskConical,
  FolderClosed,
  FolderOpen,
  GitBranch,
  ListChecks,
  MessagesSquare,
  Monitor,
  PanelLeft,
  Plus,
  Settings2,
} from 'lucide-react'
import { participants, type Entry, type Member, type Room, type Snapshot } from '../app/public'
import { Avatar, type Dispatch, Mark, useAction } from './controls'
import { Conversation } from './Conversation'
import { Composer } from './Composer'
import { Handover } from './Handover'
import { mentions } from './mentions'
import { TaskDialog } from './TaskDialog'
import { MemberDetails, AddMember } from './MemberDialog'
import { NewProject, ProjectSettings } from './ProjectDialog'
import type { Live } from './live'
import { usePairing, PairDialog, PairTrigger } from './PairDialog'

type Edit = { text: string; entry?: Entry; fromComposer?: boolean }
type Popup = 'pair' | 'project' | 'member' | 'lead' | 'settings' | Member
type Draft = { text: string; to?: string }

export function Workspace({
  snapshot,
  dispatch,
  live,
}: {
  snapshot: Snapshot
  dispatch: Dispatch
  live: Record<string, Live>
}) {
  const { rooms } = snapshot
  const { state: phone, setState: setPhone, online } = usePairing()
  const mobile = !!window.room.mobile
  const members = useMemo(() => snapshot.members.filter((m) => !m.archived), [snapshot.members])
  const [selected, setSelected] = useState<string>(() =>
    mobile ? '' : (localStorage.getItem('lastRoom') ?? ''),
  )
  const [collapsed, setCollapsed] = useState(mobile)
  const [popup, setPopup] = useState<Popup>()
  const [edit, setEdit] = useState<Edit>()
  const [tasksOnly, setTasksOnly] = useState(false)
  const [sent, setSent] = useState(0)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const input = useRef<HTMLTextAreaElement>(null)
  const room = rooms.find((r) => r.id === selected) ?? rooms[0]
  const team = useMemo(() => (room ? participants(members, room) : members), [room, members])
  const lead = members.find((m) => m.id === room?.leadId)
  const entries = useMemo(
    () => snapshot.entries.filter((e) => e.roomId === room?.id),
    [snapshot.entries, room?.id],
  )
  const showAll = useCallback(() => setTasksOnly(false), [])
  const busyMembers = useMemo(() => {
    const active = entries.filter((e) => ['running', 'stopping'].includes(e.status))
    return new Set(active.map((e) => e.memberId))
  }, [entries])
  const draft = (room && drafts[room.id]) || { text: '' }
  const to = draft.to ? members.find((m) => m.id === draft.to) : lead
  const close = () => setPopup(undefined)
  const simulated = !to?.driver
  const firstWaiting = snapshot.entries.find((e) => live[e.id]?.permission && e.roomId !== room?.id)
  const toggle = (
    <button
      className="icon"
      title={collapsed ? '展开侧栏' : '收起侧栏'}
      aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
      onClick={() => setCollapsed(!collapsed)}
    >
      {mobile ? collapsed ? <Menu size={21} /> : <X size={20} /> : <PanelLeft size={18} />}
    </button>
  )

  function select(id: string) {
    if (mobile) setCollapsed(true)
    else localStorage.setItem('lastRoom', id)
    setSelected(id)
    setTasksOnly(false)
  }

  function compose(text: string, recipient?: string) {
    if (!room) return
    setDrafts((old) => ({ ...old, [room.id]: { text, to: recipient } }))
  }

  function focusInput() {
    setTasksOnly(false)
    // Remove inert before focusing, while the tap still has user activation on iOS.
    if (mobile && !collapsed) flushSync(() => setCollapsed(true))
    input.current?.focus()
  }

  return (
    <div
      className={'workspace' + (collapsed ? ' collapsed' : '') + (mobile ? ' mobile' : '')}
      onKeyDown={(event) => {
        if (mobile && event.key === 'Escape') setCollapsed(true)
      }}
    >
      {mobile && !collapsed && (
        <button className="overlay" aria-label="关闭菜单" onClick={() => setCollapsed(true)} />
      )}
      {!collapsed && (
        <aside>
          <div className="brand">
            <Mark />
            <strong>Miwi</strong>
            {toggle}
          </div>
          <div className="section-title">
            <h2>项目</h2>
            {!mobile && (
              <button
                className="icon"
                title="新建项目"
                aria-label="新建项目"
                onClick={() => setPopup('project')}
              >
                <Plus size={18} />
              </button>
            )}
          </div>
          <nav aria-label="项目" className="projects">
            {rooms.map((r) => {
              const active = r.id === room?.id
              return (
                <button
                  key={r.id}
                  aria-current={active || undefined}
                  title={mobile ? r.name : (r.project?.root ?? r.name)}
                  onClick={() => select(r.id)}
                >
                  {!r.project ? (
                    <MessagesSquare size={18} />
                  ) : active ? (
                    <FolderOpen size={18} />
                  ) : (
                    <FolderClosed size={18} />
                  )}
                  <span className="truncate">{r.name}</span>
                </button>
              )
            })}
          </nav>
          <div className="section-title">
            <h2>成员</h2>
            {!mobile && (
              <button
                className="icon"
                title="添加成员"
                aria-label="添加成员"
                onClick={() => setPopup('member')}
              >
                <Plus size={18} />
              </button>
            )}
          </div>
          <nav aria-label="成员" className="members">
            {team.map((m) => {
              const role = [
                m.id === room?.leadId && '主控',
                m.id === room?.designerId && '设计',
                m.id === room?.executorId && '执行',
                m.id === room?.reviewerId && '复核',
              ]
                .filter(Boolean)
                .join(' · ')
              return (
                <div className="member-line" key={m.id}>
                  <button
                    aria-label={'@' + m.name}
                    disabled={!room}
                    title={'@' + m.name + ' · ' + m.description}
                    onClick={() => {
                      compose(mentions(draft.text, room!, team).body, m.id)
                      focusInput()
                    }}
                  >
                    <Avatar member={m} />
                    <span className="member-name">
                      <span className="truncate">{m.name}</span>
                      <small className="truncate">
                        {m.driver ? m.model || m.description : '模拟 · ' + m.description}
                      </small>
                    </span>
                    {busyMembers.has(m.id) ? (
                      <span className="busy">忙碌</span>
                    ) : (
                      role && (
                        <span className="lead-tag truncate" title={role}>
                          {role}
                        </span>
                      )
                    )}
                  </button>
                  {!mobile && m.driver && (
                    <button
                      className="icon"
                      aria-label={m.name + ' 成员信息'}
                      title="成员信息与检测"
                      onClick={() => setPopup(m)}
                    >
                      <Ellipsis size={18} />
                    </button>
                  )}
                </div>
              )
            })}
          </nav>
          {!mobile && room && window.room.phone && (
            <PairTrigger state={phone} onClick={() => setPopup('pair')} />
          )}
          <div
            className="local-note"
            title={
              !to
                ? '选择一名收件人'
                : simulated
                  ? '仅供体验，不调用模型或改动文件'
                  : to.driver === 'local'
                    ? '通过本机 Ollama 运行'
                    : '仅向当前成员发送，内容可能由对应提供方处理'
            }
          >
            {simulated && to ? <FlaskConical size={16} /> : <Monitor size={16} />}
            <span className="truncate">
              {!to
                ? '自行点名'
                : simulated
                  ? '本机模拟'
                  : to.driver === 'local'
                    ? '本机模型'
                    : to.description}
            </span>
          </div>
        </aside>
      )}

      <main inert={mobile && !collapsed}>
        <header>
          {collapsed && toggle}
          <div className="head-title">
            <h1 className="truncate" title={room?.project?.root || room?.name}>
              {room?.name ?? 'Miwi'}
            </h1>
            {mobile && (
              <small className={'connection' + (online ? '' : ' down')} role="status">
                {online ? '已连接电脑' : '连接中断'}
              </small>
            )}
            {!mobile && room?.project && (
              <small className="branch" title={room.project.root}>
                <GitBranch size={12} />
                <span className="truncate">
                  {room.project.branch || room.project.head.slice(0, 7)}
                </span>
              </small>
            )}
          </div>
          {room && (
            <>
              <div className="view-picker" role="group" aria-label="项目视图">
                <button
                  aria-pressed={!tasksOnly}
                  aria-label="对话"
                  title="显示全部消息"
                  onClick={showAll}
                >
                  <MessagesSquare size={15} />
                  <span>对话</span>
                </button>
                <button
                  aria-pressed={tasksOnly}
                  aria-label="任务"
                  title="只看任务"
                  onClick={() => setTasksOnly(true)}
                >
                  <ListChecks size={16} />
                  <span>任务</span>
                  <small>{entries.filter((e) => e.kind === 'task').length}</small>
                </button>
              </div>
              {!mobile && collapsed && window.room.phone && (
                <PairTrigger compact state={phone} onClick={() => setPopup('pair')} />
              )}
              {!mobile && (
                <LeadPicker
                  key={room.id}
                  room={room}
                  entries={entries}
                  lead={lead}
                  members={members}
                  dispatch={dispatch}
                />
              )}
              {!mobile && (
                <button
                  className="icon"
                  title="项目设置"
                  aria-label="项目设置"
                  onClick={() => setPopup('settings')}
                >
                  <Settings2 size={18} />
                </button>
              )}
            </>
          )}
          {mobile && (
            <button
              className="icon"
              aria-label="断开连接"
              title="断开连接"
              onClick={() => window.room.disconnect?.()}
            >
              <Unplug size={18} />
            </button>
          )}
        </header>
        {mobile && !online && <p className="offline">正在重新连接，当前显示上次收到的内容。</p>}
        {!mobile && phone.pending && (
          <button className="waiting" onClick={() => setPopup('pair')}>
            手机请求连接，请核对配对码
          </button>
        )}
        {firstWaiting && (
          <button className="waiting" onClick={() => select(firstWaiting.roomId)}>
            {rooms.find((r) => r.id === firstWaiting.roomId)?.name} 有待处理的权限请求，点击查看
          </button>
        )}
        {room ? (
          <>
            <Conversation
              key={room.id}
              room={room}
              entries={entries}
              members={snapshot.members}
              live={live}
              tasksOnly={tasksOnly}
              dispatch={dispatch}
              onEdit={setEdit}
              onReply={(question) => {
                compose(
                  '关于“' + question.result + '”\n',
                  question.memberId === room.leadId ? undefined : question.memberId,
                )
                focusInput()
              }}
              draft={draft.text}
              sent={sent}
              onShowAll={showAll}
              recipient={to}
              onConnect={!mobile && !draft.to && !lead?.driver ? () => setPopup('lead') : undefined}
            />
            <Composer
              key={'composer-' + room.id}
              room={room}
              input={input}
              members={team}
              text={draft.text}
              starter={!entries.length && !tasksOnly}
              recipient={to}
              direct={Boolean(draft.to)}
              onChange={compose}
              busy={entries.some(
                (e) =>
                  e.memberId === to?.id && ['running', 'stopping', 'queued'].includes(e.status),
              )}
              dispatch={dispatch}
              onSent={() => {
                setTasksOnly(false)
                setSent((count) => count + 1)
              }}
              onTask={() => setEdit({ text: draft.text, fromComposer: true })}
            />
            {edit && (
              <TaskDialog
                room={room}
                initial={edit}
                previous={entries.find((e) => e.id === edit.entry?.originId && e.kind === 'task')}
                members={team}
                preferred={edit.fromComposer ? draft.to : undefined}
                dispatch={dispatch}
                onClose={(saved) => {
                  if (saved && edit.fromComposer) compose('', lead ? undefined : draft.to)
                  setEdit(undefined)
                }}
              />
            )}
          </>
        ) : (
          <div className="launch">
            {mobile ? (
              <p className="hint">请在电脑端创建项目</p>
            ) : (
              <button className="btn primary" onClick={() => setPopup('project')}>
                创建第一个项目
              </button>
            )}
          </div>
        )}
      </main>
      {popup === 'pair' && room && !mobile && (
        <PairDialog
          room={rooms.find((r) => r.id === phone.roomId) ?? room}
          state={phone}
          onUpdate={setPhone}
          onClose={close}
        />
      )}
      {popup === 'project' && (
        <NewProject
          members={members}
          currentLead={room?.leadId}
          dispatch={dispatch}
          onClose={close}
          onCreated={select}
        />
      )}
      {popup === 'settings' && room && (
        <ProjectSettings
          room={room}
          members={members}
          dispatch={dispatch}
          onClose={close}
          canDelete={rooms.length > 1 && phone.roomId !== room.id}
          onDeleted={() => {
            setDrafts((current) => {
              const rest = { ...current }
              delete rest[room.id]
              return rest
            })
            const next = rooms.find((r) => r.id !== room.id)
            if (next) select(next.id)
            close()
          }}
        />
      )}
      {(popup === 'member' || popup === 'lead') && (
        <AddMember
          dispatch={dispatch}
          onClose={close}
          leadFor={popup === 'lead' ? room?.id : undefined}
        />
      )}
      {typeof popup === 'object' && (
        <MemberDetails member={popup} dispatch={dispatch} onClose={close} />
      )}
    </div>
  )
}

function LeadPicker({
  room,
  entries,
  lead,
  members,
  dispatch,
}: {
  room: Room
  entries: Entry[]
  lead?: Member
  members: Member[]
  dispatch: Dispatch
}) {
  const { pending, run, error } = useAction()
  const [nextLead, setNextLead] = useState<Member>()
  return (
    <>
      <label className="lead-picker" title="切换主控">
        <span>主控</span>
        <strong className="truncate">{lead?.name ?? '自行点名'}</strong>
        <ChevronDown size={14} />
        <select
          aria-label="主 Agent"
          disabled={pending}
          value={lead?.id ?? ''}
          onChange={(e) => {
            const memberId = e.target.value
            const candidate = members.find((m) => m.id === memberId)
            if (entries.length && candidate && candidate.id !== room.leadId) {
              setNextLead(candidate)
              return
            }
            void run(async () => {
              await dispatch({ type: 'setLead', roomId: room.id, memberId })
            })
          }}
        >
          <option value="">自行点名</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {!m.driver ? ' · 模拟' : ''}
            </option>
          ))}
        </select>
      </label>
      {nextLead && (
        <Handover
          room={room}
          entries={entries}
          to={nextLead}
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
