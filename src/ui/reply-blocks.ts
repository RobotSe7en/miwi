import { inlineParts } from '../app/public'
export { inlineParts, proseBlocks, replyBlocks } from '../app/public'

export function quotePreview(source: string) {
  const line = source
    .trimStart()
    .replace(/^```[^\n]*\n\s*/, '')
    .split('\n', 1)[0]!
  return inlineParts(line.replace(/^#{1,6}\s+/, ''))
    .flatMap((part) => (part.kind === 'bold' ? inlineParts(part.text) : [part]))
    .map((part) => part.text)
    .join('')
    .slice(0, 180)
}

export function relativeFile(root: string, path: string) {
  try {
    const absolute = decodeURIComponent(path.split('#')[0]!)
    const base = root.endsWith('/') ? root : root + '/'
    if (!absolute.startsWith(base)) return
    const relative = absolute.slice(base.length)
    if (relative.split('/').every((part) => part && part !== '.' && part !== '..')) return relative
  } catch {
    return
  }
}
