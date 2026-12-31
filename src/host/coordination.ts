import { nativeReadOnly } from '../core/scheduling.ts'
import { answeredInputs } from '../core/user-input.ts'
import { validActor } from '../core/orchestration.ts'
import { NativeHarness } from '../harnesses/native/index.ts'
import { SdkHarness } from '../harnesses/sdk/index.ts'
import { discussionWatch } from './discussion-watch.ts'
import { Interactions } from './interactions.ts'
import { mkdir } from 'node:fs/promises'
import { toolBridge } from './bridge.ts'
import { refreshProject, observeProject } from '../app/project.ts'
import {
  discussionReminder,
  canDelegate,
  isNoteKind,
  type Entry,
  type ExecutionStep,
  type LiveEvent,
  type PermissionPrompt,
  type Snapshot,
} from '../app/public.ts'
import { createTools } from '../app/tools.ts'
import { buildPrompt } from '../app/prompts.ts'
import { Execution } from '../app/execution.ts'
import { join } from 'node:path'
import type {
  Coordinator,
  NativeFact,
  Job,
  Harness,
  SessionMemory,
  Store,
  Workspaces,
  RunReport,
} from '../app/ports.ts'
import { LiveSessions } from './live-sessions.ts'

type RunEvents = Pick<Job, 'onText' | 'onActivity' | 'onStep' | 'onModel' | 'onUserInput'> & {
  onPermission(prompt: string | PermissionPrompt, revoked?: AbortSignal): Promise<boolean>
}
type Progress = Omit<Extract<LiveEvent, { type: 'resume' }>, 'entryId' | 'type'>

interface Records extends Store, SessionMemory {
  saveStep(id: string, step: ExecutionStep): void
  observe(id: string, fact: NativeFact): void
  fact(id: string): NativeFact
  bind(memberId: string, identity: string): void
}

export class Runtime implements Coordinator {
  readonly readOnlyDrivers = [...NativeHarness.readOnlyDrivers, ...SdkHarness.readOnlyDrivers]
  readonly interactions: Interactions
  private readonly waiting = new LiveSessions()
  private readonly active = new Map<string, Progress>()
  constructor(
    private root: string,
    private store: Records,
    private git: Workspaces,
    private adapter: (id: string) => Harness,
    private live: (event: LiveEvent) => void,
    private record: (change: (state: Snapshot) => Snapshot) => void,
  ) {
    this.interactions = new Interactions(live)
  }

  synchronize(state: Snapshot) {
    this.waiting.retain((id) => {
      const e = state.entries.find((row) => row.id === id)
      return !!e && e.status === 'done' && validActor(state, e)
    })
  }

  replay() {
    for (const [entryId, progress] of this.active)
      this.live({ type: 'resume', entryId, ...progress, steps: progress.steps.slice() })
    this.interactions.replay()
  }

  private async session(
    entry: Entry,
    harness: Harness,
    signal: AbortSignal,
    events: RunEvents,
    started = this.store.load(),
    rebuild = false,
  ): Promise<RunReport> {
    const { id, roomId, memberId, project, sessionKey: key } = entry
    const cwd = project?.root ?? join(this.root, 'sessions', key)
    if (project) {
      const latest = await refreshProject(this.git, project)
      signal.throwIfAborted()
      const before = this.store.load()
      const next = observeProject(before, latest, id)
      if (next !== before) this.record(() => next)
    } else await mkdir(cwd, { recursive: true })
    signal.throwIfAborted()
    const agent = this.store.load().members.find((m) => m.id === memberId)!
    const readOnly = nativeReadOnly(entry, agent, this.readOnlyDrivers)
    const tools = canDelegate(agent)
      ? createTools(
          id,
          () => this.store.load(),
          (change) => {
            signal.throwIfAborted()
            this.record(change)
          },
          this.adapter,
          (description, action) => events.onPermission({ action, description }),
        )
      : undefined
    const native = agent.driver === 'acp' || agent.driver === 'codex'
    const retained = native && !rebuild ? this.waiting.take(key) : undefined
    let connection = retained?.session
    let bridge = retained?.bridge
    let parked = false
    try {
      if (connection && (!tools || !bridge?.attach(tools))) {
        connection.close()
        await bridge?.close()
        connection = undefined
        bridge = undefined
      }
      if (native && tools && !bridge) bridge = await toolBridge(this.root, tools)
      signal.throwIfAborted()
      const state = this.store.load()
      if (!validActor(state, entry)) throw Error('权限或角色已变更，未发送消息')
      const sessionId = rebuild ? undefined : (connection?.sessionId ?? this.store.session(key))
      const history =
        agent.driver === 'local'
          ? state.entries
              .filter((e) => e.sessionKey === key && e.status === 'done')
              .slice(-6)
              .flatMap((e) => [
                { role: 'user', content: e.text },
                { role: 'assistant', content: e.result },
              ])
          : undefined
      const report: RunReport = { result: '' }
      let rejected = false
      const job: Job = {
        ...events,
        id,
        roomId,
        memberId,
        cwd,
        readOnly,
        sessionId,
        history,
        publicActivity: true,
        effort: agent.persona?.effort,
        approval: entry.actor?.approval,
        text: buildPrompt(started, entry, !!sessionId, readOnly, !!tools && (!native || !!bridge)),
        tools,
        mcp: bridge?.config,
        onResumeRejected: () => {
          rejected = true
        },
        onIdle:
          native && bridge
            ? (session) => {
                parked = this.waiting.park(key, id, session, { bridge })
              }
            : undefined,
        onSession: (handle) => {
          if (!connection && sessionId === handle) report.continuation = 'restored'
          this.store.remember(key, handle)
        },
        onUsage: (usage) => {
          report.usage = usage
        },
        onNative: (fact) => this.store.observe(id, fact),
        onIdentity: (identity) => this.store.bind('native:' + memberId, identity),
      }
      try {
        report.result = connection
          ? await connection.append(job, signal)
          : await harness.run(job, signal)
      } catch (error) {
        if (!sessionId || !rejected || signal.aborted || rebuild) throw error
        await bridge?.close()
        bridge = undefined
        return await this.session(entry, harness, signal, events, started, true)
      }
      signal.throwIfAborted()
      if (connection) report.continuation = 'live'
      return report
    } catch (cause) {
      const status = this.store.fact(id).state
      return {
        result: '',
        error: cause instanceof Error ? cause.message : '会话中断',
        uncertain: !!project && !readOnly && (status === 'inProgress' || status === 'unconfirmed'),
      }
    } finally {
      connection?.close()
      this.interactions.cancel(id)
      if (!parked) await bridge?.close()
    }
  }

