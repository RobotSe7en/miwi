import { visibleReply } from '../app/public'

export function quotePreview(source: string) {
  return visibleReply(source).trimStart().split('\n', 1)[0]!.slice(0, 180)
}

// Only project-relative names reach the file inspector. Do not let the URL
// constructor collapse dot segments before we check the original path.
export function relativeFile(root: string, target: string) {
  try {
    const path = decodeURIComponent(target.split(/[?#]/, 1)[0]!.replace(/^file:\/\/(?=\/)/i, ''))
    if (/[\u0000-\u001f\\]/.test(path) || path.startsWith('//') || /^[a-z][\w+.-]*:/i.test(path)) return
    const base = root.endsWith('/') ? root : root + '/'
    if (path.startsWith('/') && !path.startsWith(base)) return
    const name = path.startsWith('/') ? path.slice(base.length) : path.replace(/^\.\//, '')
    if (name.split('/').every(part => part && part !== '.' && part !== '..' && part !== '.git')) return name
  } catch {
    return
  }
}
