import { existsSync } from 'node:fs'
import { app, session, BrowserWindow, ipcMain, utilityProcess, dialog, shell } from 'electron'
import { join } from 'node:path'
import { PhoneServer } from './phone.ts'
import { pickContext } from './files.ts'
import { openEntry } from './open.ts'
import { requestSchema } from '../app/requests.ts'
import type { HostAction, OpenTarget, PhoneAction } from '../app/public.ts'

let window: BrowserWindow | null = null
let host: Electron.UtilityProcess | undefined
let seq = 0
let closing = false
const pending = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (err: Error) => void }
>()

const phone = new PhoneServer(join(__dirname, '../ui'), post, (state) =>
  window?.webContents.send('phone:state', state),
)

function startHost() {
  let ready = false
  const child = utilityProcess.fork(
    join(__dirname, '../host/main.cjs'),
    [join(app.getPath('userData'), 'rooms.sqlite')],
    { serviceName: 'Miwi Tasks' },
  )
  child.on('message', ({ seq, state, error, live, value }) => {
    if (live) {
      window?.webContents.send('room:live', live)
      phone.live(live)
    }
    if (state) {
      ready = true
      window?.webContents.send('room:changed', state)
      phone.update(state)
    }
    if (seq === undefined) return
    const reply = pending.get(seq)
    pending.delete(seq)
    if (error) reply?.reject(new Error(error))
    else reply?.resolve(value)
  })
  child.on('exit', () => {
    host = undefined
    phone.stop()
    for (const call of pending.values()) call.reject(new Error('任务进程已关闭，请重新连接'))
    pending.clear()
    // Recover a previously responsive host once. A failed startup does not loop.
    if (ready && !closing && window) void post({ type: 'load' }).catch(() => window?.reload())
  })
  return child
}

function invoke(event: Electron.IpcMainInvokeEvent, action: HostAction) {
  if (event.sender !== window?.webContents) throw new Error('未知窗口')
  return post(action)
}
function post(action: HostAction) {
  host ??= startHost()
  const id = ++seq
  return new Promise<unknown>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    host!.postMessage({ seq: id, action })
  })
}

function showRoom() {
  if (window) {
    window.show()
    return
  }
  const win = new BrowserWindow({
    width: 1220,
    height: 800,
    minWidth: 840,
    minHeight: 600,
    icon: process.platform === 'linux' ? join(__dirname, '../ui/icon-512.png') : undefined,
    backgroundColor: process.platform === 'darwin' ? '#00000000' : '#f4f8ff',
    ...(process.platform === 'darwin' && {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 19, y: 24 },
      vibrancy: 'sidebar' as const,
    }),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      spellcheck: false, // Avoid background dictionary downloads on a new profile.
      nodeIntegration: false,
      sandbox: true,
      preload: join(__dirname, 'preload.cjs'),
    },
  })
  window = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.on('closed', () => {
    window = null
  })
  void win.loadFile(join(__dirname, '../ui/index.html'))
}

// Keep the old profile in place. Existing worktrees store absolute paths.
if (
  !app.commandLine.hasSwitch('user-data-dir') &&
  !existsSync(join(app.getPath('userData'), 'rooms.sqlite'))
) {
  const old = ['Relayroom', 'relayroom']
    .map((name) => join(app.getPath('appData'), name))
    .find((folder) => existsSync(join(folder, 'rooms.sqlite')))
  if (old) app.setPath('userData', old)
}

// Headless tests use a fresh, isolated profile without a desktop session.
const isolated =
  app.commandLine.getSwitchValue('ozone-platform') === 'headless' &&
  app.commandLine.hasSwitch('user-data-dir')
if (!isolated && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(() => {
    session.defaultSession.setSpellCheckerEnabled(false)
    if (process.platform !== 'darwin') session.defaultSession.setSpellCheckerLanguages([])
    if (process.platform === 'darwin')
      process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].join(':')
    ipcMain.handle('room:load', (event) => invoke(event, { type: 'load' }))
    ipcMain.handle('room:choose', async (event, kind: 'openFile' | 'openDirectory') => {
      if (event.sender !== window?.webContents) throw new Error('未知窗口')
      const result = await dialog.showOpenDialog({ properties: [kind] })
      return result.filePaths[0]
    })
    ipcMain.handle('room:inspect', (event, path: string) =>
      invoke(event, { type: 'inspect', path }),
    )
    ipcMain.handle('room:capabilities', (event, memberId: string) =>
      invoke(event, { type: 'capabilities', memberId }),
    )
    ipcMain.handle('room:probe', (event, memberId: string) =>
      invoke(event, { type: 'probe', memberId }),
    )
    ipcMain.handle('room:answer', (event, entryId: string, allow: boolean, requestId: string) =>
      invoke(event, { type: 'answer', entryId, allow: allow === true, requestId }),
    )
    ipcMain.handle('room:context', async (event, roomId: string) =>
      pickContext((await invoke(event, { type: 'context', roomId })) as string),
    )
    ipcMain.handle('room:open', (event, entryId: string, target: OpenTarget) =>
      openEntry(entryId, target, (action) => invoke(event, action), shell),
    )
    ipcMain.handle('room:dispatch', (event, input: unknown) => {
      const request = requestSchema.safeParse(input)
      if (!request.success) throw new Error('请检查输入内容和接收成员')
      return invoke(event, { type: 'dispatch', request: request.data })
    })
    ipcMain.handle('phone:control', (event, action: PhoneAction) => {
      if (event.sender !== window?.webContents) throw new Error('未知窗口')
      return phone.control(action)
    })
    showRoom()
    app.on('activate', showRoom)
    app.on('second-instance', showRoom)
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', () => {
    closing = true
    phone.stop()
    host?.kill()
  })
}
