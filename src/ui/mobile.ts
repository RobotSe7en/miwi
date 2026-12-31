import type { RoomAPI, RoomUpdate, LiveEvent } from '../app/public'
import { mobileDispatch } from './mobile-dispatch'
import './pair.css'

const status = document.querySelector('#status')!
const pin = document.querySelector('#pin')!
const form = document.querySelector('form')!
const invite = location.hash.slice(1)
history.replaceState(null, '', '/')
// Scanning the next QR code in a tab that just disconnected can change only
// the fragment. Start clean so the previous pairing cannot retain its scope.
window.addEventListener('hashchange', () => {
  if (location.hash && document.body.classList.contains('pairing')) location.reload()
})
if ('serviceWorker' in navigator)
  void navigator.serviceWorker.register('/sw.js').catch(() => {
    /* Installation is optional. */
  })

async function api(route: string, input?: unknown) {
  const response = await fetch(
    '/api/' + route,
    input === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        },
  )
  if (response.status === 403) throw Error('配对已失效，请重新扫描电脑端的二维码。')
  const result = await response.json()
  if (!response.ok) throw Error(result.error || '操作失败')
  return result
}

const listeners = new Set<(event: RoomUpdate) => void>()
const streams = new Set<(event: LiveEvent) => void>()
const online = new Set<(up: boolean) => void>()
function listen<T>(set: Set<(event: T) => void>, cb: (event: T) => void) {
  set.add(cb)
  return () => {
    set.delete(cb)
  }
}
let events: EventSource
const desktopOnly = async (): Promise<never> => {
  throw Error('请在电脑端操作')
}

function end(message = '连接已结束。请在电脑上重新开启共享。') {
  events?.close()
  document.body.classList.add('pairing')
  document.body.replaceChildren()
  const box = document.createElement('div')
  box.id = 'pair'
  box.textContent = message
  document.body.append(box)
}

const dispatch = mobileDispatch((request) => api('dispatch', request))
const bridge: RoomAPI = {
  mobile: true,
  async load() {
    events?.close()
    const source = new EventSource('/api/events')
    events = source
    source.addEventListener('room', (e) => {
      if (source !== events) return
      const update: RoomUpdate = JSON.parse(e.data)
      dispatch.observe(update.entries)
      listeners.forEach((receive) => receive(update))
    })
    source.addEventListener('live', (e) => streams.forEach((f) => f(JSON.parse(e.data))))
    source.addEventListener('closed', () => end())
    source.addEventListener('replaced', () => end('此项目已在另一个窗口打开。'))
    source.onopen = () => online.forEach((f) => f(true))
    source.onerror = () => {
      if (events !== source) return
      if (source.readyState === EventSource.CLOSED) end()
      else online.forEach((f) => f(false))
    }
  },
  subscribe: (cb) => listen(listeners, cb),
  subscribeLive: (cb) => listen(streams, cb),
  steps: (entryId) => api('steps', { entryId }),
  onConnection: (cb) => listen(online, cb),
  dispatch,
  async answer(entryId, allow, requestId) {
    await api('answer', { entryId, allow, requestId })
  },
  async respond(entryId, reply, requestId) {
    await api('respond', { entryId, reply, requestId })
  },
  async disconnect() {
    try {
      await api('disconnect', {})
    } catch {
      throw Error('未能断开，请检查连接后重试。')
    }
    end()
  },
  inspect: desktopOnly,
  probe: desktopOnly,
  chooseDirectory: desktopOnly,
  chooseExecutable: desktopOnly,
  pickContext: desktopOnly,
}

async function pair(invite?: string) {
  try {
    form.hidden = true
    const state = invite ? await api('pair', { invite }) : await api('status')
    if (state.pending) {
      status.textContent = '请核对电脑上的配对码，并在电脑上允许连接。'
      pin.textContent = state.pending
      setTimeout(() => void pair(), 1300)
      return
    }
    if (!state.connected) throw Error('请在电脑上发起配对。')
    bridge.includeContacts = state.includeContacts === true
    window.room = bridge
    await import('./main')
    document.body.classList.remove('pairing')
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : '请检查电脑上的共享状态'
    pin.textContent = ''
    form.hidden = false
  }
}
form.onsubmit = (e) => {
  e.preventDefault()
  const input = form.querySelector('input')!
  const value = input.value.trim().split('#').at(-1)
  input.value = ''
  void pair(value)
}
void pair(invite)
