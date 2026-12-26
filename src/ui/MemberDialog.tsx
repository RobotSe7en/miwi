import { useState } from 'react'
import { Archive, Cable, FolderOpen } from 'lucide-react'
import type { Driver, Member } from '../app/public'
import { Avatar, Dialog, Failure, type Dispatch, useAction } from './controls'

type Preset = { name: string; driver: Driver; args?: string[] }
const presets: Record<string, Preset> = {
  codex: { name: 'Codex', driver: 'codex' },
  agy: {
    name: 'Antigravity',
    driver: 'acp',
    args: ['acp', '--process-per-session', '--sandbox', '--disable-telemetry'],
  },
  opencode: { name: 'OpenCode', driver: 'acp', args: ['acp'] },
  grok: { name: 'Grok Build', driver: 'acp', args: ['--no-auto-update', 'agent', 'stdio'] },
  acp: { name: '自定义 ACP', driver: 'acp' },
  pi: { name: 'Pi', driver: 'pi' },
  claude: { name: 'Claude Code', driver: 'claude' },
  copilot: { name: 'GitHub Copilot', driver: 'copilot' },
  local: { name: 'Ollama', driver: 'local' },
}

type Props = { dispatch: Dispatch; onClose: () => void }

export function AddMember({ dispatch, onClose, leadFor }: Props & { leadFor?: string }) {
  const [key, setKey] = useState('codex')
  const preset = presets[key]!
  const { driver } = preset
  const [name, setName] = useState('')
  const [model, setModel] = useState('')
  const [executable, setExecutable] = useState('')
  const [args, setArgs] = useState('')
  const [home, setHome] = useState('')
  const [canWrite, setCanWrite] = useState(false)
  const { run, pending, error } = useAction()
  const local = driver === 'local'
  const profile =
    driver === 'codex'
      ? 'CODEX_HOME'
      : driver === 'pi'
        ? 'PI_CODING_AGENT_DIR'
        : driver === 'acp'
          ? 'HOME'
          : driver === 'claude'
            ? 'CLAUDE_CONFIG_DIR'
            : driver === 'copilot'
              ? 'COPILOT_HOME'
              : ''
  const valid = local ? model.trim() : executable.trim()

  return (
    <Dialog title={leadFor ? '接入主控' : '添加成员'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid) return
          void run(async () => {
            const memberId = await dispatch({
              type: 'addMember',
              driver,
              name: name.trim() || preset.name,
              description: preset.name,
              executable: executable.trim() || undefined,
              args:
                driver === 'acp'
                  ? args
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean)
                  : undefined,
              home: profile ? home.trim() || undefined : undefined,
              model: model.trim() || undefined,
              canWrite,
            })
            if (leadFor) {
              try {
                await dispatch({ type: 'setLead', roomId: leadFor, memberId })
              } catch {
                throw Error('成员已保存，请关闭窗口后从项目顶部切换主控。')
              }
            }
            onClose()
          })
        }}
      >
        <div className="row">
          <label className="field">
            接入方式
            <select
              aria-label="接入方式"
              value={key}
              onChange={(e) => {
                const next = e.target.value
                setKey(next)
                setExecutable('')
                setArgs(presets[next]?.args?.join('\n') ?? '')
                setModel('')
                setHome('')
                setCanWrite(false)
              }}
            >
              {Object.entries(presets).map(([id, p]) => (
                <option key={id} value={id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            成员名称
            <input
              aria-label="成员名称"
              value={name}
              maxLength={56}
              placeholder={preset.name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </div>
        {!local && (
          <label className="field">
            可执行文件
            <div className="row">
              <input
                aria-label="可执行文件"
                placeholder="程序的绝对路径"
                value={executable}
                onChange={(e) => setExecutable(e.target.value)}
              />
              <button
                className="btn secondary"
                type="button"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    const value = await window.room.chooseExecutable()
                    if (value) setExecutable(value)
                  })
                }
              >
                <FolderOpen size={15} />
                选择程序
              </button>
            </div>
          </label>
        )}
        <label className="field">
          模型
          <input
            aria-label="模型"
            value={model}
            placeholder={local ? '填写已安装的模型名' : '使用默认模型'}
            onChange={(e) => setModel(e.target.value)}
          />
        </label>
        {profile && (
          <details key={key} open={key === 'acp'}>
            <summary>账号配置{driver === 'acp' ? '与启动参数' : ''}</summary>
            <label className="field">
              配置目录 · {profile}
              <div className="row">
                <input
                  aria-label="配置目录"
                  value={home}
                  onChange={(e) => setHome(e.target.value)}
                  placeholder="当前用户配置"
                />
                <button
                  type="button"
                  className="btn secondary"
                  disabled={pending}
                  onClick={() =>
                    void run(async () => {
                      const value = await window.room.chooseDirectory()
                      if (value) setHome(value)
                    })
                  }
                >
                  选择目录
                </button>
              </div>
            </label>
            {driver === 'acp' && (
              <label className="field">
                启动参数
                <textarea
                  aria-label="启动参数"
                  className="compact code"
                  rows={2}
                  placeholder="每行一个参数，勿填口令"
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                />
              </label>
            )}
          </details>
        )}
        <label className="tick">
          <input type="checkbox" checked={canWrite} onChange={(e) => setCanWrite(e.target.checked)} />
          允许接收实施任务
        </label>
        {canWrite && (
          <p className="note">
            {driver === 'codex'
              ? '批准后可读写工作区，默认使用独立副本。'
              : '批准后将补丁写入独立工作区。'}
          </p>
        )}
        <p className="hint">
          {local
            ? '本机 Ollama · 127.0.0.1:11434'
            : driver === 'claude'
              ? '启动前配置 ANTHROPIC_API_KEY，勿在此填写密钥。'
              : '仅使用可信程序，勿填写凭据。模型提供方可能收到消息和代码。'}
        </p>
        <Failure error={error} />
        <div className="action-row">
          <button className="btn subtle" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={pending || !valid}>
            {leadFor ? '保存并设为主控' : '保存成员'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function MemberDetails({ member, dispatch, onClose }: Props & { member: Member }) {
  const { run, error, pending } = useAction()
  const [probe, setProbe] = useState('')
  const [archiving, setArchiving] = useState(false)
  return (
    <Dialog title="成员信息" onClose={onClose}>
      <div className="identity">
        <Avatar member={member} />
        <div>
          <strong>{member.name}</strong>
          <span>
            {member.description} · {member.model || '默认模型'} ·{' '}
            {member.canWrite ? '可实施' : '未启用实施'}
          </span>
        </div>
      </div>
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
          <p className="hint">更换账号请添加新成员。</p>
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
          <p className="note warning">从所有项目移除此成员，保留历史。</p>
          <div className="action-row">
            <button className="btn subtle" onClick={() => setArchiving(false)}>
              取消
            </button>
            <button
              className="btn danger"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  await dispatch({ type: 'archive', memberId: member.id })
                  onClose()
                })
              }
            >
              确认归档
            </button>
          </div>
        </>
      ) : (
        <div className="action-row">
          <button className="btn subtle" disabled={pending} onClick={() => setArchiving(true)}>
            <Archive size={15} />
            归档成员
          </button>
          {window.room.capabilities && (
            <button
              className="btn secondary"
              disabled={pending}
              onClick={() =>
                void run(async () => {
                  setProbe('')
                  setProbe(await window.room.capabilities!(member.id))
                })
              }
            >
              检测能力
            </button>
          )}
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
    </Dialog>
  )
}
