import { StrictMode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { AgentPreset, Snapshot } from '../app/public'
import { useLive } from './live'
import { receive } from './state'
import { Workspace } from './Workspace'
import './base.css'
import './layout.css'
import './conversation.css'
import './composer.css'
import './execution.css'
import './panels.css'
import './team.css'
import './settings.css'
import './mobile.css'
import './group.css'
import './inspector.css'
import './reply.css'

if (!window.room?.mobile && navigator.platform.startsWith('Mac')) {
  document.documentElement.classList.add('mac')
}
// On iOS the keyboard can resize only the visual viewport.
if (window.room?.mobile && window.visualViewport) {
  const viewport = window.visualViewport
  function fitKeyboard() {
    if (viewport.scale !== 1) return
    const root = document.documentElement
    root.style.setProperty('--viewport-height', viewport.height + 'px')
    root.style.setProperty('--viewport-top', viewport.offsetTop + 'px')
    root.classList.toggle('keyboard', window.innerHeight - viewport.height > 110)
  }
  viewport.addEventListener('resize', fitKeyboard)
  viewport.addEventListener('scroll', fitKeyboard)
  fitKeyboard()
}

function App() {
  const [catalog, setCatalog] = useState<AgentPreset[]>([])
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const live = useLive(snapshot?.entries)
  const [failure, setFailure] = useState('')
  const [scanError, setScanError] = useState('')
  const scan = useCallback(async () => {
    try {
      const agents = await window.room.discover?.()
      if (agents) setCatalog(agents)
      setScanError('')
      return agents
    } catch {
      setScanError('未能自动扫描本机程序')
    }
  }, [])

  useEffect(() => {
    if (!window.room) {
      setFailure('请在 wim 桌面应用中打开。')
      return
    }
    const unsubscribe = window.room.subscribe((event) => {
      setFailure('')
      setSnapshot((current) => receive(current, event))
    })
    let active = true
    async function start() {
      try {
        await window.room.load()
      } catch {
        if (active) setFailure('暂时无法读取本机项目。')
        return
      }
      if (active) await scan()
    }
    void start()
    return () => {
      active = false
      unsubscribe()
    }
  }, [scan])

  if (!snapshot) {
    return (
      <div className="launch" role="status">
        {failure || '正在打开本机项目…'}
        {failure && (
          <button className="btn secondary" onClick={() => location.reload()}>
            重新连接
          </button>
        )}
      </div>
    )
  }
  return (
    <Workspace
      catalog={catalog}
      onScan={scan}
      scanError={scanError}
      live={live}
      snapshot={snapshot}
      dispatch={window.room.dispatch}
    />
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
