import { useEffect, useState } from 'react'
import { Check, ChevronRight, Copy, Globe, Smartphone } from './icons'
import type { PhoneAction, PhoneState } from '../app/public'
import type { Thread } from './workspace-view'
import { SettingsPane, Failure, useAction } from './controls'

const loopback = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i

export function usePairing() {
  const [state, setState] = useState<PhoneState>({ active: false })
  const [online, setOnline] = useState(true)
  useEffect(() => {
    if (window.room.mobile) return window.room.onConnection?.(setOnline)
    const unsubscribe = window.room.onPhone?.(setState)
    window.room
      .phone?.({ type: 'status' })
      .then(setState)
      .catch(() => {})
    return unsubscribe
  }, [])
  return { state, setState, online }
}

export function PairTrigger({
  state,
  onClick,
  compact = false,
}: {
  state: PhoneState
  onClick: () => void
  compact?: boolean
}) {
  const text = state.pending
    ? '确认手机配对'
    : state.connected
      ? '手机已连接'
      : state.active
        ? '等待手机连接'
        : '连接手机'
  return (
    <button
      className={(compact ? 'icon' : 'pair-trigger') + (state.active ? ' sharing' : '')}
      aria-label={text}
      title={text}
      onClick={onClick}
    >
      <Smartphone size={17} />
      {!compact && (
        <>
          {text}
          <ChevronRight size={14} />
        </>
      )}
    </button>
  )
}

export function PairDialog({
  thread: { room, title, defaultTitle },
  state,
  onUpdate,
  onClose,
}: {
  thread: Thread
  state: PhoneState
  onUpdate: (state: PhoneState) => void
  onClose: () => void
}) {
  const [certFile, setCertFile] = useState('')
  const [keyFile, setKeyFile] = useState('')
  const [origin, setOrigin] = useState('')
  const [includeContacts, setIncludeContacts] = useState(false)
  useEffect(() => setIncludeContacts(false), [state.pending])
  const local = loopback.test(origin.trim())
  const [copied, setCopied] = useState(false)
  const { run, pending, error } = useAction()

  function request(action: PhoneAction) {
    void run(async () => {
      const update = await window.room.phone!(action)
      onUpdate(update)
      setCopied(false)
    })
  }

  function fileInput(label: string, value: string, setValue: (value: string) => void) {
    return (
      <div className="field">
        {label}
        <div className="row">
          <input aria-label={label} readOnly value={value} placeholder="本机 PEM 文件" />
          <button
            className="btn secondary"
            aria-label={'选择' + label}
            disabled={pending}
            onClick={() =>
              void run(async () => {
                const path = await window.room.chooseExecutable()
                if (path) setValue(path)
              })
            }
          >
            选文件
          </button>
        </div>
      </div>
    )
  }
  return (
    <SettingsPane title="连接手机" onClose={onClose}>
      <div className="identity">
        <span className="symbol">
          <Smartphone size={21} />
        </span>
        <div>
          <strong>{title}</strong>
          {title !== room.name && <span title={room.project?.root}>{room.name}</span>}
          {defaultTitle && defaultTitle !== title && <span>手机端 · {defaultTitle}</span>}
        </div>
      </div>
      {!state.active ? (
        <>
          <label className="field">
            公网地址
            <input
              aria-label="公网地址"
              placeholder="https://203.0.113.8:41782"
              type="url"
              value={origin}
              disabled={pending}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setOrigin(e.target.value)}
            />
          </label>
          {local ? (
            <p className="warning">仅限本机</p>
          ) : (
            <>
              <div className="preferences">
                {fileInput('证书链', certFile, setCertFile)}
                {fileInput('私钥', keyFile, setKeyFile)}
              </div>
              <details>
                <summary>
                  <Globe size={16} />
                  公网直连要求
                </summary>
                <dl className="metadata">
                  <dt>地址</dt>
                  <dd>公网 IP 或域名</dd>
                  <dt>端口</dt>
                  <dd>1024–65535 · 默认 41782</dd>
                  <dt>证书</dt>
                  <dd>地址匹配且手机信任</dd>
                </dl>
              </details>
            </>
          )}
          <div className="action-row">
            <button className="btn subtle" onClick={onClose}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={pending || !origin.trim() || (!local && (!certFile || !keyFile))}
              onClick={() =>
                request({
                  type: 'start',
                  roomId: room.id,
                  origin: origin.trim(),
                  certFile: local ? undefined : certFile,
                  keyFile: local ? undefined : keyFile,
                })
              }
            >
              {pending ? '正在开启…' : '开启连接'}
            </button>
          </div>
        </>
      ) : (
        <>
          {state.pending ? (
            <div className="pair-body">
              <strong>两端配对码一致吗？</strong>
              <div className="pair-code" aria-label="配对码">
                {state.pending}
              </div>
              <p>手机可查看这条聊天、让成员修改项目，并允许或拒绝操作。</p>
              <label className="tick">
                同时共享成员单聊
                <input
                  type="checkbox"
                  checked={includeContacts}
                  onChange={(event) => setIncludeContacts(event.target.checked)}
                />
              </label>
              <div className="row">
                <button
                  className="btn secondary"
                  disabled={pending}
                  onClick={() => request({ type: 'deny' })}
                >
                  拒绝配对
                </button>
                <button
                  className="btn primary"
                  disabled={pending}
                  onClick={() => request({ type: 'allow', includeContacts })}
                >
                  允许配对
                </button>
              </div>
            </div>
          ) : state.connected ? (
            <div className="pair-body">
              <span className="paired">
                <Check size={26} />
              </span>
              <strong>手机已连接</strong>
              <span>{state.includeContacts ? '当前聊天和成员单聊' : '仅当前聊天'}</span>
            </div>
          ) : state.url ? (
            <div className="pair-body">
              {state.qr && !loopback.test(state.url) && (
                <img className="pair-qr" src={state.qr} alt="手机配对二维码" />
              )}
              <strong>
                {loopback.test(state.url)
                  ? '仅限本机浏览器调试'
                  : state.qr
                    ? '用手机扫描二维码'
                    : '用手机浏览器打开链接'}
              </strong>
              {state.expiresAt && (
                <time>{new Date(state.expiresAt).toLocaleTimeString('zh-CN')} 失效</time>
              )}
              <div className="row pair-link">
                <input
                  aria-label="手机连接地址"
                  value={state.url}
                  readOnly
                  onFocus={(e) => e.target.select()}
                />
                <button
                  className="btn secondary"
                  disabled={pending}
                  onClick={() =>
                    void run(async () => {
                      await navigator.clipboard.writeText(state.url!)
                      setCopied(true)
                    })
                  }
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? '已复制' : '复制链接'}
                </button>
              </div>
            </div>
          ) : (
            <p role="status">链接已失效</p>
          )}
          <div className="action-row">
            <button
              className="btn danger"
              disabled={pending}
              onClick={() => request({ type: 'stop' })}
            >
              停止共享
            </button>
          </div>
        </>
      )}
      <Failure error={error} />
    </SettingsPane>
  )
}
