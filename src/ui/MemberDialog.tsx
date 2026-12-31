import { useState, type ReactNode } from 'react'
import { Archive, Cable, PencilLine, Plus, ChevronRight } from './icons'
import {
  approvalLabel,
  approvalProvider,
  expandedAccess,
  memberNameProblem,
  type Member,
} from '../app/public'
import { Avatar, SettingsPane, ReloadNotice, Failure, type Dispatch, useAction } from './controls'
import { useModelPicker } from './ModelPicker'
import { roleModel } from './workspace-view'

type Props = { dispatch: Dispatch; onClose: () => void }

type EditorProps = Props & {
  member: Member
  members: Member[]
  mode: 'edit' | 'create'
  back: () => void
  saved?: (id: string) => void
}

export function PersonaEditor(props: EditorProps) {
  const [original, reload] = useState(props.member)
  const current = props.members.find((m) => m.id === original.id && !m.archived)
  if (!current)
    return (
      <SettingsPane title="角色已归档" onClose={props.back}>
        <button className="btn secondary" onClick={props.back}>
          返回
        </button>
      </SettingsPane>
    )
  const version = original.persona?.version ?? 0
  return (
    <RoleForm
      {...props}
      key={version}
      member={original}
      reload={version === (current.persona?.version ?? 0) ? undefined : () => reload(current)}
    />
  )
}

function RoleForm({
  member,
  members,
  mode,
  dispatch,
  onClose,
  back,
  saved,
  reload,
}: EditorProps & { reload?: () => void }) {
  const { run, pending, error } = useAction()
  const create = mode === 'create'
  const picker = useModelPicker(member, mode)
  const provider = approvalProvider(member)
  const expanding =
    (create || picker.approval !== member.persona?.approval) &&
    expandedAccess(provider, picker.approval)
  const [name, setName] = useState(create ? '' : member.name)
  const [instructions, setInstructions] = useState(create ? '' : member.persona?.instructions || '')
  const changed =
    name.trim() !== member.name || instructions.trim() !== (member.persona?.instructions || '')
  const problem =
    create && !name ? undefined : memberNameProblem(members, name, create ? undefined : member.id)
  const ready =
    !reload &&
    !!name.trim() &&
    !problem &&
    (create || changed || picker.changed) &&
    picker.ready &&
    !pending
  return (
    <SettingsPane
      title={create ? '新建角色' : '编辑角色'}
      changed={picker.changed || (create ? !!(name.trim() || instructions.trim()) : changed)}
      onClose={back}
    >
      <div className="identity">
        <Avatar member={member} />
        <div>
          <strong>{member.description || member.name}</strong>
          <span>所有项目</span>
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!ready) return
          void run(async () => {
            const id = await dispatch({
              type: 'savePersona',
              mode,
              memberId: member.id,
              version: member.persona?.version ?? 0,
              name: name.trim(),
              instructions: instructions.trim(),
              model: picker.model || undefined,
              effort: picker.effort,
              approval: picker.approval,
            })
            saved?.(id)
            onClose()
          })
        }}
      >
        <label className="field">
          角色名称
          <input
            aria-label="角色名称"
            required
            autoFocus
            aria-invalid={!!problem}
            aria-describedby={problem ? 'role-name-hint' : undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
        </label>
        {problem && (
          <p className="failure" id="role-name-hint" role="alert">
            {problem}
          </p>
        )}
        <label className="field">
          职责
          <textarea
            aria-label="职责"
            rows={3}
            maxLength={6000}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
        </label>
        {picker.controls}
        <div className="settings-submit">
          {expanding && (
            <p className="note warning" role="alert">
              所有项目都将使用{approvalLabel(provider, picker.approval)}
              ，包括其他成员交给这个角色的任务。
            </p>
          )}
          {reload && <ReloadNotice what="角色配置" reload={reload} />}
          <Failure error={error} />
          <div className="action-row">
            <button type="button" className="btn subtle" disabled={pending} onClick={back}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={!ready}
              title={create ? '使用独立上下文' : '在所有项目中更新角色并使用新上下文'}
            >
              {expanding
                ? (create ? '创建并开启' : '保存并开启') + approvalLabel(provider, picker.approval)
                : create
                  ? '创建角色'
                  : '保存角色'}
            </button>
          </div>
        </div>
      </form>
    </SettingsPane>
  )
}

