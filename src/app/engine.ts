import { nextReady } from '../core/scheduling.ts'
import { finish, interrupted, update } from '../core/tasks.ts'
import { queueReport } from './coordination.ts'
import { apply, replaceEntry, type Prepared } from './commands.ts'
import type { Harness, Store, Coordinator, RunReport } from './ports.ts'
import type { Entry, Snapshot } from './public.ts'

/** A single owner per database. Only a committed running row can reach a harness. */
export class RoomEngine {
  private readonly active = new Map<string, AbortController>()

  constructor(
    private readonly store: Store,
    private readonly adapter: (memberId: string) => Harness,
    private readonly publish: (state: Snapshot) => void,
    private readonly coordinator?: Coordinator,
  ) {}

  start() {
    let state = this.store.load()
    if (state.entries.some((e) => e.status === 'running' || e.status === 'stopping')) {
      state = this.commit('recover:' + state.revision, (current) => ({
        ...current,
        entries: current.entries.map((e) => interrupted(e, Date.now())),
      }))
    }
    return this.drain(state)
  }

  dispatch({ requestId, command, project, facts }: Prepared): Snapshot {
    const state = this.commit(
      requestId,
      (current) => apply(current, command, requestId, Date.now(), project, facts),
      command,
    )
    if (
      command.type === 'stop' &&
      state.entries.some((e) => e.id === command.entryId && e.status === 'stopping')
    ) {
      this.active.get(command.entryId)?.abort()
    }
    return this.drain(state)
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
    this.publish(this.drain(this.commit(crypto.randomUUID(), change)))
  }

  private drain(state: Snapshot): Snapshot {
    let next = nextReady(state.entries, state.members)
    while (next) {
      const entry = { ...update(next, Date.now(), 'running'), startedAt: Date.now() }
      state = this.commit('start:' + entry.id, (s) => replaceEntry(s, entry))
      const controller = new AbortController()
      this.active.set(entry.id, controller)
      void this.execute(entry, controller.signal)
      next = nextReady(state.entries, state.members)
    }
    return state
  }

  private async execute(entry: Entry, signal: AbortSignal) {
    const { id, roomId, memberId, text, kind } = entry
    let output: RunReport
    try {
      output = this.coordinator
        ? await this.coordinator.run(entry, signal, (worktree) => {
            this.publish(
              this.commit('work:' + id, (s) => {
                const row = s.entries.find((e) => e.id === id)!
                return replaceEntry(s, { ...row, worktree })
              }),
            )
          })
        : { result: await this.adapter(memberId).run({ id, roomId, memberId, text, kind }, signal) }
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
      if (next.status !== 'stopped') {
        next.tests = output.tests
        next.changes = output.changes
        next.proposal = output.proposal
      }
      return queueReport(replaceEntry(state, next), next, at)
    })
    this.publish(this.drain(done))
  }
}
