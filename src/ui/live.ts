import { useEffect, useState } from 'react'
import type { Entry } from '../app/public'

export interface Live {
  text?: string
  permission?: { description: string; requestId: string }
}

// Running output lives only in memory. The terminal result replaces it.
export function useLive(entries?: Entry[]) {
  const [live, setLive] = useState<Record<string, Live>>({})
  useEffect(
    () =>
      window.room?.subscribeLive((event) => {
        setLive((previous) => {
          const item = previous[event.entryId] ?? {}
          const update =
            event.type === 'text'
              ? { text: (item.text ?? '') + event.delta }
              : { permission: event.type === 'permission' ? event : undefined }
          return { ...previous, [event.entryId]: { ...item, ...update } }
        })
      }),
    [],
  )
  useEffect(() => {
    if (!entries) return
    setLive((previous) => {
      const old = Object.keys(previous).filter(
        (id) => !entries.some((e) => e.id === id && e.status === 'running'),
      )
      if (!old.length) return previous
      const active = { ...previous }
      old.forEach((id) => delete active[id])
      return active
    })
  }, [entries])
  return live
}
