import { useEffect, useState } from 'react'
import { Check, Copy, Globe, Smartphone } from 'lucide-react'
import type { PhoneAction, PhoneState, Room } from '../app/public'
import { Dialog, Failure, useAction } from './controls'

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
      {!compact && text}
    </button>
  )
}

export function PairDialog({
  room,
  state,
  onUpdate,
  onClose,
}: {
  room: Room
  state: PhoneState
  onUpdate: (state: PhoneState) => void
  onClose: () => void
}) {
  const [certFile, setCertFile] = useState('')
  const [keyFile, setKeyFile] = useState('')
  const [origin, setOrigin] = useState('')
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
    <Dialog title="连接手机" onClose={onClose}>
      <div className="identity">
        <span className="symbol">
          <Smartphone size={21} />
        </span>
        <div>
          <strong>{room.name}</strong>
          <span>配对手机可查看消息和差异、派发任务及处理授权</span>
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
            <p className="note warning">本机调试地址，手机无法访问。</p>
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
                <p className="hint">
                  使用可入站的公网 IP 或域名。默认端口 41782，可选 1024–65535。
                  证书须匹配地址且受手机信任，私钥仅留本机。
                </p>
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
              <p>核对手机配对码</p>
              <div className="pair-code" aria-label="配对码">
                {state.pending}
              </div>
              <p className="hint">仅在两端号码一致时允许自己的手机连接。</p>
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
                  onClick={() => request({ type: 'allow' })}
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
              <p className="hint">关闭窗口仍会共享，停止共享后撤销配对。</p>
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
              <p className="hint">
                链接仅限本人使用。
                {state.expiresAt &&
                  '链接于 ' + new Date(state.expiresAt).toLocaleTimeString('zh-CN') + ' 失效。'}
              </p>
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
            <p className="hint">链接过期时请重新开启共享。</p>
          )}
          <div className="action-row">
            <button className="btn danger" disabled={pending} onClick={() => request({ type: 'stop' })}>
              停止共享
            </button>
          </div>
        </>
      )}
      <Failure error={error} />
    </Dialog>
  )
}