  async run(entry: Entry, signal: AbortSignal): Promise<RunReport> {
    const entryId = entry.id
    const dirty = new Set<number>()
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = () => {
      timer = undefined
      for (const index of dirty) this.store.saveStep(entryId, execution.steps[index]!)
      dirty.clear()
    }
    const deferWrite = (index: number) => {
      dirty.add(index)
      timer ??= setTimeout(() => {
        try {
          flush()
        } catch {
          // A terminal save or final flush retries pending rows synchronously.
        }
      }, 250)
    }
    const execution = new Execution(
      (step) => {
        if (step.state === 'running' && step.revision && isNoteKind(step.kind))
          deferWrite(step.index)
        else {
          this.store.saveStep(entryId, step)
          dirty.delete(step.index)
        }
        this.live({ type: 'step', entryId, step })
      },
      (event) => {
        deferWrite(event.index)
        this.live({ entryId, ...event })
      },
    )
    const current: Progress = { steps: execution.steps, text: '' }
    this.active.set(entryId, current)
    let permissionNote = ''
    let firstText = true
    const timeout = new AbortController()
    const watch =
      entry.blindBatchId || entry.batchId
        ? discussionWatch(
            () => {
              const label = discussionReminder
              current.activity = label
              this.live({ entryId, type: 'activity', label })
            },
            () => timeout.abort(),
          )
        : undefined
    if (watch) signal = AbortSignal.any([signal, timeout.signal])
    const touch = () => {
      watch?.touch()
      if (current.activity === discussionReminder) {
        current.activity = undefined
        this.live({ entryId, type: 'activity', label: '' })
      }
    }
    const accepting = () => !signal.aborted && this.active.get(entryId) === current
    try {
      const result = await this.session(entry, this.adapter(entry.memberId), signal, {
        onModel: (model) => {
          touch()
          if (!accepting() || typeof model !== 'string' || !model || current.model === model) return
          current.model = model
          this.live({ entryId, type: 'model', model })
        },
        onStep: (event) => {
          touch()
          if (accepting()) execution.update(event)
        },
        onActivity: (label) => {
          touch()
          if (!accepting() || current.activity === label) return
          current.activity = label
          this.live({ entryId, type: 'activity', label })
        },
        onText: (delta, replace) => {
          touch()
          if (!accepting()) return
          if (firstText && delta.trim()) {
            firstText = false
            const firstTextAt = Date.now()
            this.record((state) => ({
              ...state,
              entries: state.entries.map((row) =>
                row.id === entryId ? { ...row, firstTextAt } : row,
              ),
            }))
          }
          current.text = replace ? delta : current.text + delta
          this.live({ entryId, type: 'text', delta, replace })
        },
        onUserInput: entry.blindBatchId ? undefined : async (prompt, revoked) => {
          if (!accepting()) return { kind: 'cancel' }
          watch?.pause()
          const reply = await this.interactions
            .input(entryId, prompt, signal, revoked)
            .finally(() => watch?.resume())
          if (!accepting() || revoked?.aborted) return { kind: 'cancel' }
          const inputs = answeredInputs(prompt, reply)
          if (inputs.length) this.record((state) => ({
            ...state,
            entries: state.entries.map(row => row.id === entryId
              ? { ...row, inputs: [...(row.inputs ?? []), ...inputs] }
              : row),
          }))
          return reply
        },
        onPermission: async (prompt, revoked) => {
          if (!accepting()) return false
          watch?.pause()
          const allow = await this.interactions
            .ask(entryId, prompt, signal, revoked)
            .finally(() => watch?.resume())
          if (!allow && !revoked?.aborted && accepting()) permissionNote = '已拒绝本次授权。'
          return allow
        },
      })
      if (timeout.signal.aborted) result.absent = 'timeout'
      if (permissionNote && result.error && !signal.aborted)
        result.error = permissionNote + result.error
      if (current.steps.length) result.stepCount = current.steps.length
      if (current.model) result.model = current.model
      return result
    } finally {
      watch?.close()
      this.active.delete(entryId)
      clearTimeout(timer)
      flush()
    }
  }
}
