import { useState } from 'react'
import { providerRoles, type AgentPreset, type Member } from '../app/public'
import { Avatar, Select, Failure, SettingsPane, useAction, type Dispatch } from './controls'
import { Cable, ChevronRight, PencilLine, Plus, Trash2, UserRoundPlus } from './icons'
import { MemberDetails, PersonaEditor, type ReviewUsage } from './MemberDialog'
import { ProviderForm } from './ProviderForm'
import { connectionLabel, type ProviderGroup } from './providers'
import { useSettingsRows } from './useSettingsRows'
import { roleSummary } from './workspace-view'

type Props = {
  group: ProviderGroup
  members: Member[]
  catalog: AgentPreset[]
  dispatch: Dispatch
  back: () => void
  reviewUsage: ReviewUsage
}

export function ProviderList({
  groups,
  open,
}: {
  groups: ProviderGroup[]
  open: (key: string) => void
}) {
  return (
    <>
      {groups.map(({ preset, connections }, index) => {
        const { name, key } = preset
        const linked = connections.length
        const label =
          linked > 1 ? linked + ' 个账号' : linked ? '已接入' : preset.executable ? '已找到' : ''
        const first = !linked && index > 0 && !!groups[index - 1]?.connections.length
        return (
          <div key={key}>
            {first && <h3 className="provider-subtitle">添加供应商</h3>}
            <button
              type="button"
              className="settings-row"
              data-row-id={key}
              aria-label={name}
              aria-description={label || '接入供应商'}
              onClick={() => open(key)}
            >
              <Avatar
                member={{ id: 'installed-' + key, driver: preset.driver, description: name }}
              />
              <span className="settings-name truncate">{name}</span>
              <span className="settings-detail truncate">{label}</span>
              {linked ? <ChevronRight size={14} /> : <Plus size={16} />}
            </button>
          </div>
        )
      })}
    </>
  )
}

export function ProviderSettings(props: Props) {
  const {
    members,
    group: { preset, connections },
    catalog,
    dispatch,
    back,
  } = props
  const focus = useSettingsRows()
  const [selected, select] = useState('')
  const [adding, add] = useState(false)
  const [role, showRole] = useState<'create' | Member>()
  const closeRole = () => showRole(undefined)
  const linked = connections.find((g) => g.some((m) => m.id === selected)) ?? connections[0]
  if (!linked || adding)
    return (
      <ProviderForm
        initial={
          linked ? { ...preset, executable: linked[0]!.executable, args: linked[0]!.args } : preset
        }
        catalog={catalog}
        members={members}
        saved={select}
        dispatch={dispatch}
        onClose={adding ? () => add(false) : back}
      />
    )
  const root = linked[0]!
  if (role === 'create')
    return (
      <PersonaEditor
        mode="create"
        member={root}
        members={members}
        saved={focus.revealCreated}
        dispatch={dispatch}
        onClose={closeRole}
        back={closeRole}
      />
    )
  if (role)
    return (
      <MemberDetails
        reviewUsage={props.reviewUsage}
        member={role}
        members={members}
        created={focus.revealCreated}
        dispatch={dispatch}
        onClose={closeRole}
        archived={() => {
          const next = linked.find((m) => m.id !== role.id)
          if (!next) return back()
          select(next.id)
          closeRole()
        }}
      />
    )
  return (
    <ConnectionSettings
      key={root.id}
      {...props}
      focus={focus}
      showRole={showRole}
      linked={linked}
      select={select}
      add={() => add(true)}
    />
  )
}

