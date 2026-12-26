import { expect, test, vi } from 'vitest'
import { openEntry } from '../src/desktop/open.ts'

const directory = '/work/中文 &prompt=private#branch'
const claim = { type: 'directory', entryId: 'task', target: 'official' }
function fixture() {
  const invoke = vi.fn(async () => directory)
  const shell = { openExternal: vi.fn(async () => {}), openPath: vi.fn(async () => '') }
  return { invoke, shell }
}

test('官方应用交接仅传已确认的目录，特殊字符不能注入其他参数', async () => {
  const { invoke, shell } = fixture()
  await openEntry('task', 'official', invoke, shell)
  expect(invoke.mock.calls).toEqual([[claim]])
  expect(shell.openExternal.mock.calls).toEqual([['codex://new?path=' + encodeURIComponent(directory)]])
})

test('仅打开应用时保留任务占用，深链不含目录、正文或其他参数', async () => {
  const { invoke, shell } = fixture()
  await openEntry('task', 'officialOnly', invoke, shell)
  expect(invoke.mock.calls).toEqual([[claim]])
  expect(shell.openExternal.mock.calls).toEqual([['codex://threads/new']])
  expect(shell.openPath).not.toHaveBeenCalled()
})

test('外部交接无法打开时撤销占用，不回退到发送目录', async () => {
  const { invoke, shell } = fixture()
  shell.openExternal.mockRejectedValueOnce(Error('no handler'))
  await expect(openEntry('task', 'officialOnly', invoke, shell)).rejects.toThrow('未能打开')
  expect(invoke.mock.calls).toEqual([[claim], [{ type: 'releaseExternal', entryId: 'task' }]])
  expect(shell.openExternal).toHaveBeenCalledOnce()
})

test('目录被占用时不启动官方应用', async () => {
  const { invoke, shell } = fixture()
  invoke.mockRejectedValueOnce(Error('仍有任务占用'))
  await expect(openEntry('task', 'officialOnly', invoke, shell)).rejects.toThrow('占用')
  expect(shell.openExternal).not.toHaveBeenCalled()
  expect(invoke.mock.calls).toEqual([[claim]])
})

test('本地打开工作区沿用文件管理器，无外部交接', async () => {
  const { invoke, shell } = fixture()
  await openEntry('task', 'folder', invoke, shell)
  expect(invoke.mock.calls).toEqual([[{ ...claim, target: 'folder' }]])
  expect(shell.openPath.mock.calls).toEqual([[directory]])
  expect(shell.openExternal).not.toHaveBeenCalled()
})
