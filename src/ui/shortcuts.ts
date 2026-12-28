import { useEffect, useEffectEvent } from 'react'
import type { WorkspaceShortcut } from '../app/public'

export function useWorkspaceShortcuts(actions: Record<WorkspaceShortcut, () => void>) {
  const perform = useEffectEvent((action: WorkspaceShortcut) => actions[action]())
  useEffect(() => {
    if (!window.room.onShortcut) return
    let composing = false
    const start = () => {
      composing = true
    }
    const end = () => {
      composing = false
    }
    document.addEventListener('compositionstart', start)
    document.addEventListener('compositionend', end)
    const unsubscribe = window.room.onShortcut((action) => {
      if (composing || document.querySelector('dialog[open], .settings-shell')) return
      document.querySelector<HTMLElement>(':popover-open')?.hidePopover()
      perform(action)
    })
    return () => {
      unsubscribe()
      document.removeEventListener('compositionstart', start)
      document.removeEventListener('compositionend', end)
    }
  }, [])
}
