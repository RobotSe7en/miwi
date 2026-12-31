import { useState, type ReactNode } from 'react'
import { Archive, Cable } from './icons'
import {
  approvalLabel,
  approvalProvider,
  expandedAccess,
  memberNameProblem,
  type Member,
} from '../app/public'
import {
  Avatar,
  SettingsPane,
  ReloadNotice,
  Failure,
  type Dispatch,
  useAction,
  useSettingsChanges,
} from './controls'
import { useModelPicker } from './ModelPicker'

export type ReviewUsage = (ids: string[]) => ReactNode

type EditorProps = {
  member: Member
  members: Member[]
  dispatch: Dispatch
  onClose: () => void
} & (
  | { mode: 'create'; saved?: (id: string) => void }
  | { mode: 'edit'; reviewUsage: ReviewUsage; archived?: () => void }
)

export function PersonaEditor(props: EditorProps) {
  const [original, reload] = useState(props.member)
  const current = props.members.find((m) => m.id === original.id && !m.archived)
  if (!current)
    return (
      <SettingsPane title="角色已归档" onClose={props.onClose}>
        <button className="btn secondary" onClick={props.onClose}>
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

function RoleForm(props: EditorProps & { reload?: () => void }) {
  const { member, members, mode, dispatch, onClose, reload } = props
  const [archiving, setArchiving] = useState(false)
  const [probe, setProbe] = useState('')
  const check = useAction()
  const { run, pending, error } = useAction()
  const create = mode === 'create'
  const picker = useModelPicker(member, mode)
  const provider = approvalProvider(member)
  const saveOptions = create || picker.changed
  const expanding =
    saveOptions &&
    (create || picker.approval !== member.persona?.approval) &&
    expandedAccess(provider, picker.approval)
  const [name, setName] = useState(create ? '' : member.name)
  const [instructions, setInstructions] = useState(create ? '' : member.persona?.instructions || '')
  const changed =
    name.trim() !== member.name || instructions.trim() !== (member.persona?.instructions || '')
  const problem =
    create && !name ? undefined : memberNameProblem(members, name, create ? undefined : member.id)
  const dirty = picker.changed || (create ? !!(name.trim() || instructions.trim()) : changed)
  useSettingsChanges(archiving && dirty)
  const ready = !reload && !!name.trim() && !problem && dirty && (!saveOptions || picker.ready) && !pending
  if (archiving && mode === 'edit' && !reload) {
    const usage = props.reviewUsage([member.id])
    const done = props.archived ?? onClose
    const cancel = () => setArchiving(false)
    return (
      <SettingsPane title="归档角色" onClose={cancel}>
        {usage || (
          <p className="wrap">
            确定要归档「{member.name}」吗？已有的聊天记录会保留。
            {dirty && '本次未保存的更改将丢弃。'}
          </p>
        )}
        <Failure error={error} />
        <div className="action-row">
          <button className="btn subtle" disabled={pending} onClick={cancel}>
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
                    version: member.persona?.version ?? 0,
                  })
                  done()
                })
              }
            >
              确认归档
            </button>
          )}
        </div>
      </SettingsPane>
    )
  }
  return (
    <SettingsPane title={create ? '新建角色' : '编辑角色'} changed={dirty} onClose={onClose}>
      <div className="identity">
        <Avatar member={member} />
        <div>
          <strong>{member.description || member.name}</strong>
          <span>所有项目 · {member.canWrite ? '项目目录' : '独立目录'}</span>
        </div>
        {!create && (
          <button
            type="button"
            className="btn subtle"
            disabled={pending || check.pending || !!reload}
            onClick={() =>
              void check.run(async () => {
                setProbe('')
                setProbe(await window.room.probe(member.id))
              })
            }
          >
            <Cable size={15} />
            {check.pending ? '检测中…' : '检测连接'}
          </button>
        )}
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
              ...(saveOptions && {
                model: picker.model || undefined,
                effort: picker.effort,
                approval: picker.approval,
              }),
            })
            if (mode === 'create') props.saved?.(id)
            onClose()
          })
        }}
      >
        {probe && (
          <p role="status" className="note wrap">
            {probe}
          </p>
        )}
        <Failure error={check.error} />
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
        {!create && member.executable && (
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
            {!create && (
              <button
                type="button"
                className="icon remove-item"
                aria-label="归档角色"
                title="归档角色"
                disabled={pending || !!reload}
                onClick={() => setArchiving(true)}
              >
                <Archive size={16} />
              </button>
            )}
            <button type="button" className="btn subtle" disabled={pending} onClick={onClose}>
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
