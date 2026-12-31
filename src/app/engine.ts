import { settleAndWake, validActor } from '../core/orchestration.ts'
import { nextReady } from '../core/scheduling.ts'
import { finish, interrupted, needsRecovery, update } from '../core/turns.ts'
import { apply, replaceEntry, type Prepared } from './commands.ts'
import type { Store, Coordinator, RunReport } from './ports.ts'
import type { Entry, Snapshot } from './public.ts'

/** A single owner per database. Only a committed running row can reach a harness. */
export class RoomEngine {
  private starting?: Snapshot
  private readonly active = new Map<string, AbortController>()

  constructor(
    private readonly store: Store,
    private readonly publish: (state: Snapshot) => void,
    private readonly coordinator: Coordinator,
  ) {}

  start() {
    let state = this.store.load()
    if (state.entries.some(needsRecovery)) {
      state = this.commit('recover:' + state.revision, (current) => {
        const now = Date.now()
        let next = {
          ...current,
          entries: current.entries.map((e) =>
            interrupted(
              e,
              now,
              current.members.find((m) => m.id === e.memberId),
              this.coordinator.readOnlyDrivers,
            ),
          ),
        }
        for (const e of current.entries)
          if (needsRecovery(e)) {
            const row = next.entries.find((r) => r.id === e.id)!
            next = settleAndWake(next, row, now)
          }
        return next
      })
    }
    return this.drain(state)
  }

  dispatch({ requestId, command, project, facts }: Prepared): Snapshot {
    const state = this.commit(
      requestId,
      (current) => apply(current, command, requestId, Date.now(), project, facts),
      command,
    )
    return this.drain(state)
  }

  private abortStopping(state: Snapshot) {
    if (this.active.size)
      for (const row of state.entries)
        if (row.status === 'stopping') this.active.get(row.id)?.abort()
  }

  private commit(
    id: string,
    change: (state: Snapshot) => Snapshot,
    command?: import('./public.ts').Command,
  ) {
    return this.store.transact(
      id,
      (current) => ({ ...change(current), revision: current.revision + 1 }),
      command,
    )
  }

  record(change: (state: Snapshot) => Snapshot) {
    this.advance(this.commit(crypto.randomUUID(), change))
  }

  private advance(state: Snapshot) {
    // A harness may report progress synchronously while run() is starting.
    // Let the current scheduling loop consume its commit instead of re-entering.
    if (this.starting) this.starting = state
    else this.publish(this.drain(state))
  }

  private drain(state: Snapshot): Snapshot {
    this.abortStopping(state)
    this.coordinator.synchronize?.(state)
    const { readOnlyDrivers } = this.coordinator
    let next = nextReady(state.entries, state.members, readOnlyDrivers)
    while (next) {
      const now = Date.now()
      if (!validActor(state, next)) {
        const stopped = update(next, now, 'stopped', { error: '权限或成员已变更，请重新发送' })
        state = this.commit('revoke:' + next.id, (s) =>
          settleAndWake(replaceEntry(s, stopped), stopped, now),
        )
        next = nextReady(state.entries, state.members, readOnlyDrivers)
        continue
      }
      const room = state.rooms.find((r) => r.id === next!.roomId)!
      const entry = {
        ...update(next, now, 'running'),
        startedAt: now,
        noteSeenVersion: room.note?.version,
      }
      state = this.commit('start:' + entry.id, (s) => replaceEntry(s, entry))
      const controller = new AbortController()
      this.active.set(entry.id, controller)
      this.starting = state
      void this.execute(entry, controller.signal)
      state = this.starting
      this.starting = undefined
      next = nextReady(state.entries, state.members, readOnlyDrivers)
    }
    return readOnlyDrivers ? { ...state, readOnlyDrivers } : state
  }

  private async execute(entry: Entry, signal: AbortSignal) {
    const { id } = entry
    let output: RunReport
    try {
      output = await this.coordinator.run(entry, signal)
    } catch (error) {
      output = { result: '', error: error instanceof Error ? error.message : '执行失败' }
    }
    this.active.delete(id)
    const done = this.commit('finish:' + id, (state) => {
      const current = state.entries.find((row) => row.id === id)!
      const at = Date.now()
      const next = finish(
        current,
        at,
        output.error ? { error: output.error, result: output.result } : { result: output.result },
      )
      if (output.uncertain) {
        next.status = 'unknown'
        next.recovery = '外部执行状态未确认，请先核对。'
      }
      if (output.model) next.capability = output.model
      if (output.continuation) next.continuation = output.continuation
      if (output.usage) next.usage = output.usage
      if (output.stepCount) next.stepCount = output.stepCount
      if (output.uncertain) next.absent = undefined
      else if (output.absent || next.absent) {
        next.status = 'stopped'
        next.absent = output.absent ?? next.absent
        next.error = ''
      }
      return settleAndWake(replaceEntry(state, next), next, at)
    })
    this.advance(done)
  }
}
