import type { ChangeSet } from '../app/public'

export function filterFiles(files: string[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/)
  if (!words[0]) return files
  return files.filter((file) => {
    const name = file.toLowerCase()
    return words.every((word) => name.includes(word))
  })
}

export function nextSelection(previous: string[], files: string[], file?: string, external = false) {
  if (!file) return files[0]
  if (external || files.includes(file)) return file
  const index = previous.indexOf(file)
  const remaining = new Set(files)
  for (let step = 1; index >= 0 && step < previous.length; step++) {
    const next = previous[index + step]
    const prev = previous[index - step]
    if (next && remaining.has(next)) return next
    if (prev && remaining.has(prev)) return prev
  }
  return files[0]
}

export function diffView(changes: ChangeSet) {
  const patches = new Map<string, { patch: string; added: number; removed: number }>()
  const total = { added: 0, removed: 0 }
  const names = changes.diffFiles ?? changes.files
  const parts = changes.diff.split(/(?<=\n)(?=diff --git )/)
  if (changes.diff.startsWith('diff --git ') && parts.length === names.length) {
    parts.forEach((patch, i) => {
      const counts = scanPatch(patch).total
      patches.set(names[i]!, { patch, ...counts })
      total.added += counts.added
      total.removed += counts.removed
    })
  }
  return { patches, total }
}

const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/

// Keep the patch byte-for-byte in the raw view. Only the range described by
// each hunk can contain changes. A changed line can itself start with +++.
export function diffRows(diff: string | null) {
  const rows: { text: string; kind: string; number?: number }[] = []
  const counts = scanPatch(diff ?? '', (text, kind, number) => rows.push({ text, kind, number }))
  return { ...counts, rows }
}

function scanPatch(diff: string, visit?: (text: string, kind: string, number?: number) => void) {
  const files: { line: number; added: number; removed: number }[] = []
  const total = { added: 0, removed: 0 }
  let oldLine = 0,
    newLine = 0,
    oldLeft = 0,
    newLeft = 0
  diff.split('\n').forEach((text, line) => {
    let kind = 'diff-meta'
    let number: number | undefined
    const content = text.endsWith('\r') ? text.slice(0, -1) : text
    const hunk = content.match(hunkHeader)
    if (content.startsWith('diff --git ')) {
      files.push({ line, added: 0, removed: 0 })
      oldLeft = newLeft = 0
      kind = 'diff-heading'
    } else if (hunk) {
      oldLine = Number(hunk[1])
      oldLeft = Number(hunk[2] ?? 1)
      newLine = Number(hunk[3])
      newLeft = Number(hunk[4] ?? 1)
      kind = 'hunk'
    } else if (content.startsWith('+') && newLeft > 0) {
      kind = 'inserted'
      number = newLine++
      newLeft--
      total.added++
      const file = files.at(-1)
      if (file) file.added++
    } else if (content.startsWith('-') && oldLeft > 0) {
      kind = 'deleted'
      number = oldLine++
      oldLeft--
      total.removed++
      const file = files.at(-1)
      if (file) file.removed++
    } else if ((content.startsWith(' ') || !content) && oldLeft > 0 && newLeft > 0) {
      kind = 'context'
      number = newLine++
      oldLine++
      oldLeft--
      newLeft--
    } else if (!content.startsWith('\\')) {
      oldLeft = newLeft = 0
      if (/^(?:index |--- |\+\+\+ )/.test(content)) kind = 'diff-header'
    }
    visit?.(text, kind, number)
  })
  return { files, total }
}
