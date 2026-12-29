import {
  app,
  session,
  safeStorage,
  BrowserWindow,
  ipcMain,
  utilityProcess,
  dialog,
  Menu,
  nativeTheme,
} from 'electron'
import { join } from 'node:path'
import { DraftVault } from './drafts.ts'
import { PhoneServer } from './phone.ts'
import { pickContext } from './files.ts'
import { applicationMenu, editMenu, selectionMenu } from './menu.ts'
import { parseRequest } from '../app/requests.ts'
import type { HostAction, PhoneAction } from '../app/public.ts'

let window: BrowserWindow | null = null
let host: Electron.UtilityProcess | undefined
let seq = 0
let closing = false
let quitting = false
let draftsActive = false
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
  let flushing = false
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) draftsActive = false
  })
  win.on('close', event => {
    if (!draftsActive || win.webContents.isCrashed()) return
    event.preventDefault()
    if (flushing) return
    flushing = true
    ipcMain.once('drafts:flushed', async (reply, safe) => {
      if (reply.sender !== win.webContents) return
      if (safe !== true) {
        const result = await dialog.showMessageBox(win, {
          type: 'warning', message: '草稿更改未保存，关闭后可能丢失新内容或重新显示已清空的草稿。',
          buttons: ['继续编辑', '仍然关闭'], defaultId: 0, cancelId: 0,
        })
        if (result.response !== 1) {
          quitting = flushing = false
          return
        }
      }
      draftsActive = false
      if (quitting) app.quit()
      else win.close()
    })
    win.webContents.send('drafts:flush')
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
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
    const vault = new DraftVault(join(app.getPath('userData'), 'drafts.bin'), {
      isAsyncEncryptionAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
      getSelectedStorageBackend: process.platform === 'linux'
        ? () => safeStorage.getSelectedStorageBackend() : undefined,
      encryptStringAsync: text => safeStorage.encryptStringAsync(text),
      decryptStringAsync: bytes => safeStorage.decryptStringAsync(bytes),
    })
    ipcMain.handle('drafts:load', async event => {
      if (event.sender !== window?.webContents) throw Error('未知窗口')
      draftsActive = true
      const result = await vault.load()
      return { seq:vault.sequence, ...result }
    })
    ipcMain.handle('drafts:save', (event, seq, data) => {
      if (event.sender !== window?.webContents) throw Error('未知窗口')
      return vault.save(seq, data)
    })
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
    ipcMain.handle('room:groupVersion',(event,roomId:string,kind:'board'|'plan',version:number)=>
      invoke(event,{type:'groupVersion',roomId,kind,version}))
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
  app.on('before-quit', event => {
    if (window && draftsActive && !window.webContents.isCrashed()) {
      event.preventDefault()
      quitting = true
      window.close()
      return
    }
    closing = true
    phone.stop()
    host?.kill()
  })
}
