import {
  app,
  session,
  BrowserWindow,
  ipcMain,
  utilityProcess,
  dialog,
  Menu,
  nativeTheme,
  shell,
} from 'electron'
import { join } from 'node:path'
import { PhoneServer } from './phone.ts'
import { pickContext } from './files.ts'
import { applicationMenu, editMenu, selectionMenu } from './menu.ts'
import { parseRequest, parseUserInputReply } from '../app/requests.ts'
import { externalLink, type HostAction, type PhoneAction } from '../app/public.ts'

// The local UI needs no stored credentials. Keep Chromium off the macOS login keychain.
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain')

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
    { serviceName: 'wim Agent Host' },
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
    for (const call of pending.values()) call.reject(new Error('Agent 进程已关闭，请重新连接'))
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#171717' : '#ffffff',
    ...(process.platform === 'darwin' && {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 24, y: 25 },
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
  win.webContents.setWindowOpenHandler(({ url, disposition }) => {
    const link = externalLink(url)
    if (link && ['foreground-tab', 'background-tab', 'new-window'].includes(disposition))
      void shell.openExternal(link).catch(() => dialog.showErrorBox('无法打开链接', link))
    return { action: 'deny' }
  })
  win.webContents.on('context-menu', (_, params) => {
    if (params.isEditable) Menu.buildFromTemplate(editMenu()).popup({window:win})
    else if (params.selectionText)
      Menu.buildFromTemplate([{role:'copy',label:'复制'},{role:'selectAll',label:'全选'}]).popup({window:win})
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.on('closed', () => {
    window = null
  })
  void win.loadFile(join(__dirname, '../ui/index.html'))
}

// Headless tests use a fresh, isolated profile without a desktop session.
const isolated =
  app.commandLine.getSwitchValue('ozone-platform') === 'headless' &&
  app.commandLine.hasSwitch('user-data-dir')
if (!isolated && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(() => {
    if (!app.isPackaged) app.dock?.setIcon(join(__dirname, '../ui/icon-512.png'))
    const menu = applicationMenu((action) => window?.webContents.send('room:shortcut', action))
    Menu.setApplicationMenu(Menu.buildFromTemplate(menu))
    session.defaultSession.setSpellCheckerEnabled(false)
    if (process.platform !== 'darwin') session.defaultSession.setSpellCheckerLanguages([])
    if (process.platform === 'darwin')
      process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].join(':')
    ipcMain.handle('room:selection', (event) => {
      if (!window || event.sender !== window.webContents) throw Error('未知窗口')
      const win = window
      return new Promise<boolean>(resolve => {
        const menu = Menu.buildFromTemplate(selectionMenu(() => resolve(true)))
        menu.popup({window:win,callback:() => resolve(false)})
      })
    })
    ipcMain.handle('room:discover', (event) => invoke(event, { type: 'discover' }))
    ipcMain.handle('room:load', (event) => invoke(event, { type: 'load' }))
    ipcMain.handle('room:steps', (event, entryId: string) =>
      invoke(event, { type: 'steps', entryId }),
    )
    ipcMain.handle('room:choose', async (event, kind: 'openFile' | 'openDirectory') => {
      if (event.sender !== window?.webContents) throw new Error('未知窗口')
      const result = await dialog.showOpenDialog({ properties: [kind] })
      return result.filePaths[0]
    })
    ipcMain.handle('room:refresh', (event, roomId: string) =>
      invoke(event, { type: 'refresh', roomId }),
    )
    ipcMain.handle('room:projectItem', (event, roomId: string, path: string) =>
      invoke(event, { type: 'projectItem', roomId, path }),
    )
    ipcMain.handle('room:changes', (event, roomId: string, file: unknown) => {
      if (
        file !== undefined &&
        (typeof file !== 'string' || !file.length || file.length > 4096 || file.includes('\0'))
      )
        throw new Error('无效的文件名')
      return invoke(event, { type: 'changes', roomId, file })
    })
    ipcMain.handle('room:inspect', (event, path: string) =>
      invoke(event, { type: 'inspect', path }),
    )
    ipcMain.handle('room:probe', (event, memberId: string) =>
      invoke(event, { type: 'probe', memberId }),
    )
    ipcMain.handle('room:models', (event, memberId: string) =>
      invoke(event, { type: 'models', memberId }),
    )
    ipcMain.handle('room:respond', (event, entryId: string, reply: unknown, requestId: string) =>
      invoke(event, { type: 'respond', entryId, reply: parseUserInputReply(reply), requestId }),
    )
    ipcMain.handle('room:answer', (event, entryId: string, allow: boolean, requestId: string) =>
      invoke(event, { type: 'answer', entryId, allow: allow === true, requestId }),
    )
    ipcMain.handle('room:context', async (event, roomId: string) =>
      pickContext((await invoke(event, { type: 'context', roomId })) as string),
    )
    ipcMain.handle('room:dispatch', (event, input: unknown) => {
      return invoke(event, { type: 'dispatch', request: parseRequest(input) })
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
