import { missingReport } from '../core/task-state.ts'
import { nextReady } from '../core/scheduling.ts'
import { readPlan } from './handoff.ts'
import { discussionOutcome } from '../core/discussion.ts'
import { finish, interrupted, needsRecovery, update } from '../core/turns.ts'
import { queueReport } from './coordination.ts'
import { apply, replaceEntry, type Prepared } from './commands.ts'
import type { Store, Coordinator, RunReport } from './ports.ts'
import type { Entry, Snapshot } from './public.ts'

/** A single owner per database. Only a committed running row can reach a harness. */
export class RoomEngine {
  private readonly active = new Map<string, AbortController>()

  constructor(
    private readonly store: Store,
    private readonly publish: (state: Snapshot) => void,
    private readonly coordinator: Coordinator,
  ) {}

  start() {
    let state = this.store.load()
    if (state.entries.some(needsRecovery)) {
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
    if (this.active.size)
      for (const row of state.entries)
        if (row.status === 'stopping') this.active.get(row.id)?.abort()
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
    this.coordinator.synchronize?.(state)
    const { readOnlyDrivers } = this.coordinator
    let next = nextReady(state.entries, state.members, readOnlyDrivers)
    while (next) {
      const entry = { ...update(next, Date.now(), 'running'), startedAt: Date.now() }
      state = this.commit('start:' + entry.id, (s) => replaceEntry(s, entry))
      const controller = new AbortController()
      this.active.set(entry.id, controller)
      void this.execute(entry, controller.signal)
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
      if (current.role === 'arrange' && current.status === 'running' && !output.error)
        output.plan = readPlan(current, state, output.result)
      output.error ??= missingReport(current, state.entries, output.result)
      const outcome = current.post?.panel
        ? discussionOutcome(current, output)
        : output.error
          ? { error: output.error, result: output.result }
          : { result: output.result }
      const next = finish(current, at, outcome)
      if (output.uncertain) {
        next.status = 'unknown'
        next.recovery = '外部执行状态未确认，请先核对。'
      }
      if (output.model) next.capability = output.model
      if (output.inference) next.inference = { ...current.inference, ...output.inference }
      if (next.inference?.absent && !output.uncertain) {
        next.status = 'stopped'
        next.error = ''
      }
      if (output.stepCount) next.stepCount = output.stepCount
      if (next.task && output.checks && next.status === 'done')
        next.task = { ...next.task, checks: output.checks }
      if (next.cooperation && output.checks && next.status === 'done')
        next.cooperation = { ...next.cooperation, checks: output.checks }
      if (next.relay && !next.cooperation && output.checks && next.status === 'done')
        next.relay = { ...next.relay, checks: output.checks }
      return queueReport(replaceEntry(state, next), next, at, output.followup)
    })
    this.publish(this.drain(done))
  }
}
