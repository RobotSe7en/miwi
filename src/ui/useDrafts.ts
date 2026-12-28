import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { isCoordinator, type Entry, type Member, type Room, type RoomAPI } from '../app/public'
import {
  draftKey,
  draftRoomIds,
  draftSlots,
  focusRecipient,
  reconcileAddress,
  restoreDrafts,
  storeDrafts,
  type ComposeState,
} from './drafts'

type Drafts = ComposeState['drafts']
type Save = NonNullable<RoomAPI['drafts']>['save']

export class DraftWriter {
  private seq: number
  private save: Save
  private timer?: ReturnType<typeof setTimeout>
  private dirty?: Drafts
  private persisted: Drafts
  private pending?: { drafts: Drafts; result: Promise<boolean> }

  constructor(save: Save, seq = 0, persisted: Drafts = {}) {
    this.persisted = persisted
    this.save = save
    this.seq = seq
  }

  change(drafts: Drafts, immediate = false) {
    this.dirty = drafts
    clearTimeout(this.timer)
    if (immediate || !Object.keys(drafts).length) void this.write()
    else this.timer = setTimeout(() => void this.write(), 300)
  }

  private async write() {
    clearTimeout(this.timer)
    const drafts = this.dirty
    if (!drafts) return true
    if (this.pending?.drafts === drafts) return this.pending.result
    const result = this.save(++this.seq, storeDrafts(drafts)).then(
      (r) => r.saved,
      () => false,
    )
    this.pending = { drafts, result }
    const saved = await result
    if (this.pending?.result === result) {
      this.pending = undefined
      if (saved) {
        this.persisted = drafts
        if (this.dirty === drafts) this.dirty = undefined
      }
    }
    return saved
  }

  async flush(): Promise<boolean> {
    const drafts = this.dirty
    if (!drafts) return true
    await this.write()
    if (!this.dirty) return true
    if (this.dirty !== drafts) return this.flush()
    const keys = new Set([...Object.keys(drafts), ...Object.keys(this.persisted)])
    return [...keys].every((key) => drafts[key] === this.persisted[key])
  }
}

export function connectDrafts(
  desktop: NonNullable<RoomAPI['drafts']>,
  read: () => ComposeState & { rooms: Room[]; entries: Entry[] },
  apply: (next: ComposeState) => void,
  setFailed: (failed: boolean) => void,
) {
  let active = true
  let writer: DraftWriter | undefined
  let pending: Promise<void> | undefined
  const touched = new Set<string>()

  async function load() {
    const result = await desktop.load().catch(() => undefined)
    if (!active) return
    if (!result || result.failed) {
      setFailed(true)
      return
    }
    const current = read()
    const { rooms, entries } = current
    // Keep cleared slots in the persisted baseline until deletion succeeds.
    const persisted = restoreDrafts(result.data, rooms, entries)
    const drafts = { ...persisted }
    for (const key of touched) delete drafts[key]
    Object.assign(drafts, current.drafts)
    const addresses = { ...current.addresses }
    for (const room of rooms) {
      if (!isCoordinator(room) && !addresses[room.id] && drafts[draftKey(room.id, '')])
        addresses[room.id] = { selected: drafts[draftKey(room.id, '')]?.recipientId ?? '' }
    }
    writer = new DraftWriter(desktop.save, result.seq, persisted)
    apply({ drafts, addresses })
    setFailed(false)
    if (touched.size || Object.keys(persisted).length !== Object.keys(result.data).length)
      writer.change(drafts, true)
    touched.clear()
  }

  function retryDraftLoad() {
    if (!writer && active)
      pending ??= load().finally(() => {
        pending = undefined
      })
    return pending
  }

  void retryDraftLoad()
  const unsubscribe = desktop.onFlush(async () => {
    await pending
    return writer ? writer.flush() : !touched.size
  })
  return {
    retryDraftLoad,
    change(previous: Drafts, next: Drafts, removed: boolean, editedKey?: string) {
      if (writer) return writer.change(next, removed)
      if (editedKey) touched.add(editedKey)
      for (const key of [...Object.keys(previous), ...Object.keys(next)])
        if (previous[key] !== next[key]) touched.add(key)
    },
    dispose() {
      active = false
      unsubscribe()
    },
  }
}

type Composition = ComposeState & { draftRooms: string[]; slots: Set<string> }

export function useDrafts(rooms: Room[], members: Member[], entries: Entry[]) {
  const [composition, setComposition] = useState<Composition>(() => ({
    drafts: {},
    addresses: {},
    slots: new Set(),
    draftRooms: [],
  }))
  const current = useRef(composition)
  const session = useRef<ReturnType<typeof connectDrafts> | null>(null)
  const [draftLoadFailed, setDraftLoadFailed] = useState(false)
  const snapshot = useRef({ rooms, entries })
  const desktop = window.room.mobile ? undefined : window.room.drafts

  const apply = useCallback((next: ComposeState, sameSlots = false) => {
    const previous = current.current
    current.current = {
      ...next,
      draftRooms: sameSlots ? previous.draftRooms : draftRoomIds(next.drafts, previous.draftRooms),
      slots: sameSlots ? previous.slots : draftSlots(next.drafts),
    }
    setComposition(current.current)
  }, [])

  const setCompose = useCallback(
    (update: (state: ComposeState) => ComposeState, editedKey?: string) => {
      const previous = current.current
      const next = update(previous)
      if (next === previous) return false
      const unchanged = previous.drafts === next.drafts
      const sameSlots =
        unchanged || !!(editedKey && previous.drafts[editedKey] && next.drafts[editedKey])
      apply(next, sameSlots)
      if (desktop && !unchanged) {
        const removed = !sameSlots && [...previous.slots].some((slot) => !next.drafts[slot])
        session.current?.change(previous.drafts, next.drafts, removed, editedKey)
      }
      return true
    },
    [apply, desktop],
  )

  useLayoutEffect(() => {
    if (!desktop) return
    const connection = connectDrafts(
      desktop,
      () => ({ ...snapshot.current, ...current.current }),
      apply,
      setDraftLoadFailed,
    )
    session.current = connection
    return () => {
      connection.dispose()
      session.current = null
    }
  }, [desktop, apply])

  const retryDraftLoad = useCallback(() => session.current?.retryDraftLoad(), [])

  useLayoutEffect(() => {
    const before = new Map(snapshot.current.rooms.map((r) => [r.id, r]))
    snapshot.current = { rooms, entries }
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
  }, [rooms, members, entries, setCompose])

  const focusMember = useCallback(
    (room: Room, member?: Member) => {
      setCompose((state) => focusRecipient(state, room, member))
    },
    [setCompose],
  )

  return { ...composition, setCompose, focusMember, draftLoadFailed, retryDraftLoad }
}
