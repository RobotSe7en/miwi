import { contextBridge, ipcRenderer } from 'electron'
import type { RoomAPI } from '../app/public.ts'

function subscribe<T>(channel: string, receive: (data: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, data: T) => receive(data)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}
const api: RoomAPI = {
  onPhone: (receive) => subscribe('phone:state', receive),
  phone: (action) => ipcRenderer.invoke('phone:control', action),
  load: () => ipcRenderer.invoke('room:load'),
  dispatch: async (command, requestId = crypto.randomUUID()) => {
    await ipcRenderer.invoke('room:dispatch', { requestId, command })
    return requestId
  },
  subscribe: (receive) => subscribe('room:changed', receive),
  subscribeLive: (receive) => subscribe('room:live', receive),
  answer: (entryId, allow, requestId) => ipcRenderer.invoke('room:answer', entryId, allow, requestId),
  capabilities: (memberId) => ipcRenderer.invoke('room:capabilities', memberId),
  probe: (memberId) => ipcRenderer.invoke('room:probe', memberId),
  chooseDirectory: () => ipcRenderer.invoke('room:choose', 'openDirectory'),
  chooseExecutable: () => ipcRenderer.invoke('room:choose', 'openFile'),
  inspect: (path) => ipcRenderer.invoke('room:inspect', path),
  pickContext: (roomId) => ipcRenderer.invoke('room:context', roomId),
  open: (entryId, target) => ipcRenderer.invoke('room:open', entryId, target),
}
contextBridge.exposeInMainWorld('room', api)
