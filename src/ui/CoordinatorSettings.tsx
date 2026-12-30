import { Trash2 } from './icons'
import { ProjectMenu } from './ProjectMenu'
import { useId, useState, useRef, useLayoutEffect } from 'react'
import {
  DEFAULT_COORDINATOR_ID,
  DEFAULT_COORDINATOR_NAME,
  coordinatorNameProblem,
  coordinatorRemovalProblem,
  labelsFor,
  projectLeadId,
  canDelegate,
  affectedWaits,
  type AgentPreset,
  type Room,
  type Member,
  type Snapshot,
} from '../app/public'
import {
  useMemberName,
  Select,
  SettingsPane,
  useSettingsChanges,
  ReloadNotice,
  Failure,
  useAction,
  type Dispatch,
} from './controls'
import { ProviderForm } from './ProviderForm'
import { PersonaEditor } from './MemberDialog'
import { Handover } from './Handover'
import { NewProject } from './ProjectDialog'
import { type sidebarProjects, scopeMatches, threadOption } from './workspace-view'

export function CoordinatorSettings({
  room: existing,
  snapshot,
  projects,
  members,
  dispatch,
  close,
  openProject,
  catalog,
  created,
  deleted,
}: {
  room?: Room
  catalog?: AgentPreset[]
  created?: (id: string) => void
  deleted?: () => void
  snapshot: Snapshot
  projects: ReturnType<typeof sidebarProjects>
  members: Member[]
  dispatch: Dispatch
  close: () => void
  openProject: () => Promise<string | undefined>
}) {
  const short = useMemberName()
  const wide = useMemberName(true)
  const eligible = members.filter(canDelegate)
  const prefix = useId()
  const [room, setSource] = useState<Room>(
    () =>
      existing ?? {
        kind:'assistant',chatVersion:1,authoritySeq:0,
        id: '',
        name: '',
        createdAt: 0,
        leadId: eligible[0]?.id ?? '',
      },
  )
  const latest = existing ?? room
  // A chat deleted elsewhere is removed from both the saved scope and
  // this draft. Never transfer that grant to another chat in the folder.
  const available = new Set(projects.flatMap((p) => p.threads.map((t) => t.room.id)))
  const scope = (room.coordinated ?? []).filter((id) => available.has(id))
  const stale =
    latest.name !== room.name ||
    latest.leadId !== room.leadId ||
    (latest.coordinated?.length ?? 0) !== scope.length ||
    !!latest.coordinated?.some((id) => !scope.includes(id))
  const unsupported = !!room.leadId && !eligible.some((m) => m.id === room.leadId)
  const initialLead = unsupported ? '' : room.leadId
  const [name, setName] = useState(room.name)
  const nameInput = useRef<HTMLInputElement>(null)
  const problem =
    existing || name ? coordinatorNameProblem(name, snapshot.rooms, room.id) : undefined
  const [choice, setLead] = useState(initialLead)
  const identity = useRef<HTMLSelectElement>(null)
  const [query, setQuery] = useState('')
  const [checkedIds, setEnabled] = useState(() => new Set(scope))
  const enabled = new Set([...checkedIds].filter((id) => available.has(id)))
  const targets = (ids: Set<string>) =>
    new Map(
      projects.map((group) => {
        const target = group.threads.find((t) => ids.has(t.room.id)) ?? group.threads[0]!
        return [group.key, target.room.id]
      }),
    )
  const [initial] = useState(() => targets(enabled))
  const [selection, setSelection] = useState(initial)
  const [order] = useState(
    () =>
      new Map(
        [...initial]
          .sort(([, a], [, b]) => Number(enabled.has(b)) - Number(enabled.has(a)))
          .map(([key], i) => [key, i]),
      ),
  )
  const term = query.trim().toLowerCase()
  const visible = projects
    .flatMap((group) => {
      const matches = scopeMatches(group, term)
      return group.label.toLowerCase().includes(term) || matches.length
        ? [{ ...group, matches }]
        : []
    })
    .sort((a, b) => (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size))
  const [confirm, setConfirm] = useState<Member | null>()
  const { pending, run, error } = useAction()
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [newRole, setNewRole] = useState<Member>()
  const [connect, setConnect] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const [reveal, setReveal] = useState<string | typeof opener>()
  useLayoutEffect(() => {
    if (creating || pending) return
    if (!reveal) return
    if (typeof reveal !== 'string') {
      reveal.current?.focus()
      setReveal(undefined)
      return
    }
    if (!projects.some((g) => g.key === reveal)) return
    const box = document.getElementById(prefix + 'scope-' + reveal)
    if (!box) {
      setQuery('')
      return
    }
    box.closest('.scope-row')?.scrollIntoView({ block: 'nearest' })
    box.focus({ preventScroll: true })
    setReveal(undefined)
  }, [creating, pending, projects, query, reveal, prefix])
  const searchable = projects.length > 1 || projects.some(p => p.threads.length > 1) || !!query
  const scopeChanged = enabled.size !== scope.length || scope.some((id) => !enabled.has(id))
  const ids = scopeChanged ? [...enabled] : scope
  const assignmentChanged = choice !== initialLead || scopeChanged
  const dirty = name.trim() !== room.name || assignmentChanged
  // An unavailable member renders as an empty option. Keep their ID for name edits.
  const leadId = assignmentChanged ? choice : room.leadId
  const changed = leadId !== room.leadId
  const affected = existing&&(leadId!==room.leadId||room.coordinated?.some(id=>!ids.includes(id)))?affectedWaits(snapshot.entries,[room]):0
  const selected = eligible.find((m) => m.id === choice)
  const missingRole = !!choice && !selected
  const invalidRole = missingRole ? '角色已归档，请重新选择' : undefined
  useSettingsChanges(
    dirty && !!(newRole || connect || creating || deleting || confirm !== undefined),
  )
  const ready =
    !pending &&
    !stale &&
    !problem &&
    !missingRole &&
    (existing ? dirty : !!name.trim() && !!selected)
  function reload() {
    const next = new Set(latest.coordinated)
    setSource(latest)
    setName(latest.name)
    setLead(eligible.some((m) => m.id === latest.leadId) ? latest.leadId : '')
    setEnabled(next)
    setSelection(targets(next))
    setConfirm(undefined)
    setDeleting(false)
  }
  if (stale && !dirty && !pending) reload()
  function reset() {
    identity.current?.focus()
    reload()
  }
  function save() {
    if (!ready) return
    if (!existing)
      return void run(async () => {
        const id = await dispatch({
          type: 'createCoordinator',
          name: name.trim(),
          leadId: choice,
          projects: ids,
        })
        created?.(id)
      })
    if (changed && snapshot.entries.some((e) => e.roomId === room.id))
      return setConfirm(selected ?? null)
    void run(async () => {
      await dispatch({ type: 'setScope', roomId: room.id, projects: ids, leadId, name })
      close()
    })
  }
  if (newRole)
    return (
      <PersonaEditor
        mode="create"
        member={newRole}
        members={members}
        dispatch={dispatch}
        back={() => setNewRole(undefined)}
        onClose={() => setNewRole(undefined)}
        saved={setLead}
      />
    )
  if (connect)
    return (
      <ProviderForm
        requireDelegation
        catalog={catalog ?? []}
        members={members}
        dispatch={dispatch}
        saved={setLead}
        onClose={() => setConnect(false)}
      />
    )
  if (deleting && existing && !stale) {
    const blocked = coordinatorRemovalProblem(room, snapshot.entries)
    return (
      <SettingsPane title="删除助理" onClose={() => setDeleting(false)}>
        <p className="wrap">
          {blocked ||
            '删除「' + room.name + '」和它的聊天记录？项目、角色和已交付的项目记录会保留。'}
        </p>
        <Failure error={error} />
        <div className="action-row">
          <button className="btn subtle" onClick={() => setDeleting(false)}>
            取消
          </button>
          {!blocked && (
            <button
              className="btn danger"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  await dispatch({ type: 'deleteCoordinator', roomId: room.id, name: room.name })
                  deleted?.()
                })
              }
            >
              确认删除
            </button>
          )}
        </div>
      </SettingsPane>
    )
  }
  if (creating)
    return (
      <NewProject
        members={members}
        currentLead={choice}
        dispatch={dispatch}
        existing={(root) => {
          const group = projects.find((g) => g.key === root)
          return (
            group && {
              id:
                group.threads.find((t) => t.room.id === selection.get(root))?.room.id ??
                group.threads[0]!.room.id,
              name: group.label,
              action: '选择已有项目',
            }
          )
        }}
        onCreated={(id, key) => {
          // Opening a new folder alone never grants an assistant access.
          if (projects.some((g) => g.key === key)) setEnabled(new Set(enabled).add(id))
          setReveal(key)
          setCreating(false)
        }}
        onClose={() => {
          setReveal(opener)
          setCreating(false)
        }}
      />
    )
  if (confirm !== undefined)
    return (
      <Handover
        room={room}
        name={name}
        projects={ids}
        entries={snapshot.entries}
        to={confirm}
        blocked={
          invalidRole ??
          (stale || (confirm && confirm.persona?.version !== selected?.persona?.version)
            ? '设置已更新，请返回重新确认'
            : undefined)
        }
        lead={members.find((m) => m.id === room.leadId)}
        onClose={() => setConfirm(undefined)}
        dispatch={async (command) => {
          const id = await dispatch(command)
          close()
          return id
        }}
      />
    )
  return (
    <SettingsPane
      title={existing ? room.name : '新建助理'}
      titleSuffix={existing ? '设置' : ''}
      changed={dirty}
      focusInput={!existing}
      onClose={close}
    >
      <div className="row scope-identity">
        <div className="field">
          <div className="scope-name-label">
            <label htmlFor={prefix + 'coordinator-name'}>称呼</label>
            {room.id === DEFAULT_COORDINATOR_ID &&
              name !== DEFAULT_COORDINATOR_NAME &&
              !coordinatorNameProblem(DEFAULT_COORDINATOR_NAME, snapshot.rooms, room.id) && (
                <button
                  type="button"
                  onClick={() => {
                    setName(DEFAULT_COORDINATOR_NAME)
                    nameInput.current?.focus()
                  }}
                >
                  {'改回' + DEFAULT_COORDINATOR_NAME}
                </button>
              )}
          </div>
          <input
            ref={nameInput}
            id={prefix + 'coordinator-name'}
            aria-label="称呼"
            value={name}
            aria-invalid={!!problem}
            aria-describedby={prefix + 'coordinator-name-problem'}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                save()
              }
            }}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <label className="field">
          角色
          <Select
              member={selected}
              ref={identity}
              aria-label="角色"
              value={choice}
              aria-invalid={missingRole}
              onChange={(e) => {
                const id = e.target.value
                if (id === ':create') return setNewRole(selected ?? eligible[0])
                if (id === ':connect') return setConnect(true)
                setLead(id)
              }}
            >
              {missingRole && (
                <option value={choice} disabled>
                  请选择角色
                </option>
              )}
              {(existing || !selected) && (
                <option value="">{existing ? '未指定角色' : '选择角色'}</option>
              )}
              {eligible.map((m) => (
                <option key={m.id} value={m.id} title={m.name} aria-label={m.name}>
                  {wide(m)}
                </option>
              ))}
              {eligible.length > 0 && <option value=":create">新建角色…</option>}
              {!eligible.length && <option value=":connect">接入供应商…</option>}
          </Select>
        </label>
      </div>
      <p className="scope-error" id={prefix + 'coordinator-name-problem'} role="alert">
        {problem}
      </p>
      {invalidRole ? (
        <p className="warning" role="alert">
          {invalidRole}
        </p>
      ) : !eligible.length ? (
        <p className="warning">暂无可协调项目的角色</p>
      ) : (
        unsupported &&
        !choice && <p className="warning">原角色不可用，请选择其他角色</p>
      )}
      <div className="scope-read">
        <h3>可查阅的聊天</h3>
        <span>{room.id === DEFAULT_COORDINATOR_ID ? '全部项目（含单聊）' : '已选项目（含单聊）'}</span>
      </div>
      <div className="scope-filter">
        <h3>可委托的项目</h3>
        {searchable && (
          <input
            type="search"
            aria-label="筛选项目"
            placeholder="搜索项目、聊天或成员"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        )}
        {projects.length > 1 && <span>已选 {enabled.size} 个</span>}
        <ProjectMenu
          ref={opener}
          disabled={pending}
          openFolder={() => void run(async () => {
            const key = await openProject()
            setReveal(key ?? opener)
          })}
          newProject={() => setCreating(true)}
        />
      </div>
      <div className="scope-list">
        {visible.map(({ key, label, shortLabel, threads, matches }) => {
          const current = threads.find((t) => t.room.id === selection.get(key)) ?? threads[0]!
          const { room: target, people } = current
          const checked = enabled.has(target.id)
          const summary = (full = false) =>
            people
              .map(
                (m) => (m.id === target.leadId ?
                  projectLeadId(target) === m.id ? '项目负责人 ' : '聊天负责人 ' : '') + (full ? m.name : short(m)),
              )
              .join(' · ')
          function choose(id: string) {
            setSelection(new Map(selection).set(key, id))
            if (checked) change(id)
          }
          function change(id?: string) {
            const next = new Set(enabled)
            next.delete(target.id)
            if (id) next.add(id)
            setEnabled(next)
          }
          return (
            <div key={key} className="scope-row">
              <div>
                <label htmlFor={prefix + 'scope-' + key} className="scope-info">
                  <strong className="truncate" title={label} aria-label={label}>
                    {shortLabel}
                  </strong>
                  <small className="truncate" title={summary(true)} aria-label={summary(true)}>
                    {summary() || '暂无成员'}
                  </small>
                </label>
                {threads.length > 1 && (
                  <Select
                    aria-label={'目标聊天 ' + label}
                    value={target.id}
                    onChange={(e) => choose(e.target.value)}
                  >
                    {threads.map((t) => (
                      <option key={t.room.id} value={t.room.id}>
                        {threadOption(t)}
                      </option>
                    ))}
                  </Select>
                )}
                {matches
                  .filter((t) => t !== current)
                  .map((t) => {
                    const details = t.people.map((m) =>
                      [m.name, ...labelsFor(t.room, m.id)].join(' · '),
                    )
                    const hits = details.filter((text) => text.toLowerCase().includes(term))
                    const context = [threadOption(t), ...(hits.length ? hits : details)].join(' · ')
                    return (
                      <div key={t.room.id} className="scope-match">
                        <span title={t.title}>{context}</span>
                        <button
                          type="button"
                          className="btn secondary"
                          aria-description={context}
                          onClick={() => choose(t.room.id)}
                        >
                          改选
                        </button>
                      </div>
                    )
                  })}
              </div>
              <label className="tick">
                <input
                  id={prefix + 'scope-' + key}
                  type="checkbox"
                  aria-label={'协调 ' + label}
                  checked={checked}
                  onChange={() => change(checked ? undefined : target.id)}
                />
              </label>
            </div>
          )
        })}
        {!!projects.length && !visible.length && <p className="search-empty">没有匹配的项目</p>}
      </div>
      <div className="settings-submit">
        <Failure error={error} />
        {stale && <ReloadNotice what="助理设置" reload={reload} />}
        {!stale && affected > 0 && (
          <p role="status" className="note warning">
            保存后，{affected} 项任务的后续消息将不再转发。正在执行的任务会继续。
          </p>
        )}
        <div className="action-row scope-footer">
          {existing && deleted && (
            <button
              className="icon remove-item"
              title="删除助理"
              aria-label="删除助理"
              disabled={pending}
              onClick={() => setDeleting(true)}
            >
              <Trash2 size={16} />
            </button>
          )}
          {!stale && dirty && existing && (
            <button className="btn subtle" title="还原本页未保存的更改" disabled={pending} onClick={reset}>
              还原
            </button>
          )}
          <button className="btn subtle" disabled={pending} onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={!ready} onClick={save}>
            {pending ? '保存中…' : existing ? '保存设置' : '创建助理'}
          </button>
        </div>
      </div>
    </SettingsPane>
  )
}