export type ReviewUsage = (ids: string[]) => ReactNode

export function MemberDetails({
  member: selected,
  members,
  dispatch,
  onClose,
  reviewUsage,
  created,
  archived,
}: Props & {
  member: Member
  members: Member[]
  reviewUsage: ReviewUsage
  created?: (id: string) => void
  archived?: () => void
}) {
  const { run, error, pending } = useAction()
  const [mode, setMode] = useState<'edit' | 'create'>()
  const [probe, setProbe] = useState('')
  const [archive, setArchive] = useState<Member>()
  const member = members.find((m) => m.id === selected.id && !m.archived)
  if (!member)
    return (
      <SettingsPane title="角色已归档" onClose={onClose}>
        <button className="btn secondary" onClick={onClose}>
          返回
        </button>
      </SettingsPane>
    )
  const archiving = !!archive
  const usage = archive && reviewUsage([member.id])
  if (mode)
    return (
      <PersonaEditor
        member={member}
        members={members}
        mode={mode}
        saved={mode === 'create' ? created : undefined}
        dispatch={dispatch}
        onClose={onClose}
        back={() => setMode(undefined)}
      />
    )
  return (
    <SettingsPane title="角色详情" onClose={archiving ? () => setArchive(undefined) : onClose}>
      <div className="identity">
        <Avatar member={member} />
        <div>
          <strong>{member.name}</strong>
          <span>
            {member.description !== member.name && member.description + ' · '}
            {roleModel(member, true)} · {member.canWrite ? '项目目录' : '独立目录'}
          </span>
        </div>
      </div>
      {!archiving && (
        <div className="role-actions">
          <button disabled={pending} onClick={() => setMode('edit')}>
            <PencilLine size={16} />
            编辑角色
            <ChevronRight size={15} />
          </button>
          <button disabled={pending} onClick={() => setMode('create')}>
            <Plus size={17} />
            新建角色
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      {member.executable && (
        <details>
          <summary>程序与账号</summary>
          <dl className="metadata">
            <dt>程序</dt>
            <dd>{member.executable}</dd>
            {!!member.args?.length && (
              <>
                <dt>启动参数</dt>
                <dd>{member.args.join(' ')}</dd>
              </>
            )}
            <dt>配置目录</dt>
            <dd>{member.home || '当前用户配置'}</dd>
          </dl>
        </details>
      )}
      {probe && (
        <p role="status" className="note wrap">
          {probe}
        </p>
      )}
      <Failure error={error} />
      {archiving ? (
        <>
          {usage || <p className="wrap">确定要归档「{archive.name}」吗？已有的聊天记录会保留。</p>}
          <div className="action-row">
            <button className="btn subtle" onClick={() => setArchive(undefined)}>
              取消
            </button>
            {!usage && (
              <button
                className="btn danger"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    await dispatch({
                      type: 'archive',
                      memberId: member.id,
                      version: archive.persona?.version ?? 0,
                    })
                    if (archived) archived()
                    else onClose()
                  })
                }
              >
                确认归档
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="action-row">
          <button className="btn subtle" disabled={pending} onClick={() => setArchive(member)}>
            <Archive size={15} />
            归档角色
          </button>
          <button
            className="btn primary"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                setProbe('')
                setProbe(await window.room.probe(member.id))
              })
            }
          >
            <Cable size={15} />
            {pending ? '检测中…' : '检测连接'}
          </button>
        </div>
      )}
    </SettingsPane>
  )
}
