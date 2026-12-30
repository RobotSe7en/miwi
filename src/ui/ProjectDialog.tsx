import { defaultLead, type recentTeam } from './workspace-view'
import { useRef, useState } from 'react'
import { FolderOpen, GitBranch, MessagesSquare, PencilLine, ShieldCheck, Trash2 } from './icons'
import {
  affectedHandoffs,
  projectName as displayName,
  projectLeadId,
  teamFor,
  sameTeam,
  type AgentPreset,
  type Entry,
  type Member,
  type ProjectInfo,
  type Room,
} from '../app/public'
import { MemberLibrary, TeamEditor, removeUnavailable, type TeamDraft } from './TeamEditor'
import {
  SettingsPane,
  Select,
  useSettingsChanges,
  ReloadNotice,
  type Dispatch,
  Failure,
  MemberSelect,
  useAction,
} from './controls'
import { ProviderForm } from './ProviderForm'
import { PersonaEditor } from './MemberDialog'

type Props = { dispatch: Dispatch; members: Member[]; onClose: () => void }

export function NewProject({
  members,
  currentLead,
  dispatch,
  onCreated,
  existing,
  onClose,
}: Props & {
  currentLead?: string
  onCreated: (id: string, key: string) => void
  existing: (root: string) => { id: string; name: string; action: string } | undefined
}) {
  const [name, setName] = useState('')
  const [initialLead] = useState(() => defaultLead(members, currentLead))
  const [leadId, setLead] = useState(initialLead)
  const [project, setProject] = useState<ProjectInfo>()
  const { run, error, pending } = useAction()
  const match = project && existing(project.root)
  function choose() {
    void run(async () => {
      const path = await window.room.chooseDirectory()
      if (!path) return
      const repo = await window.room.inspect(path)
      const base = (value?: string) => value?.split(/[\\/]/).at(-1) ?? ''
      if (!name || name === base(project?.root)) setName(base(repo.root).slice(0, 56))
      setProject(repo)
    })
  }
  return (
    <SettingsPane
      title="新建项目"
      changed={!!(name.trim() || project || leadId !== initialLead)}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void run(async () => {
            const id =
              match?.id ??
              (await dispatch({
                type: 'createRoom',
                name: name.trim(),
                path: project?.root,
                leadId,
              }))
            onCreated(id, project?.root ?? id)
          })
        }}
      >
        <div className="row">
          <button className="btn secondary" type="button" disabled={pending} onClick={choose}>
            <FolderOpen size={16} />
            {project ? '更换目录' : '选择目录'}
          </button>
          {project ? (
            <button className="btn subtle" type="button" onClick={() => setProject(undefined)}>
              取消选择
            </button>
          ) : null}
        </div>
        {project && (
          <div className="baseline">
            {match && <strong className="wrap">{match.name}</strong>}
            {project.kind !== 'folder' && (
              <div className="row">
                <GitBranch size={15} />
                <strong>{project.branch || project.head.slice(0, 8)}</strong>
                <span>当前仓库</span>
                {project.dirty && <span className="warning">有未提交改动</span>}
              </div>
            )}
            <div>{project.root}</div>
          </div>
        )}
        {!match && (
          <>
            <label className="field">
              项目名称
              <input
                aria-label="项目名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="输入项目名称"
                maxLength={56}
              />
            </label>
            <MemberSelect
              title="项目负责人"
              members={members}
              value={leadId}
              onChange={setLead}
              empty="手动选择成员"
            />
          </>
        )}
        <Failure error={error} />
        <div className="action-row">
          <button type="button" className="btn subtle" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={(!match && !name.trim()) || pending}>
            {match?.action ?? '创建项目'}
          </button>
        </div>
      </form>
    </SettingsPane>
  )
}

