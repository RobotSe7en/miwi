import { contextBridge, ipcRenderer } from 'electron'
import type { RoomAPI } from '../app/public.ts'
import { workspaceKey } from './menu.ts'

function subscribe<T>(channel: string, receive: (data: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, data: T) => receive(data)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

const api: RoomAPI = {
  selectionMenu: () => ipcRenderer.invoke('room:selection'),
  onShortcut(receive) {
    const unsubscribe = subscribe('room:shortcut', receive)
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      const action = workspaceKey(event)
      if (!action) return
      event.preventDefault()
      receive(action)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      unsubscribe()
    }
  },
  onPhone: (receive) => subscribe('phone:state', receive),
  phone: (action) => ipcRenderer.invoke('phone:control', action),
  discover: () => ipcRenderer.invoke('room:discover'),
  load: () => ipcRenderer.invoke('room:load'),
  dispatch: async (command, requestId = crypto.randomUUID()) => {
    await ipcRenderer.invoke('room:dispatch', { requestId, command })
    return requestId
  },
  subscribe: (receive) => subscribe('room:changed', receive),
  subscribeLive: (receive) => subscribe('room:live', receive),
  steps: (entryId) => ipcRenderer.invoke('room:steps', entryId),
  respond: (entryId, reply, requestId) =>
    ipcRenderer.invoke('room:respond', entryId, reply, requestId),
  answer: (entryId, allow, requestId) =>
    ipcRenderer.invoke('room:answer', entryId, allow, requestId),
  probe: (memberId) => ipcRenderer.invoke('room:probe', memberId),
  models: (memberId) => ipcRenderer.invoke('room:models', memberId),
  chooseDirectory: () => ipcRenderer.invoke('room:choose', 'openDirectory'),
  chooseExecutable: () => ipcRenderer.invoke('room:choose', 'openFile'),
  projectItem: (roomId, path) => ipcRenderer.invoke('room:projectItem', roomId, path),
  changes: (roomId, file) => ipcRenderer.invoke('room:changes', roomId, file),
  refresh: (roomId) => ipcRenderer.invoke('room:refresh', roomId),
  inspect: (path) => ipcRenderer.invoke('room:inspect', path),
  pickContext: (roomId) => ipcRenderer.invoke('room:context', roomId),
}
contextBridge.exposeInMainWorld('room', api)
