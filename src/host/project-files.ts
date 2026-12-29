import { isUtf8 } from 'node:buffer'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
import type { ProjectItem } from '../app/public.ts'

const images: Record<string, string> = {
  '.png': 'png',
  '.gif': 'gif',
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.webp': 'webp',
}
const order = new Intl.Collator('zh-CN', { numeric: true })

// The host resolves the room's selected directory. The renderer supplies only
// a relative path. Listing a folder never reads the contents of its files.
export async function projectItem(root: string, path: string): Promise<ProjectItem> {
  if (
    typeof path !== 'string' ||
    path.includes('\0') ||
    (path &&
      path.split('/').some((part) => !part || part === '.' || part === '..' || part === '.git'))
  )
    throw Error('请选择项目内的文件')
  const selected = await realpath(join(root, path)).catch(() => undefined)
  if (!selected) throw Error('文件或目录已移动，请刷新文件列表')
  const parts = relative(root, selected).split(sep)
  if (parts[0] === '..' || parts.includes('.git')) throw Error('只能查看当前项目内的文件')
  const info = await stat(selected)
  if (info.isDirectory()) {
    const entries = (await readdir(selected, { withFileTypes: true }))
      .filter((item) => item.name !== '.git' && (item.isDirectory() || item.isFile()))
      .map((item) => ({ name: item.name, directory: item.isDirectory() }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || order.compare(a.name, b.name))
    return { kind: 'directory', entries }
  }
  if (!info.isFile()) throw Error('仅支持预览普通文件')
  const image = images[extname(selected).toLowerCase()]
  if (info.size > (image ? 8 : 1) * 1024 * 1024)
    throw Error('文件过大，支持预览 1 MiB 以内的文本或 8 MiB 以内的图片')
  const data = await readFile(selected)
  if (image)
    return { kind: 'image', src: 'data:image/' + image + ';base64,' + data.toString('base64') }
  if (data.includes(0) || !isUtf8(data)) throw Error('暂不支持预览二进制或非 UTF-8 文本文件')
  return { kind: 'text', text: data.toString('utf8') }
}
