import type { Entry, Room } from './model.ts'

// Full-width punctuation ends a sentence immediately. A dot within a file,
// version or ellipsis belongs to the title. Keep joined emoji intact.
const sentenceEnd =
  /[。！？]|[!?](?=\p{Script=Han})|(?:[!?]|(?<!\.)\.)(?=$|[\s\p{Extended_Pictographic}\p{Regional_Indicator}]|[#*\d]\uFE0F?\u20E3)/u
// A marker needs a separator. Preserve issue numbers, negative values,
// command-line flags and ordinary bracketed tags in project titles.
const leadingMarkdown = /^(?:(?:#{1,6}|[-*+]|\[[ xX]\])(?:[ \t]+|$))+/
export function heading(text: string) {
  return text
    .trimStart()
    .split(/[\r\n]/, 1)[0]!
    .trimEnd()
    .replace(leadingMarkdown, '')
}

export function firstSentence(text: string) {
  const line = heading(text)
  const end = line.match(sentenceEnd)
  const title = end
    ? line
        .slice(0, end.index! + 1)
        .replace(/[。.]$/, '')
        .trimEnd() || line
    : line
  if (title.length <= 70) return title
  let count = 0
  for (const { index } of graphemes.segment(title)) {
    if (count++ === 70) return title.slice(0, index)
  }
  return title
}

export function threadQuestion(entry: Pick<Entry,'text'|'post'>) {
  let start = 0
  // Only discard a leading run of bound recipients, never an email address,
  // pasted code or an inline reference which is part of the actual subject.
  for (const span of entry.post?.mentions ?? []) {
    if (entry.text.slice(start,span.start).trim()) break
    start = span.end
  }
  return entry.text.slice(start).trimStart() || entry.text
}

export function threadTopic(entry: Pick<Entry,'text'|'post'>) {
  return firstSentence(threadQuestion(entry))
}

export function projectKey(room: Room) {
  return room.project?.root ?? room.chat?.projectId ?? room.id
}

// A local name may change without moving files or creating a new chat.
export function projectName(room: Room) {
  return room.project?.displayName || room.project?.root.split(/[\\/]/).at(-1) || room.name
}

export function sanitizeRosterText(value: string) {
  return value.replaceAll('|', '／').replace(/\s+/g, ' ').trim()
}

export function projectLabels(rooms: Room[]): Map<string, string> {
  const projects = new Map<string, Pick<Room, 'id' | 'createdAt' | 'name' | 'project'>>()
  for (const room of rooms) {
    if (room.kind === 'coordinator') continue
    const key = projectKey(room)
    const current = projects.get(key)
    if (current) {
      current.createdAt = Math.min(current.createdAt, room.createdAt)
      if (room.id < current.id) current.id = room.id
    } else {
      const { id, createdAt, name, project } = room
      projects.set(key, { id, createdAt, name, project })
    }
  }
  const paths = repositoryLabels([...projects.keys()].filter(key => { const p=projects.get(key)!.project; return p && !p.displayName }))
  const groups = new Map<string, string[]>()
  for (const [key, room] of projects) {
    const base = sanitizeRosterText(paths.get(key) ?? room.project?.displayName ?? room.name)
    const keys = groups.get(base) ?? []
    keys.push(key)
    groups.set(base, keys)
  }
  const labels = new Map<string, string>()
  const used = new Set(groups.keys())
  for (const [base, keys] of groups) {
    if (keys.length === 1) {
      const key = keys[0]!
      const room = projects.get(key)!
      labels.set(key, paths.get(key) ?? room.project?.displayName ?? room.name.trim())
      continue
    }
    keys.sort((a,b) => {
      const left = projects.get(a)!, right = projects.get(b)!
      return left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    })
    let n = 1
    for (const key of keys) {
      while (used.has(base + ' #' + n)) n++
      const label = base + ' #' + n++
      labels.set(key, label)
      used.add(label)
    }
  }
  return labels
}

export function coordinatorProjectLabels(allRooms: Room[], targets: Room[]) {
  const uiLabels = projectLabels(allRooms)
  const paths = (rooms: Room[]) => repositoryLabels(rooms.flatMap(r => r.project && !r.project.displayName ? [r.project.root] : []))
  const allPaths = paths(allRooms)
  const targetPaths = paths(targets)
  const labels = new Map<string, string>()
  const shortened = new Map<string, string>()
  for (const room of targets) {
    const key = projectKey(room)
    const path = targetPaths.get(key)
    if (path && path !== allPaths.get(key)) shortened.set(key, sanitizeRosterText(path))
    else labels.set(key, sanitizeRosterText(uiLabels.get(key)!))
  }
  // Unselected names only reserve local slots. Never add them to the returned map.
  const targetKeys = new Set(targets.map(projectKey))
  const used = new Set(labels.values())
  for (const [key, label] of uiLabels)
    if (!targetKeys.has(key)) used.add(sanitizeRosterText(label))
  for (const room of allRooms)
    if (!room.project && room.kind !== 'coordinator' && !targetKeys.has(projectKey(room)))
      used.add(sanitizeRosterText(room.name))
  const reserved = new Set(shortened.values())
  for (const [key, base] of [...shortened].sort(([a],[b]) => a < b ? -1 : 1)) {
    let label = base
    if (used.has(label)) {
      let n = 1
      do label = base + ' #' + n++
      while (used.has(label) || reserved.has(label))
    }
    labels.set(key, label)
    used.add(label)
  }
  return labels
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const width = (s: string) => /^[\x00-\x7f\uff61-\uff9f]/.test(s) && !s.includes('\u20e3') ? 1 : 2
const word = (s: string) => /^[a-zA-Z0-9_]/.test(s)

// Only adjacent distinct names in sorted order can share the longest prefix.
function sharedPrefixes(values: Set<string>) {
  const sorted = [...values].sort()
  const lengths = new Map<string, number>()
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!, b = sorted[i]!
    let n = 0
    while (n < a.length && a[n] === b[n]) n++
    lengths.set(a, Math.max(n, lengths.get(a) ?? 0))
    lengths.set(b, n)
  }
  return lengths
}

function wordStart(parts: string[], index: number, numbered: boolean) {
  while (index && word(parts[index]!) && word(parts[index-1]!)) index--
  if (numbered && ['第','#'].includes(parts[index-1]!) && /^\d/.test(parts[index]!)) index--
  return index
}

// Compare parents only among paths with the same leaf. Keep numeric runs
// separate from words so Sprint04 and Sprint14 can fit beside the directory.
function pathPrefixes(names: Set<string>) {
  const parents = new Map<string, Set<string>>()
  for (const name of names) {
    const slash = name.lastIndexOf('/')
    if (slash <= 0 || slash === name.length - 1) continue
    const leaf = name.slice(slash)
    const group = parents.get(leaf) ?? new Set()
    group.add(name.slice(0,slash))
    parents.set(leaf, group)
  }
  const prefixes = new Map<string, number>()
  for (const [leaf, group] of parents) {
    const lengths = sharedPrefixes(group)
    for (const parent of group) prefixes.set(parent + leaf, lengths.get(parent) ?? 0)
  }
  return prefixes
}

function compactPath(
  parts: string[], diff: number, size: (start: number, end?: number) => number,
  budget: number, used: Set<string>,
) {
  const slash = parts.lastIndexOf('/')
  const leaf = parts.slice(slash).join('')
  const available = budget - size(slash)
  if (available < 1) return
  const kind = (part: string) => /^\p{N}/u.test(part) ? 'number'
    : /^\p{Script=Han}/u.test(part) ? 'han' : /^\p{L}/u.test(part) ? 'word' : ''
  while (diff < slash && !kind(parts[diff]!)) diff++
  if (diff === slash) diff--
  const token = kind(parts[diff]!)
  let start = diff, end = diff + 1
  while (start && token && kind(parts[start-1]!) === token) start--
  while (end < slash && token && kind(parts[end]!) === token) end++
  if (size(start,end) > available) {
    // A continuous parent name may be much longer than a word.
    start = diff
    end = diff + 1
    while (end < slash && kind(parts[end]!) === token && size(start,end+1) <= available) end++
  }
  // Widen only a colliding abbreviation, keeping the entire leaf.
  while (size(start,end) <= available) {
    const candidate = parts.slice(start,end).join('').trim() + leaf
    if (candidate !== leaf && !used.has(candidate)) return candidate
    if (start > 0 && size(start-1,end) <= available) start--
    else if (end < slash) end++
    else break
  }
}

export function compactDistinct(entries: { id: string; label: string }[], maxWidth = 14) {
  const used = new Set(entries.map(e => e.label))
  const prefixes = sharedPrefixes(used)
  const paths = pathPrefixes(used)
  const labels = new Map<string, string>()
  for (const {id, label} of entries.toSorted((a,b) => a.label < b.label ? -1 : a.label > b.label ? 1 : 0)) {
    const parts: string[] = []
    const widths = [0]
    let diff = 0, pathDiff = 0
    const shared = prefixes.get(label) ?? 0
    const parentPrefix = paths.get(label)
    for (const {segment,index} of graphemes.segment(label)) {
      parts.push(segment)
      widths.push(widths.at(-1)! + width(segment))
      if (index + segment.length <= shared) diff++
      if (parentPrefix !== undefined && index + segment.length <= parentPrefix) pathDiff++
    }
    const size = (start = 0, end = parts.length) => widths[end]! - widths[start]!
    if (size() <= maxWidth) {
      labels.set(id, label)
      continue
    }
    if (parentPrefix !== undefined) {
      const path = compactPath(parts, pathDiff, size, maxWidth, used)
      if (path) {
        used.add(path)
        labels.set(id, path)
        continue
      }
    }
    const start = wordStart(parts, Math.min(diff, parts.length-1), true)
    // Keep the distinguishing token intact, even when its first digit differs.
    const boundary = (i: number) => i === 0 || i === parts.length || !word(parts[i-1]!) || !word(parts[i]!)
    let wordEnd = Math.min(diff + 1, parts.length)
    while (!boundary(wordEnd)) wordEnd++
    const candidates: string[] = []
    const fallback: string[] = []
    const fit = (from: number, budget: number) => {
      let end = from
      while (end < parts.length && size(from,end+1) <= budget) end++
      while (end > from && !boundary(end)) end--
      return end
    }
    let head = 2
    while (!boundary(head)) head++
    if (diff <= head && (diff > 0 || word(parts[0]!))) {
      const end = fit(0, maxWidth-2)
      if (end >= wordEnd) candidates.push(parts.slice(0,end).join('').trimEnd() + '…')
    }
    for (const h of new Set([head, head+1, head-1, 2, 1, 0])) {
      if (h >= parts.length || !boundary(h)) continue
      const budget = maxWidth - size(0,h) - 2
      if (budget < 2) continue
      const prefix = parts.slice(0,h).join('').trimEnd() + '…'
      let tail = parts.length
      while (tail > h && size(tail-1) <= budget) tail--
      while (!boundary(tail)) tail++
      if (start >= tail) {
        if (parts[start] === '第' || parts[start] === '#' || word(parts[start]!)) tail = start
        candidates.push(prefix + parts.slice(tail).join('').trimStart())
      } else if (start > h) {
        const end = fit(start,budget-2)
        if (end >= wordEnd) candidates.push(prefix + parts.slice(start,end).join('').trimEnd() + '…')
      }
      if (tail < parts.length) fallback.push(prefix + parts.slice(tail).join('').trimStart())
    }
    let short = [...candidates,...fallback].find(s => !used.has(s))
    for (let n = 1; !short; n++) {
      const suffix = '…#' + n
      const candidate = parts.slice(0,fit(0,maxWidth-suffix.length-1)).join('') + suffix
      if (!used.has(candidate)) short = candidate
    }
    used.add(short)
    labels.set(id, short)
  }
  return labels
}

// Histories have a wider column and keep unambiguous titles intact.
export function compactHistoryLabels(values: string[], duty = false) {
  const used = new Set(values)
  const result = new Map<string, string>()
  for (const [title,length] of sharedPrefixes(used)) {
    if (length < 6) continue
    const parts = Array.from(graphemes.segment(title), p => p.segment)
    if (duty ? parts.length <= 8 : parts.reduce((w,s) => w + width(s), 0) <= 20) continue
    let head = 2
    while (head < parts.length && word(parts[head-1]!) && word(parts[head]!)) head++
    let tail = 0, offset = 0
    while (tail < parts.length && offset + parts[tail]!.length <= length) offset += parts[tail++]!.length
    if (tail === parts.length) continue
    tail = wordStart(parts,tail,duty)
    if (tail - head < 4) continue
    const short = parts.slice(0,head).join('') + '…' + parts.slice(tail).join('')
    if (used.has(short)) continue
    used.add(short)
    result.set(title,short)
  }
  return result
}

export function repositoryLabels(roots: string[]) {
  const paths = new Map<string, { parts: string[]; label: string }>()
  const originals = new Map<string, string>()
  for (const root of roots) {
    const parts = root.split('/').filter(Boolean)
    const path = '/' + parts.join('/')
    originals.set(root, path)
    if (!paths.has(path)) paths.set(path, { parts, label: path })
  }
  // Lengthen only ambiguous suffixes. A leading slash distinguishes /x from /a/x.
  let pending = [...paths.values()]
  for (let depth = 1; pending.length; depth++) {
    const used = new Set<string>(),
      repeated = new Set<string>()
    for (const repo of pending) {
      repo.label =
        depth > repo.parts.length ? '/' + repo.parts.join('/') : repo.parts.slice(-depth).join('/')
      if (used.has(repo.label)) repeated.add(repo.label)
      used.add(repo.label)
    }
    pending = pending.filter((repo) => repeated.has(repo.label))
  }
  return new Map([...originals].map(([root, path]) => [root, paths.get(path)!.label]))
}

// Keep web links opaque, including any apparent local paths in the query.
const web = /(https?:\/\/[^\s"'<>，。；、）)]+)/i
const absolute = /file:\/\/\/(?:[a-z]:\/)?|(?<![\p{L}\p{N}_.\/\\])(?:[a-z]:[\\/]|\/(?:Users|home|private|var|tmp|opt|etc|Volumes|Applications|Library|System|root|usr|bin|sbin|mnt|srv|run)\/)/iu
// Only consume spaces within directory segments ending in another separator.
const segment = /[^\s"'<>，。；、！？（）()\x60\]\/\\:]+/.source
const space = /(?<!\.[a-z0-9]{1,8}) +/.source
const directory = '(?:' + segment + '(?:' + space + segment + ')*[\\\\/])*'
const localPath = '(?:' + absolute.source + ')' + directory + segment
const end = /(?=$|[\s"'<>，。；、！？（）()\x60\]])/.source

export function withoutPaths(text: string, root?: string, mode: 'relative' | 'phone' = 'relative') {
  if (!text.includes('/') && !text.includes('\\')) return text
  const base = root?.replace(/\/+$/, '').replace(/[.*+?^$()|[\]\\]/g, '\\$&')
  const project = base ? '(?:file://)?(' + base + ')(?:/(' + segment + ')?|' + end + ')|' : ''
  const pattern = new RegExp(project + localPath, 'giu')
  return text.split(web).map((part, i) => {
    if (i % 2) return part
    return part.replace(pattern, (match, known, first) => {
      if (!base || !known) {
        const suffix = match.match(/\.[a-z0-9]+(\p{Script=Han}+)$/iu)
        return '[路径]' + (suffix?.[1] ?? '')
      }
      if (!first) return '[项目]'
      return mode === 'phone' && /^file:/i.test(match) ? 'file:///project/' + first : first
    })
  }).join('')
}
