import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Snapshot } from '../app/public'
import { useLive } from './live'
import { receive } from './state'
import { Workspace } from './Workspace'
import './base.css'
import './layout.css'
import './conversation.css'
import './composer.css'
import './panels.css'
import './mobile.css'

if (!window.room?.mobile && navigator.platform.startsWith('Mac')) {
  document.documentElement.classList.add('mac')
}
// On iOS the keyboard can resize only the visual viewport.
if (window.room?.mobile && window.visualViewport) {
  const viewport = window.visualViewport
  function fitKeyboard() {
    if (viewport.scale !== 1) return
    document.documentElement.style.setProperty('--viewport-height', viewport.height + 'px')
  }
  viewport.addEventListener('resize', fitKeyboard)
  fitKeyboard()
}

function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const live = useLive(snapshot?.entries)
  const [failure, setFailure] = useState('')

  useEffect(() => {
    if (!window.room) {
      setFailure('请在 Miwi 桌面应用中打开。')
      return
    }
    const unsubscribe = window.room.subscribe((event) => {
      setFailure('')
      setSnapshot((current) => receive(current, event))
    })
    window.room.load().catch(() => setFailure('暂时无法读取本机项目。'))
    return unsubscribe
  }, [])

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
  return <Workspace live={live} snapshot={snapshot} dispatch={window.room.dispatch} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
