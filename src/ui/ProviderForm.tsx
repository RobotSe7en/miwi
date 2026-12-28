import { useId, useState } from 'react'
import {
  canDelegate,
  isCoordinator,
  defaultAgentPresets,
  memberNameProblem,
  providerRoles,
  sameConnection,
  type AgentPreset,
  type Member,
  type Room,
} from '../app/public'
import { FolderOpen } from './icons'
import { Avatar, Select, Failure, NameLabel, SettingsPane, useAction, type Dispatch } from './controls'
import { connectionLabel, providerProfile } from './providers'

type Props = {
  catalog: AgentPreset[]
  members: Member[]
  dispatch: Dispatch
  onClose: () => void
  saved?: (id: string) => void
  initial?: AgentPreset
  editing?: Member[]
  leadFor?: Room
  requireDelegation?: boolean
}

// Connecting a new account creates its first reusable role. The model and
// persona of every existing role stay untouched when a path changes.
export function ProviderForm({
  catalog,
  members,
  dispatch,
  onClose,
  saved,
  initial,
  editing,
  leadFor,
  requireDelegation,
}: Props) {
  const choices = (catalog.length ? catalog : defaultAgentPresets).filter(
    (p) => !requireDelegation || canDelegate(p),
  )
  const [preset, setPreset] = useState(initial ?? choices[0]!)
  const [linked] = useState(editing)
  const source = linked?.[0]
  const { driver, key } = preset
  const profile = providerProfile(driver)
  const local = driver === 'local'
  const [name, setName] = useState('')
  const [model, setModel] = useState('')
  const [executable, setExecutable] = useState(source?.executable ?? preset.executable ?? '')
  const [home, setHome] = useState(source?.home ?? '')
  const [args, setArgs] = useState((source ? source.args : preset.args)?.join('\n') ?? '')
  const [canWrite, setCanWrite] = useState(source?.canWrite ?? false)
  const { run, pending, error } = useAction()
  const fields = {
    driver,
    executable: executable.trim(),
    home: profile ? home.trim() || undefined : undefined,
    args:
      driver === 'acp'
        ? args
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    canWrite,
  }
  const role = name.trim() || preset.name
  const taken = memberNameProblem(members, role)
  const problem = !source && name ? taken : undefined
  const duplicate =
    !local &&
    !!fields.executable &&
    members.some(
      (m) =>
        !m.archived &&
        !linked?.some((row) => row.id === m.id) &&
        sameConnection(m, { ...fields, canWrite: m.canWrite }),
    )
  const valid =
    !pending &&
    (source ? !sameConnection(source, fields) : !taken) &&
    (local ? !!model.trim() : !!fields.executable) &&
    !duplicate
  const changed = source
    ? !sameConnection(source, fields)
    : !!(
        name.trim() ||
        model.trim() ||
        home.trim() ||
        canWrite ||
        executable.trim() !== (preset.executable ?? '') ||
        args.trim() !== (preset.args?.join('\n') ?? '')
      )
  const title = source ? '修改配置' : initial ? '接入 ' + initial.name : '接入供应商'
  const assistant = leadFor && isCoordinator(leadFor) ? leadFor.name : undefined
  const action = assistant ? '接入并用于' + assistant : undefined
  function change(next: AgentPreset) {
    setPreset(next)
    setExecutable(next.executable ?? '')
    setArgs(next.args?.join('\n') ?? '')
    setModel('')
    setHome('')
    setCanWrite(false)
  }
  return (
    <SettingsPane title={title} changed={changed} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          void run(async () => {
            const { driver, ...settings } = fields
            if (linked) {
              await dispatch({
                type: 'configureProvider',
                roles: providerRoles(linked),
                ...settings,
              })
            } else {
              const memberId = await dispatch({
                type: 'addMember',
                leadFor: leadFor?.id,
                ...settings,
                driver,
                name: role,
                description: preset.name,
                executable: fields.executable || undefined,
                model: model.trim() || undefined,
              })
              saved?.(memberId)
            }
            onClose()
          })
        }}
      >
        {source ? (
          <div className="identity">
            <Avatar member={source} />
            <div>
              <strong>
                {preset.name} · {connectionLabel(source)}
              </strong>
              <span>{linked!.map((m) => m.name).join('、')}</span>
            </div>
          </div>
        ) : (
          <div className="row">
            {!initial && (
              <label className="field">
                供应商
                <Select
                  aria-label="供应商"
                  value={key}
                  onChange={(event) => change(choices.find((p) => p.key === event.target.value)!)}
                >
                  {choices.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.name}
                      {p.executable && ' · 已找到'}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <label className="field">
              角色名称
              <input
                aria-label="角色名称"
                value={name}
                placeholder={taken && !name ? '输入新名称' : preset.name}
                aria-invalid={!!problem}
                aria-describedby={problem ? 'provider-name-problem' : undefined}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </div>
        )}
        {problem && (
          <p className="failure" role="alert" id="provider-name-problem">
            {problem}
          </p>
        )}
        {local ? (
          <label className="field">
            本机模型
            <input
              aria-label="模型"
              value={model}
              placeholder="Ollama 模型名"
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
        ) : (
          <>
            <PathField
              label="可执行文件"
              value={executable}
              set={setExecutable}
              pending={pending}
              choose={() =>
                void run(async () => {
                  const value = await window.room.chooseExecutable()
                  if (value) setExecutable(value)
                })
              }
            />
            <PathField
              label="配置目录"
              value={home}
              set={setHome}
              pending={pending}
              profile={profile}
              choose={() =>
                void run(async () => {
                  const value = await window.room.chooseDirectory()
                  if (value) setHome(value)
                })
              }
            />
            {driver === 'acp' && (
              <label className="field">
                启动参数
                <textarea
                  aria-label="启动参数"
                  className="compact code"
                  rows={Math.max(2, Math.min(5, args.split('\n').length))}
                  placeholder="每行一个参数，勿填口令"
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                />
              </label>
            )}
            <label className="tick">
              <input
                type="checkbox"
                checked={canWrite}
                onChange={(e) => setCanWrite(e.target.checked)}
              />
              允许在项目目录运行
            </label>
          </>
        )}
        <div className="settings-submit">
          {duplicate && (source || name || home) && (
            <p className="note" role="status">
              已添加相同的配置，可直接新建角色。
            </p>
          )}
          {source && !sameConnection(source, fields) && (
            <p className="note" role="status">
              更改会应用到以上 {linked!.length} 个角色，后续消息使用新上下文。
            </p>
          )}
          <Failure error={error} />
          <div className="action-row">
            <button type="button" className="btn subtle" disabled={pending} onClick={onClose}>
              取消
            </button>
            <button className="btn primary" disabled={!valid} title={action} aria-label={action}>
              {assistant ? (
                <NameLabel prefix="接入并用于" name={assistant} />
              ) : source ? (
                '保存配置'
              ) : leadFor ? (
                '接入并设为项目负责人'
              ) : (
                '接入供应商'
              )}
            </button>
          </div>
        </div>
      </form>
    </SettingsPane>
  )
}

function PathField({
  label,
  value,
  set,
  choose,
  pending,
  profile,
}: {
  label: string
  value: string
  set: (value: string) => void
  choose: () => void
  pending: boolean
  profile?: string
}) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id} title={profile}>
        {label}
      </label>
      <span className="row">
        <span className="provider-path">
          <input
            id={id}
            title={value || undefined}
            value={value}
            onChange={(e) => set(e.target.value)}
            placeholder={profile ? '当前用户配置' : '程序的绝对路径'}
            spellCheck={false}
          />
          {value && (
            <span className="truncate" aria-hidden="true" dir="rtl">
              <bdi dir="ltr">{value}</bdi>
            </span>
          )}
        </span>
        <button type="button" className="btn secondary" disabled={pending} onClick={choose}>
          <FolderOpen size={15} />
          {profile ? '选择目录' : '选择程序'}
        </button>
      </span>
    </div>
  )
}
