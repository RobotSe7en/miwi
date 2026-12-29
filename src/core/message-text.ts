import type { Definition, FootnoteDefinition, PhrasingContent, RootContent } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { cjkFriendlyExtension } from 'micromark-extension-cjk-friendly'
import { gfmStrikethroughCjkFriendly } from 'micromark-extension-cjk-friendly-gfm-strikethrough'
import { gfm } from 'micromark-extension-gfm'

const grammar = {
  extensions: [
    /* @__PURE__ */ gfm(),
    /* @__PURE__ */ cjkFriendlyExtension(),
    /* @__PURE__ */ gfmStrikethroughCjkFriendly(),
  ],
  mdastExtensions: [/* @__PURE__ */ gfmFromMarkdown()],
}

export type ReplyPart =
  | string
  | { kind: 'break' }
  | { kind: 'code'; text: string }
  | { kind: 'strong' | 'em' | 'del'; parts: ReplyPart[] }
  | { kind: 'link'; url: string; title?: string; parts: ReplyPart[] }
  | { kind: 'image'; url: string; title?: string; alt: string }
  | { kind: 'reference'; number: number; occurrence: number }

type Item = { marker?: string; checked?: boolean | null; blocks: ReplyBlock[]; references?: number }
export type ReplyBlock =
  | { kind: 'paragraph'; parts: ReplyPart[] }
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; anchor: string; parts: ReplyPart[] }
  | { kind: 'rule' }
  | { kind: 'quote'; blocks: ReplyBlock[] }
  | { kind: 'code'; language: string; text: string }
  | { kind: 'list'; ordered: boolean; loose?: boolean; items: Item[] }
  | { kind: 'table'; align: ('left' | 'center' | 'right' | null)[]; rows: ReplyPart[][][] }

export function replyBlocks(source: string): ReplyBlock[] {
  const text = source.replace(/\r\n?/g, '\n')
  try {
    return parse(text)
  } catch (error) {
    // Deeply nested input can also overflow inside the Markdown parser.
    if (!(error instanceof RangeError)) throw error
    return [{ kind: 'paragraph', parts: [text] }]
  }
}

