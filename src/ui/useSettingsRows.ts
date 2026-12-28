import { useLayoutEffect, useRef } from 'react'
import { focusAfterChange } from './settings-focus'

type ReturnPoint = { rowId: string; index: number; scrollTop: number }

function rowButtons(list: HTMLDivElement) {
  return Array.from(list.querySelectorAll<HTMLButtonElement>('button[data-row-id]'))
}

// Mounted per settings page, including a provider's own list of roles.
export function useSettingsRows(filter?: { reveal: (id: string) => boolean; clear: () => void }) {
  const rows = useRef<HTMLDivElement>(null)
  const returnTo = useRef<ReturnPoint | null>(null)

  function rememberRow(rowId: string) {
    const list = rows.current
    if (!list) return
    const index = rowButtons(list).findIndex((button) => button.dataset.rowId === rowId)
    returnTo.current = { rowId, index, scrollTop: list.scrollTop }
  }

  function revealCreated(rowId: string) {
    returnTo.current = { rowId, index: 0, scrollTop: 0 }
  }

  useLayoutEffect(() => {
    const list = rows.current
    const saved = returnTo.current
    if (!list || !saved || list.closest('[inert]')) return

    const buttons = rowButtons(list)
    const ids = buttons.map((button) => button.dataset.rowId!)
    // Clear a filter hiding a renamed or new role, but retain it on archive.
    if (!ids.includes(saved.rowId) && filter?.reveal(saved.rowId)) {
      filter.clear()
      return
    }
    returnTo.current = null
    const rowId = focusAfterChange(ids, saved.rowId, saved.index)
    if (rowId !== undefined) {
      const button = buttons[ids.indexOf(rowId)]!
      list.scrollTop = saved.scrollTop
      button.scrollIntoView({ block: 'nearest' })
      button.focus({ preventScroll: true })
      return
    }
    const page = list.closest<HTMLElement>('.settings-index, .settings-pane')
    const fallback = filter
      ? page?.querySelector<HTMLInputElement>('.library-search input')
      : page?.querySelector<HTMLButtonElement>(
          '.settings-index .settings-heading button:enabled, .provider-roles button:enabled',
        )
    ;(fallback ?? page)?.focus({ preventScroll: true })
  })
  return { rows, rememberRow, revealCreated }
}
