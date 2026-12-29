import { useLayoutEffect, useState, type MouseEvent } from 'react'

import type { Entry, Quotation } from '../app/public.ts'

export type Passage = { part: 'text' | 'result' | 'quote'; text: string }

// Highlight the rendered words without replacing the user's selection or
// inserting spans into React's tree. Ignore whitespace from Markdown layout.
export function revealPassage(article: HTMLElement, passage: Passage) {
  const target = article.querySelector<HTMLElement>(
    passage.part === 'quote' ? '.cited' : '[data-quote-part="' + passage.part + '"]',
  )
  const registry = CSS.highlights
  const name = 'wim-passage'
  registry?.delete(name)
  if (!target) return
  target.scrollIntoView({ block: 'nearest' })
  if (!registry || !passage.text.trim()) return
  const needle = passage.text.replace(/\s+/gu, '')
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; at: number }[] = []
  let text = ''
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || node.parentElement?.closest('[data-quote-ignore],[aria-hidden=true]'))
      continue
    const words = node.data.replace(/\s+/gu, '')
    if (!words) continue
    nodes.push({ node, at: text.length })
    text += words
  }
  const start = text.indexOf(needle)
  if (start < 0 || text.indexOf(needle, start + 1) >= 0) return
  function point(index: number): [Text, number] {
    const { node, at } = nodes.findLast(item => item.at <= index)!
    let offset = at
    for (let i = 0; i < node.length; i++) {
      if (/\s/u.test(node.data[i]!)) continue
      if (offset++ === index) return [node, i]
    }
    return [node, node.length]
  }
  const range = document.createRange()
  range.setStart(...point(start))
  const [node, offset] = point(start + needle.length - 1)
  range.setEnd(node, offset + 1)
  const list = article.closest<HTMLElement>('.conversation')!
  const box = list.getBoundingClientRect()
  const rect = range.getBoundingClientRect()
  list.scrollTop += rect.top - box.top - Math.max(12, (box.height - rect.height) / 2)
  const highlight = new Highlight(range)
  registry.set(name, highlight)
  window.setTimeout(() => {
    if (registry.get(name) === highlight) registry.delete(name)
  }, 3400)
}

function block(node: Node | null) {
  const element = node?.nodeType === 1 ? (node as Element) : node?.parentElement
  return element?.closest<HTMLElement>('[data-quote-part]')
}

export function selectedPassage(
  selection: Selection | null,
  entries: Entry[],
): Quotation | undefined {
  if (!selection || selection.isCollapsed) return
  const root = block(selection.anchorNode)
  if (!root || root !== block(selection.focusNode)) return
  const part = root.dataset.quotePart
  if (part !== 'text' && part !== 'result') return
  const id = root.closest<HTMLElement>('[data-entry-id]')?.dataset.entryId
  const entry = entries.find((item) => item.id === id)
  if (!entry || (part === 'result' && entry.status !== 'done')) return
  const text = selection.toString()
  if (!text.trim()) return
  return { entryId: entry.id, version: entry.version, part, text }
}

export function useQuoteSelection(entries: Entry[], quote: (value: Quotation) => void) {
  const [touch, setTouch] = useState<Quotation>()
  function take(selection: Quotation) {
    window.getSelection()?.removeAllRanges()
    setTouch(undefined)
    quote(selection)
  }
  useLayoutEffect(() => {
    const current = () => selectedPassage(window.getSelection(), entries)
    function selected() {
      setTouch(current())
    }
    function key(event: KeyboardEvent) {
      if (
        event.key !== 'Enter' ||
        !event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.defaultPrevented ||
        event.isComposing
      )
        return
      const passage = current()
      if (passage) {
        event.preventDefault()
        take(passage)
      }
    }
    if (window.room.mobile) document.addEventListener('selectionchange', selected)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('selectionchange', selected)
      document.removeEventListener('keydown', key)
    }
  }, [entries, quote])
  function contextMenu(event: MouseEvent) {
    const selection = window.getSelection()
    const menu = window.room.selectionMenu
    const passage = selectedPassage(selection, entries)
    if (!menu || !passage || block(event.target as Node) !== block(selection!.anchorNode)) return
    event.preventDefault()
    const view = event.currentTarget
    void menu().then((ok) => {
      if (ok && view.isConnected) take(passage)
    })
  }
  return { contextMenu, touch, take }
}