// Resolve references once per document, including definitions after their use.
// No HTML, file access or navigation is needed to produce the text of a selection.
function parse(text: string): ReplyBlock[] {
  const root = fromMarkdown(text, grammar)
  const definitions = new Map<string, Definition>()
  const notes = new Map<string, FootnoteDefinition>()
  function collect(nodes: RootContent[], depth = 0) {
    if (depth > 128) throw new RangeError('Markdown 嵌套过深')
    for (const node of nodes) {
      if (node.type === 'definition' && !definitions.has(node.identifier))
        definitions.set(node.identifier, node)
      if (node.type === 'footnoteDefinition' && !notes.has(node.identifier))
        notes.set(node.identifier, node)
      if ('children' in node) collect(node.children, depth + 1)
    }
  }
  collect(root.children)

  const used = new Map<string, { number: number; references: number; blocks: ReplyBlock[] }>()
  function parts(nodes: PhrasingContent[]): ReplyPart[] {
    const result: ReplyPart[] = []
    for (const node of nodes) {
      // GFM literal autolinks can swallow a whole Chinese sentence. Explicit
      // links and angle-bracket URLs have delimiters outside the label.
      if (node.type === 'link' && node.children[0]?.type === 'text' &&
          node.position?.start.offset === node.children[0].position?.start.offset) {
        const label = node.children[0].value
        const end = label.search(/[，。；、！？）】》」』]/)
        if (end > 0 && node.url.endsWith(label)) {
          const url = node.url.slice(0, end - label.length)
          result.push({ kind: 'link', url, parts: [label.slice(0, end)] }, label.slice(end))
          continue
        }
      }
      result.push(inline(node))
    }
    return result
  }

  function inline(node: PhrasingContent): ReplyPart {
    switch (node.type) {
      case 'html':
        if (/^<br\s*\/?>$/i.test(node.value)) return { kind: 'break' }
        return node.value
      case 'text':
        return node.value
      case 'break':
        return { kind: 'break' }
      case 'inlineCode':
        return { kind: 'code', text: node.value }
      case 'emphasis':
      case 'delete':
      case 'strong':
        return {
          kind: node.type === 'emphasis' ? 'em' : node.type === 'delete' ? 'del' : 'strong',
          parts: parts(node.children),
        }
      case 'link':
      case 'image':
      case 'linkReference':
      case 'imageReference': {
        const target = 'url' in node ? node : definitions.get(node.identifier)
        const url = target?.url ?? ''
        const title = target?.title ?? undefined
        return 'children' in node
          ? { kind: 'link', url, title, parts: parts(node.children) }
          : { kind: 'image', url, title, alt: node.alt || '图片' }
      }
      case 'footnoteReference': {
        let note = used.get(node.identifier)
        if (!note) {
          note = { number: used.size + 1, references: 0, blocks: [] }
          used.set(node.identifier, note)
        }
        return { kind: 'reference', number: note.number, occurrence: ++note.references }
      }
    }
  }

  const anchors = new Map<string, number>()
  function headingAnchor(parts: ReplyPart[]) {
    const base = inlineText(parts).trim().toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-')
    let key = base
    let count = anchors.get(base) ?? 0
    while (anchors.has(key)) key = base + '-' + ++count
    anchors.set(base, count)
    if (key !== base) anchors.set(key, 0)
    return key
  }

  function blocks(nodes: RootContent[]): ReplyBlock[] {
    const result: ReplyBlock[] = []
    for (const node of nodes) {
      switch (node.type) {
        case 'heading': {
          const label = parts(node.children)
          result.push({ kind: 'heading', level: node.depth, anchor: headingAnchor(label), parts: label })
          break
        }
        case 'paragraph':
          result.push({ kind: 'paragraph', parts: parts(node.children) })
          break
        case 'html':
          result.push({ kind: 'paragraph', parts: [inline(node)] })
          break
        case 'thematicBreak':
          result.push({ kind: 'rule' })
          break
        case 'code':
          result.push({ kind: 'code', text: node.value, language: node.lang ?? '' })
          break
        case 'blockquote':
          result.push({ kind: 'quote', blocks: blocks(node.children) })
          break
        case 'list': {
          const items = node.children.map((item, index) => {
            // mdast stores only the starting number. Keep literal gaps and ')' selectable.
            const at = item.position!.start.offset!
            const marker = node.ordered
              ? text.slice(at, at + 10).match(/^\d+[.)]/)?.[0] ?? String((node.start ?? 1) + index) + '.'
              : undefined
            return { marker, checked: item.checked, blocks: blocks(item.children) }
          })
          if (node.ordered && items.length > 1 && items.every(item => item.marker === items[0]!.marker)) {
            const suffix = items[0]!.marker!.slice(-1)
            items.forEach((item, i) => { item.marker = String((node.start ?? 1) + i) + suffix })
          }
          result.push({ kind: 'list', ordered: !!node.ordered, loose: !!node.spread, items })
          break
        }
        case 'table': {
          const align = node.align!
          // Keep sparse rows proportional to the input. The renderer spans the remaining columns.
          const rows = node.children.map(row =>
            row.children.slice(0, align.length).map(cell => parts(cell.children)))
          result.push({ kind: 'table', align, rows })
          break
        }
      }
    }
    return result
  }

  const result = blocks(root.children)
  // Notes can refer to each other. Visit each referenced definition just once.
  for (const [key, note] of used) note.blocks = blocks(notes.get(key)?.children ?? [])
  if (used.size) result.push({
    kind: 'list', ordered: true,
    items: Array.from(used.values(), note => ({
      marker: note.number + '.', references: note.references, blocks: note.blocks,
    })),
  })
  return result
}

function inlineText(parts: ReplyPart[]): string {
  return parts.map(part => {
    if (typeof part === 'string') return part
    if ('parts' in part) return inlineText(part.parts)
    if (part.kind === 'code') return part.text
    if (part.kind === 'reference') return String(part.number)
    if (part.kind === 'image') return part.alt
    return '\n'
  }).join('')
}

// Include only what can be selected, excluding link destinations and copy controls.
function blockText(blocks: ReplyBlock[]): string {
  return blocks.flatMap(block => {
    switch (block.kind) {
      case 'paragraph':
      case 'heading':
        return inlineText(block.parts)
      case 'code':
        return block.text
      case 'rule':
        return []
      case 'quote':
        return blockText(block.blocks)
      case 'list':
        return block.items.map(item => (item.marker ? item.marker + ' ' : '') + blockText(item.blocks))
      case 'table':
        return block.rows.map(row =>
          row.map(inlineText).join('\t') + (row.length < block.align.length ? '\t' : ''))
    }
  }).join('\n')
}

export function visibleReply(source: string) {
  return blockText(replyBlocks(source))
}
