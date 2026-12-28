import { expect, test, vi } from 'vitest'
import { applicationMenu, workspaceKey } from '../src/desktop/menu.ts'
test('系统菜单和输入框里的标准快捷键指向同一个设置入口', () => {
  const key = {
    key: ',',
    metaKey: process.platform === 'darwin',
    ctrlKey: process.platform !== 'darwin',
  } as KeyboardEvent
  expect(workspaceKey(key)).toBe('settings')
  expect(workspaceKey({ ...key, isComposing: true } as KeyboardEvent)).toBeUndefined()
  const open = vi.fn()
  const items = applicationMenu(open).flatMap((i) => (Array.isArray(i.submenu) ? i.submenu : []))
  const commands = items.filter((i) => i.id === 'settings')
  expect(commands).toHaveLength(1)
  expect(commands[0]?.accelerator).toBe('CmdOrCtrl+,')
  const click = commands[0]?.click as () => void
  click()
  expect(open).toHaveBeenCalledWith('settings')
})
