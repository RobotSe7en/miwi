import type { HostAction, OpenTarget } from '../app/public.ts'

export async function openEntry(
  entryId: string,
  target: OpenTarget,
  invoke: (action: HostAction) => Promise<unknown>,
  shell: Pick<Electron.Shell, 'openPath' | 'openExternal'>,
) {
  // Both Codex modes reserve the same workspace until the user brings back a result.
  const path = await invoke({
    type: 'directory',
    entryId,
    target: target === 'officialOnly' ? 'official' : target,
  })
  if (target === 'folder') {
    if (typeof path !== 'string') throw Error('没有关联的工作目录')
    const error = await shell.openPath(path)
    if (error) throw Error(error)
    return
  }
  try {
    if (typeof path !== 'string') throw Error('没有关联的工作目录')
    const url =
      target === 'official' ? 'codex://new?path=' + encodeURIComponent(path) : 'codex://threads/new'
    await shell.openExternal(url)
  } catch {
    await invoke({ type: 'releaseExternal', entryId })
    throw Error('未能打开 Codex 官方应用，请检查本机安装。')
  }
}
