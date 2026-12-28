type Block = { language?: string; text: string }

// Only split fenced code. Render every line as plain React text.
export function replyBlocks(source: string): Block[] {
  if (!source.includes('```')) return [{ text: source }]
  const blocks: Block[] = []
  let language: string | undefined
  let lines: string[] = []
  function flush() {
    if (lines.length) blocks.push({ language, text: lines.join('\n') })
    lines = []
  }
  for (const line of source.split(/\r?\n/)) {
    const fence = line.match(/^ {0,3}```([\w.+#-]*)\s*$/)
    if (fence && (language === undefined || !fence[1])) {
      flush()
      language = language === undefined ? fence[1] || '' : undefined
    } else lines.push(line)
  }
  flush()
  return blocks
}

type Part =
  { kind: 'text' | 'bold' | 'code'; text: string } | { kind: 'file'; text: string; path: string }

// Agent replies are untrusted text. A file reference is a label, never an
// instruction to read, open or fetch its target.
export function inlineParts(source: string) {
  const parts: Part[] = []
  const pattern =
    /\[([^\]\n]{1,256})\]\((file:\/\/\/[^)\n]{1,4096})\)|\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*/g
  let offset = 0
  for (const match of source.matchAll(pattern)) {
    const [raw, name, file, code, bold] = match
    if (offset < match.index) parts.push({ kind: 'text', text: source.slice(offset, match.index) })
    if (name && file) parts.push({ kind: 'file', text: name, path: file.slice(7) })
    else if (code) parts.push({ kind: 'code', text: code })
    else if (bold) parts.push({ kind: 'bold', text: bold })
    offset = match.index + raw!.length
  }
  if (offset < source.length) parts.push({ kind: 'text', text: source.slice(offset) })
  return parts
}

type ProseBlock =
  | { kind: 'heading' | 'paragraph'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'ordered'; items: { marker: string; text: string }[] }
  | { kind: 'table'; columns: string[]; rows: string[][] }

function cells(line?: string) {
  const value = line?.trim()
  if (!value?.startsWith('|') || !value.endsWith('|') || value.includes('\\|')) return
  return value
    .slice(1, -1)
    .split('|')
    .map((v) => v.trim())
}

export function proseBlocks(text: string) {
  const lines = text.split(/\r?\n/)
  const ordered = /^ {0,3}(\d{1,3}\.) +(\S.*)$/
  const bullet = /^ {0,3}[-*+] +(.+)$/
  const blocks: ProseBlock[] = []
  let paragraph: string[] = []
  function flush() {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join('\n') })
    paragraph = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const heading = line.match(/^#{1,6}\s+(.+)$/)
    if (!line.trim() || heading) {
      flush()
      if (heading) blocks.push({ kind: 'heading', text: heading[1]! })
      continue
    }
    // Keep the actual numbers (including gaps) selectable across lines.
    // A single numbered reference stays in its surrounding paragraph.
    if (ordered.test(line) && ordered.test(lines[i + 1] ?? '')) {
      flush()
      const items = []
      for (let row = i; row < lines.length; row++) {
        const match = lines[row]!.match(ordered)
        if (!match) break
        items.push({ marker: match[1]!, text: match[2]! })
        i = row
      }
      blocks.push({ kind: 'ordered', items })
      continue
    }
    if (bullet.test(line)) {
      flush()
      const items = [line.replace(bullet, '$1')]
      while (bullet.test(lines[i + 1] || '')) items.push(lines[++i]!.replace(bullet, '$1'))
      blocks.push({ kind: 'list', items })
      continue
    }
    const columns = cells(line)
    const separator = columns && cells(lines[i + 1])
    if (
      columns &&
      separator?.length === columns.length &&
      separator.every((s) => /^:?-{3,}:?$/.test(s))
    ) {
      flush()
      i++
      const rows: string[][] = []
      for (
        let row = cells(lines[i + 1]);
        row?.length === columns.length;
        row = cells(lines[i + 1])
      ) {
        rows.push(row)
        i++
      }
      blocks.push({ kind: 'table', columns, rows })
    } else paragraph.push(line)
  }
  flush()
  return blocks
}

// No file access. This is only a lookup key in the workspace diff.
function inlineText(source: string): string {
  return inlineParts(source).map(part =>
    part.kind === 'bold' ? inlineText(part.text) : part.text).join('')
}

// Match what a selection contains, including formatted spans, excluding
// hidden link destinations, language badges and copy controls.
export function visibleReply(source: string) {
  return replyBlocks(source).flatMap(block => {
    if (block.language !== undefined) return [block.text]
    return proseBlocks(block.text).flatMap(prose => {
      if (prose.kind === 'table') return [prose.columns, ...prose.rows].map(row => row.map(inlineText).join('\t'))
      if (prose.kind === 'list') return prose.items.map(inlineText)
      if (prose.kind === 'ordered')
        return prose.items.map(item => item.marker + ' ' + inlineText(item.text))
      return [inlineText(prose.text)]
    })
  }).join('\n')
}
