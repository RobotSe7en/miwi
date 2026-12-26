import { dialog } from 'electron'
import { readFile, realpath, stat } from 'node:fs/promises'
import { relative, sep } from 'node:path'

export async function pickContext(root: string) {
  if (!root) throw new Error('需要先选择项目目录')
  const selected = await dialog.showOpenDialog({
    title: '选择要附加的文本文件',
    defaultPath: root,
    properties: ['openFile', 'multiSelections'],
  })
  if (selected.canceled) return ''
  const parts = []
  let size = 0
  for (const file of selected.filePaths) {
    const path = await realpath(file)
    const name = relative(root, path)
    if (name.startsWith('..' + sep) || name.split(sep).includes('.git'))
      throw new Error('请选择项目内的普通文本文件')
    const info = await stat(path)
    size += info.size
    if (!info.isFile() || size > 120000) throw new Error('请选择合计不超过 120 KB 的普通文件')
    const text = await readFile(path, 'utf8')
    if (text.includes('\0')) throw new Error('无法把二进制文件作为文本附加')
    parts.push('文件 ' + name + '\n' + text)
  }
  return parts.join('\n\n')
}