export function ProjectSettings({
  catalog,
  revision,
  removeChat,
  room,
  recent,
  related,
  entries,
  projectName,
  linkedAssistants,
  readers,
  title,
  members,
  dispatch,
  onClose,
  deleteBlock,
  onDeleted,
}: Props & {
  catalog: AgentPreset[]
  revision: number
  removeChat: () => void
  room: Room
  related: Room[]
  entries: Entry[]
  recent?: ReturnType<typeof recentTeam>
  linkedAssistants: string[]
  readers: string[]
  projectName: string
  title: string
  deleteBlock?: string
  onDeleted: () => void
}) {
  const { run, pending, error } = useAction()
  const nameInput = useRef<HTMLInputElement>(null)
  const [deleting, setDeleting] = useState<number>()
  const [source, setSource] = useState({ room, related })
  const [name, setName] = useState(() => displayName(room))
  const [draft, setDraft] = useState<TeamDraft>(() => ({
    leadId: room.leadId,
    team: teamFor(room),
  }))
  const [editing, edit] = useState<string>()
  const [library, browse] = useState<{ selected: string[] }>()
  const [connecting, connect] = useState(false)
  const selectNew = (id: string) =>
    browse((current) => current && { ...current, selected: [...current.selected, id] })
  const [creating, create] = useState<Member>()
  const [scope, setScope] = useState<'thread' | 'project'>(() => {
    const occupied = entries.some(
      (e) =>
        e.roomId !== room.id &&
        related.some((r) => r.id === e.roomId) &&
        ['running', 'queued', 'stopping', 'unknown'].includes(e.status),
    )
    return related.every(r => sameTeam(room, r) && projectLeadId(r) === room.leadId) && !occupied
      ? 'project' : 'thread'
  })
  const team = draft.team.map((row) => ({ ...row, duty: row.duty?.trim() || undefined }))
  const available = new Set(members.map((m) => m.id))
  const selected = library?.selected.filter((id) => available.has(id)) ?? []
  const missing = team.some(
    (row) => !available.has(row.memberId),
  )
  function clearUnavailable() {
    setDraft(removeUnavailable(draft, { leadId: room.leadId, team: teamFor(room) }, available))
    if (editing && !available.has(editing)) edit(undefined)
  }
  const proposed = { leadId: draft.leadId, team }
  const wholeProject = scope === 'project'
  const original = wholeProject ? source.related : [source.room]
  const renamed = name.trim() !== displayName(source.room)
  const separate = related.length > 1 || projectLeadId(room) !== room.leadId
  const teamChanged = original.some(r => !sameTeam(r, proposed) ||
    (wholeProject && projectLeadId(r) !== proposed.leadId))
  const dirty = renamed || teamChanged
  useSettingsChanges(dirty && !!(connecting || creating || deleting !== undefined || library))
  const latest = wholeProject ? related : [room]
  const current = new Map(latest.map((r) => [r.id, r]))
  const stale =
    displayName(source.room) !== displayName(room) ||
    original.length !== latest.length ||
    original.some((r) => {
      const next = current.get(r.id)
      return !next || !sameTeam(r, next) || projectLeadId(r) !== projectLeadId(next)
    })
  function reload() {
    setSource({ room, related })
    setName(displayName(room))
    setDraft({ leadId: room.leadId, team: teamFor(room) })
    if (editing && !teamFor(room).some((t) => t.memberId === editing)) edit(undefined)
    setScope(related.every(r => sameTeam(room,r) && projectLeadId(r) === room.leadId)
      ? 'project' : 'thread')
  }
  if (stale && !dirty && !pending && !library && !creating) reload()
  const canSave =
    !pending &&
    !stale &&
    !missing &&
    dirty &&
    !!name.trim() &&
    (!renamed || name.trim().length <= 56)
  const affected = affectedHandoffs(entries, latest, proposed)
  const add = (ids: string[]) => {
    setDraft((current) => ({
      ...current,
      team: [...current.team, ...ids.map((memberId) => ({ memberId }))],
    }))
    edit(ids.length === 1 ? ids[0] : undefined)
    browse(undefined)
  }
  const back = () => create(undefined)
  if (connecting)
    return (
      <ProviderForm
        catalog={catalog}
        members={members}
        dispatch={dispatch}
        onClose={() => connect(false)}
        saved={selectNew}
      />
    )
  if (creating)
    return (
      <PersonaEditor
        mode="create"
        member={creating}
        members={members}
        dispatch={dispatch}
        back={back}
        onClose={back}
        saved={selectNew}
      />
    )
  if (library)
    return (
      <MemberLibrary
        members={members}
        team={draft.team}
        selected={selected}
        select={(selected) => browse({ ...library, selected })}
        add={() => add(selected)}
        connect={() => connect(true)}
        create={create}
        close={() => browse(undefined)}
      />
    )
  const lastChat = related.length === 1
  const removal = lastChat ? '移除项目' : room.chat?.participants ? '删除群聊' : '删除聊天'
  if (deleting !== undefined)
    return (
      <SettingsPane title="移除项目" onClose={() => setDeleting(undefined)}>
        <p className="wrap">
          从 wim 移除「{projectName}」并删除全部聊天、群资料和本机执行记录？
          {room.project && '项目文件会保留。'}
        </p>
        {!!linkedAssistants.length && (
          <p className="wrap">
            {linkedAssistants.join('、')}将不再协调「{projectName}」。
          </p>
        )}
        <Failure error={error} />
        <div className="action-row">
          <button className="btn secondary" onClick={() => setDeleting(undefined)}>
            取消
          </button>
          <button
            className="btn danger"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                await dispatch({ type: 'deleteProject', roomId: room.id, revision: deleting })
                onDeleted()
              })
            }
          >
            确认移除
          </button>
        </div>
      </SettingsPane>
    )
  return (
    <SettingsPane title="项目设置" changed={dirty} focusInput={false} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!canSave) return
          void run(async () => {
            if (team.some((row) => row.duty && /[@|\n\r\t]/.test(row.duty)))
              throw Error('项目分工不能包含 @、竖线或换行')
            if (!teamChanged) {
              await dispatch({ type: 'renameProject', roomId: room.id, from: displayName(source.room), to: name.trim() })
              onClose()
              return
            }
            await dispatch({
              type: 'setTeam',
              roomId: room.id,
              leadId: draft.leadId,
              team,
              scope,
              ...(renamed ? { rename: { from: displayName(source.room), to: name.trim() } } : {}),
            })
            onClose()
          })
        }}
      >
        <div className="identity">
          <span className="symbol">
            {room.project ? <FolderOpen size={21} /> : <MessagesSquare size={21} />}
          </span>
          <div className="project-identity">
            <div className="project-name-line">
              <input
                ref={nameInput}
                className="project-name"
                aria-label="项目名称"
                title={projectName}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="项目名称"
                maxLength={56}
                spellCheck={false}
              />
              <button
                className="icon"
                type="button"
                aria-label="修改项目名称"
                title="修改项目名称"
                onClick={() => {
                  nameInput.current?.focus()
                  nameInput.current?.select()
                }}
              >
                <PencilLine size={14} />
              </button>
            </div>
            {room.project ? (
              <span className="project-root truncate" title={room.project.root}>
                <bdi dir="ltr">{room.project.root}</bdi>
              </span>
            ) : (
              <span>未关联目录</span>
            )}
          </div>
          {recent && !editing && sameTeam(draft, room) && (
            <button className="reuse-team" type="button" onClick={() => setDraft(recent)}>
              沿用最近分工
            </button>
          )}
        </div>
        <TeamEditor
          draft={draft}
          threadOnly={scope === 'thread'}
          fixedOwnerId={scope === 'thread' && room.chat?.participants ? projectLeadId(room) : undefined}
          members={members}
          update={setDraft}
          add={() => browse({ selected: [] })}
          editing={editing}
          edit={edit}
        />
        {separate && (
          <label className="team-scope">
            分工范围
            <Select
              aria-label="分工范围"
              value={scope}
              onChange={(e) => setScope(e.target.value === 'thread' ? 'thread' : 'project')}
            >
              <option value="thread">仅此聊天 · {title}</option>
              <option value="project">整个项目 · {related.length} 个聊天</option>
            </Select>
          </label>
        )}
        <details>
          <summary>
            <ShieldCheck size={16} />
            数据与隐私
          </summary>
          <dl className="metadata">
            <dt>聊天查阅（含单聊）</dt>
            <dd>{readers.join('、') || '暂无'}</dd>
            <dt>本机记录</dt>
            <dd>未加密</dd>
            <dt>模型服务</dt>
            <dd>消息、引用和工具读取的内容</dd>
          </dl>
        </details>
        <div className="settings-submit">
          {stale && <ReloadNotice what="项目设置" reload={reload} />}
          {!stale && missing && (
            <div className="stale-settings note warning" role="alert">
              <span>刚选的角色已归档，原分工仍有效。</span>
              <button className="btn secondary" type="button" onClick={clearUnavailable}>
                移除失效选择
              </button>
            </div>
          )}
          {!stale && !missing && affected > 0 && (
            <p role="status" className="note warning">
              保存后，{affected} 项任务的后续消息将不再转发。正在执行的任务会继续。
            </p>
          )}
          <Failure error={error} />
          <div className="action-row">
            <button
              type="button"
              className="icon remove-item"
              aria-label={removal}
              title={deleteBlock || removal}
              aria-description={deleteBlock}
              disabled={!!deleteBlock || pending}
              onClick={() => lastChat ? setDeleting(revision) : removeChat()}
            >
              <Trash2 size={16} />
            </button>
            <button type="button" className="btn subtle" disabled={pending} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn primary" disabled={!canSave}>
              {pending ? '保存中…' : '保存设置'}
            </button>
          </div>
        </div>
      </form>
    </SettingsPane>
  )
}