function ConnectionSettings({
  members,
  catalog,
  group,
  back,
  dispatch,
  linked,
  select,
  add,
  reviewUsage,
  focus,
  showRole,
}: Props & {
  focus: ReturnType<typeof useSettingsRows>
  showRole: (role: 'create' | Member) => void
  linked: Member[]
  select: (id: string) => void
  add: () => void
}) {
  const { preset, connections } = group
  const source = linked[0]!
  const [editing, edit] = useState(false)
  const [removing, confirm] = useState<ReturnType<typeof providerRoles>>()
  const [report, setReport] = useState('')
  const { pending, run, error } = useAction()
  if (editing)
    return (
      <ProviderForm
        initial={preset}
        catalog={catalog}
        members={members}
        dispatch={dispatch}
        editing={linked}
        onClose={() => edit(false)}
      />
    )
  const usage = removing && reviewUsage(removing.map((r) => r.memberId))
  if (removing)
    return (
      <SettingsPane title="移除配置" onClose={() => confirm(undefined)}>
        <div className="identity">
          <Avatar member={source} />
          <strong className="wrap">
            {preset.name} · {connectionLabel(source)}
          </strong>
        </div>
        {usage || (
          <>
            <p className="wrap">移除此配置并归档以下角色？本机程序和聊天记录会保留。</p>
            <p className="note">{linked.map((m) => m.name).join('、')}</p>
          </>
        )}
        <Failure error={error} />
        <div className="action-row">
          <button
            className="btn subtle"
            type="button"
            disabled={pending}
            onClick={() => confirm(undefined)}
          >
            取消
          </button>
          {!usage && (
            <button
              className="btn danger"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  await dispatch({ type: 'removeProvider', roles: removing })
                  back()
                })
              }
            >
              确认移除
            </button>
          )}
        </div>
      </SettingsPane>
    )
  const local = preset.driver === 'local'
  return (
    <SettingsPane title={preset.name} onClose={back} formRef={focus.rows}>
      <div className="provider-account">
        <Avatar member={source} />
        {connections.length > 1 ? (
          <Select aria-label="账号" value={source.id} onChange={(e) => select(e.target.value)}>
            {connections.map(([m]) => (
              <option key={m!.id} value={m!.id}>
                {connectionLabel(m!)}
              </option>
            ))}
          </Select>
        ) : (
          <strong className="truncate">{connectionLabel(source)}</strong>
        )}
        {!local && (
          <button type="button" className="btn secondary" onClick={add}>
            <Plus size={15} />
            添加账号
          </button>
        )}
      </div>
      {!local && (
        <dl className="provider-properties">
          <dt>程序</dt>
          <dd>{source.executable}</dd>
          {source.args?.length ? (
            <>
              <dt>启动参数</dt>
              <dd>{source.args.join(' ')}</dd>
            </>
          ) : null}
          <dt>配置目录</dt>
          <dd>{source.home || '当前用户配置'}</dd>
          <dt>运行目录</dt>
          <dd>{source.canWrite ? '项目目录' : '独立目录'}</dd>
        </dl>
      )}
      <div className="provider-tools">
        <button
          className="btn secondary"
          disabled={pending}
          onClick={() =>
            void run(async () => {
              setReport('')
              setReport(await window.room.probe(source.id))
            })
          }
        >
          <Cable size={15} />
          {pending ? '检测中…' : '检测连接'}
        </button>
        {!local && (
          <button
            className="btn subtle"
            disabled={pending}
            onClick={() => {
              setReport('')
              edit(true)
            }}
          >
            <PencilLine size={15} />
            修改配置
          </button>
        )}
        <button
          className="icon provider-remove"
          aria-label="移除配置"
          title="移除配置"
          disabled={pending}
          onClick={() => confirm(providerRoles(linked))}
        >
          <Trash2 size={16} />
        </button>
      </div>
      {report && (
        <p role="status" className="note wrap">
          {report}
        </p>
      )}
      <Failure error={error} />
      <div className="provider-roles">
        <h3>关联角色</h3>
        <button className="btn subtle" onClick={() => showRole('create')}>
          <UserRoundPlus size={16} />
          新建角色
        </button>
      </div>
      {linked.map((member) => (
        <button
          key={member.id}
          data-row-id={member.id}
          className="settings-row"
          aria-label={member.name + ' 角色详情'}
          onClick={() => {
            focus.rememberRow(member.id)
            showRole(member)
          }}
        >
          <Avatar member={member} />
          <span className="settings-name truncate">{member.name}</span>
          <span className="settings-detail truncate">{roleSummary(member, catalog)}</span>
          <ChevronRight size={14} />
        </button>
      ))}
    </SettingsPane>
  )
}
