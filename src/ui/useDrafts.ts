import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Member, Room } from '../app/public'
import {
  draftKey,
  draftRoomIds,
  draftSlots,
  focusRecipient,
  reconcileAddress,
  type ComposeState,
} from './drafts'

type Composition = ComposeState & { draftRooms: string[]; slots: Set<string> }

export function useDrafts(rooms: Room[], members: Member[]) {
  const [composition, setComposition] = useState<Composition>(() => ({
    drafts: {},
    addresses: {},
    slots: new Set(),
    draftRooms: [],
  }))
  const current = useRef(composition)
  const previousRooms = useRef(rooms)

  const setCompose = useCallback(
    (update: (state: ComposeState) => ComposeState, editedKey?: string) => {
      const previous = current.current
      const next = update(previous)
      if (next === previous) return false
      const sameSlots =
        previous.drafts === next.drafts ||
        !!(editedKey && previous.drafts[editedKey] && next.drafts[editedKey])
      current.current = {
        ...next,
        draftRooms: sameSlots ? previous.draftRooms : draftRoomIds(next.drafts, previous.draftRooms),
        slots: sameSlots ? previous.slots : draftSlots(next.drafts),
      }
      setComposition(current.current)
      return true
    },
    [],
  )

  useLayoutEffect(() => {
    const before = new Map(previousRooms.current.map((r) => [r.id, r]))
    previousRooms.current = rooms
    const existing = new Set(rooms.map((r) => r.id))
    setCompose((state) => {
      let next = state.addresses
      for (const target of rooms) {
        const previous = before.get(target.id)
        if (!previous) continue
        const address = state.addresses[target.id] ?? {}
        const updated = reconcileAddress(previous, target, members, state.drafts, address)
        if (updated === address) continue
        if (next === state.addresses) next = { ...next }
        next[target.id] = updated
      }
      let drafts = state.drafts
      for (const id of before.keys()) {
        if (existing.has(id)) continue
        next = { ...next }
        delete next[id]
        drafts = { ...drafts }
        for (const key in drafts) if (key.startsWith(draftKey(id, ''))) delete drafts[key]
      }
      return next === state.addresses ? state : { drafts, addresses: next }
    })
  }, [rooms, members, setCompose])

  const focusMember = useCallback(
    (room: Room, member?: Member) => {
      setCompose((state) => focusRecipient(state, room, member))
    },
    [setCompose],
  )

  return { ...composition, setCompose, focusMember }
}
