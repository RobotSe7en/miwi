import type { WorkspaceShortcut } from '../app/public.ts'

// Both native menu commands and key events delivered directly to the editor use these bindings.
const commands = [
  ['newThread', '新建聊天', 'N'],
  ['openProject', '打开项目…', 'O'],
  ['newProject', '新建项目…', 'Shift+N'],
  ['search', '搜索项目或成员', 'K'],
  ['compose', '聚焦输入框', 'L'],
  ['settings', '设置…', ','],
] as const satisfies readonly [WorkspaceShortcut, string, string][]

export function workspaceKey(event: KeyboardEvent) {
  const primary = process.platform === 'darwin' ? event.metaKey : event.ctrlKey
  if (!primary || event.altKey || (event.metaKey && event.ctrlKey) || event.isComposing) return
  const key = (event.shiftKey ? 'Shift+' : '') + event.key.toUpperCase()
  return commands.find((item) => item[2] === key)?.[0]
}

export function applicationMenu(
  send: (action: WorkspaceShortcut) => void,
): Electron.MenuItemConstructorOptions[] {
  const mac = process.platform === 'darwin'
  const items = commands.map(([id, label, key]) => ({
    id, label, accelerator: 'CmdOrCtrl+' + key, click: () => send(id),
  }))
  const settings = items.find(item=>item.id==='settings')!
  const appMenu: Electron.MenuItemConstructorOptions = {
    label: 'wim',
    submenu: [
      { role: 'about' }, { type: 'separator' }, settings, { type: 'separator' },
      { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' },
      { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
    ],
  }
  return [
    ...(mac ? [appMenu] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: '工作区',
      submenu: mac ? items.filter(item=>item!==settings) : items,
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]
}

export function selectionMenu(quote: () => void): Electron.MenuItemConstructorOptions[] {
  return [
    { label: '引用所选内容', click: quote },
    { role: 'copy', label: '复制' },
    { type: 'separator' },
    { role: 'selectAll', label: '全选' },
  ]
}

export function editMenu(): Electron.MenuItemConstructorOptions[] {
  return [
    { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' },
    { type: 'separator' },
    { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' },
    { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' },
  ]
}
