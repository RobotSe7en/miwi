import { recordPeerReply } from '../app/peer-tools.ts'
import { fallbackFormat, taskReply } from '../app/task-tools.ts'
import { nativeReadOnly } from '../core/scheduling.ts'
import { NativeHarness } from '../harnesses/native/index.ts'
import { SdkHarness } from '../harnesses/sdk/index.ts'
import { groupResources, resourceGuidance } from '../app/group-resources.ts'
import { discussionWatch } from './discussion-watch.ts'
import { addressedText, groupMessage, groupTools } from '../app/group.ts'
import { chairUpdates } from '../app/chair-updates.ts'
import { actorSession, chairTurn } from '../core/group-memory.ts'
import { neutralRole } from '../core/discussion-context.ts'
import { Permissions } from './permissions.ts'
import { mkdir } from 'node:fs/promises'
import { toolBridge } from './bridge.ts'
import { refreshProject, observeProject } from '../app/project.ts'
import {
  discussionReminder,
  canDelegate,
  isCoordinator,
  isNoteKind,
  roleApproval,
} from '../app/public.ts'
import { delegationGuidance, deliveryGuidance } from '../core/cooperation.ts'
import { messageApproval } from '../core/approval.ts'
import { canCoordinate, coordinatorTools, leadTools } from '../app/lead.ts'
import { participantTools } from '../app/participation.ts'
import { projectChats, readingGuidance } from '../app/project-chats.ts'
import { Execution } from '../app/execution.ts'
import { join } from 'node:path'
import type {
  ChatSource,
  Entry,
  ExecutionStep,
  Inference,
  LiveEvent,
  Snapshot,
} from '../app/public.ts'
import type {
  Coordinator,
  GroupRecords,
  NativeFact,
  Job,
  Harness,
  SessionMemory,
  Store,
  Workspaces,
  RunReport,
} from '../app/ports.ts'
import { LiveSessions } from './live-sessions.ts'
import { awaitingReply, lane, ordinaryChat } from '../app/coordination.ts'

type RunEvents = Pick<Job, 'onText' | 'onActivity' | 'onPermission' | 'onStep' | 'onModel'>
type Progress = Omit<Extract<LiveEvent, { type: 'resume' }>, 'entryId' | 'type'>

interface Records extends Store, SessionMemory, GroupRecords {
  saveStep(id: string, step: ExecutionStep): void
  observe(id: string, fact: NativeFact): void
  fact(id: string): NativeFact
  bind(memberId: string, identity: string): void
}

function publicActivity(entry: Entry) {
  return entry.role !== 'arrange' && entry.task?.phase !== 'peer_reply'
}

function localHistory(state: Snapshot, entry: Entry, origins: Map<string, Entry>) {
  const current = lane(entry, origins)
  return state.entries
    .filter(
      (e) =>
        e.roomId === entry.roomId &&
        e.memberId === entry.memberId &&
        e.actor?.version === entry.actor?.version &&
        lane(e, origins) === current &&
        e.status === 'done' &&
        !e.question,
    )
    .slice(-6)
    .flatMap((e) => [
      { role: 'user', content: addressedText(e) },
      { role: 'assistant', content: e.result },
    ])
}

export class Runtime implements Coordinator {
  readonly readOnlyDrivers = [...NativeHarness.readOnlyDrivers, ...SdkHarness.readOnlyDrivers]
  readonly permissions: Permissions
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
    this.permissions = new Permissions(live)
  }

  synchronize(state: Snapshot) {
    this.waiting.retain((id) => awaitingReply(id, state))
  }

  replay() {
    for (const [entryId, progress] of this.active)
      this.live({ type: 'resume', entryId, ...progress, steps: progress.steps.slice() })
    this.permissions.replay()
  }

  private tools(
    entry: Entry,
    signal: AbortSignal,
    master: boolean,
    projectIds?: Map<string, string>,
  ) {
    const load = () => this.store.load()
    const save = async (change: (s: Snapshot) => Snapshot) => {
      signal.throwIfAborted()
      this.record(change)
    }
    const state = load()
    const room = state.rooms.find((r) => r.id === entry.roomId)
    if (!room || !canCoordinate(state, entry, room)) return
    const tools = master
      ? coordinatorTools(entry, load, save, () => this.permissions.waiting(), projectIds)
      : leadTools(entry, load, save)
    return tools.roster ? tools : undefined
  }

  // Each participant owns one native conversation per thread. Delegated work
  // never resumes the user's private exchange with that participant.
  private async session(
    entry: Entry,
    harness: Harness,
    signal: AbortSignal,
    events: RunEvents,
    lookup: (name: string, sources: ChatSource[]) => void,
    rebuild = false,
  ): Promise<RunReport> {
    const { id, memberId, roomId, project } = entry
    let state = this.store.load()
    const room = state.rooms.find((r) => r.id === roomId)!
    const agent = state.members.find((m) => m.id === memberId)!
    const origins = new Map<string, Entry>()
    if (agent.driver === 'local' || entry.cooperation || entry.relay?.phase === 'return') {
      for (const row of state.entries)
        if (row.roomId === roomId && (row.grant || row.relay?.phase === 'dispatch'))
          origins.set(row.id, row)
    }
    const approval = messageApproval(entry, agent, state.entries)
    // A native thread may retain tool decisions as well as the conversation.
    const permissionKey = approval && approval !== roleApproval(agent) ? '_mode-' + approval : ''
    const chair = chairTurn(entry)
    const readOnly = nativeReadOnly(entry, agent, this.readOnlyDrivers)
    const discussion = actorSession(entry, room, agent, state.entries)
    const keyFor = (slot: string) =>
      [roomId, memberId, slot].join('_') + (entry.actor ? '_v' + entry.actor.version : '')
    const slot = keyFor(discussion?.key ?? lane(entry, origins))
    const key = slot + permissionKey
    const saved = discussion?.append ? this.store.session(key) : undefined
    const directory =
      !chair && discussion?.append && !saved && !this.waiting.ready(slot)
        ? keyFor(lane(entry))
        : key
    let cwd = project?.root || join(this.root, 'sessions', directory)
    // A non-writing chair still needs the starting branch for its workers.
    const workspace = project ?? (entry.post?.implementation ? room.project : undefined)
    if (workspace) {
      const latest = await refreshProject(this.git, workspace)
      signal.throwIfAborted()
      const before = this.store.load()
      const after = observeProject(before, latest, id)
      if (after !== before) this.record(() => after)
      state = this.store.load()
    }
    if (!project) await mkdir(cwd, { recursive: true })
    const group =
      entry.post?.group && canDelegate(agent)
        ? groupTools(
            entry,
            room,
            state,
            (change) => {
              signal.throwIfAborted()
              this.record(change)
            },
            () => this.store.load(),
          )
        : undefined
    const nativeBridge = agent.driver === 'acp' || agent.driver === 'codex'
    const master = isCoordinator(room)
    const team = master
      ? !entry.relay && room.coordinated?.length
      : (!entry.relay || entry.relay.phase === 'dispatch') &&
        room.team?.some((row) => row.memberId !== memberId)
    const ordinary = nativeBridge && !entry.post?.group && ordinaryChat(entry)
    const liveScope = [
      key,
      cwd,
      readOnly,
      room.authority?.team?.[memberId],
      entry.grant && room.authority?.seq,
    ].join('\0')
    const retained = discussion?.append || ordinary ? this.waiting.take(slot, liveScope) : undefined
    if (!retained) this.waiting.drop(slot)
    const projectIds =
      master && ordinary ? (retained?.projectIds ?? new Map<string, string>()) : undefined
    let connection = retained?.session
    let bridge = retained?.bridge
    let parked = false
    try {
      const coordination =
        team && canDelegate(agent) ? this.tools(entry, signal, master, projectIds) : undefined
      const participation =
        entry.cooperation && entry.cooperation.phase !== 'return'
          ? participantTools(
              entry,
              () => this.store.load(),
              (change) => {
                signal.throwIfAborted()
                this.record(change)
              },
            )
          : undefined
      const tools = coordination ?? participation ?? group
      const chats =
        canDelegate(agent) && entry.grant && !entry.relay && !entry.cooperation
          ? projectChats(
              entry,
              () => this.store.load(),
              signal,
              (name, sources, matches) => {
                events.onStep?.({
                  id: 'lookup-' + crypto.randomUUID(),
                  state: 'done',
                  kind: 'tool',
                  detail: name,
                  sources,
                  matches,
                })
              },
            )
          : undefined
      const resources = canDelegate(agent)
        ? groupResources(
            entry,
            () => this.store.load(),
            (change) => {
              signal.throwIfAborted()
              this.record(change)
            },
            this.store,
            lookup,
          )
        : undefined
      const needsBridge = nativeBridge && !!(tools || chats || resources)
      if (
        connection &&
        (needsBridge !== !!bridge || (bridge && !bridge.attach(tools, chats, resources)))
      ) {
        connection.close()
        await bridge?.close()
        connection = undefined
        bridge = undefined
      }
      if (needsBridge && !bridge) bridge = await toolBridge(this.root, tools, chats, resources)
      signal.throwIfAborted()
      const parent = !rebuild && discussion?.append ? (connection?.sessionId ?? saved) : undefined
      const previous = parent ? discussion?.previous : undefined
      const updates = chair ? chairUpdates(entry, state, previous, this.store) : undefined
      const message = entry.post?.group
        ? groupMessage(
            entry,
            state,
            group,
            !!parent,
            discussion?.previous,
            updates?.text,
            this.store,
          )
        : addressedText(entry)
      const duty =
        entry.cooperation?.workerId === memberId
          ? entry.cooperation.duty
          : room.team?.find((row) => row.memberId === memberId)?.duty
      const introduce = (!connection && !parent) || (chair && !discussion?.introduced)
      const prompt =
        introduce && !neutralRole(entry) && (agent.persona || duty)
          ? [
              '你的角色是「' + agent.name + '」。',
              agent.persona?.instructions,
              duty && '本项目分工为「' + duty + '」。',
              '本轮消息\n' + message,
            ]
              .filter(Boolean)
              .join('\n\n')
          : message
      const instructions = coordination?.sendProject
        ? [
            '你负责跨项目协调。仅用本轮下表的 projectId 调用 send_to_project。默认交给项目负责人，明确点名时传 memberId。等待交付自动回传。',
            '项目编号 | 项目名 | 成员编号与角色名称。编号和返回单号仅用于调用工具。',
            coordination.roster,
            delegationGuidance,
            prompt,
          ].join('\n\n')
        : coordination
          ? [
              '本轮可委托的项目成员（成员编号 | 角色名称 | 程序 | 能力 | 分工）。编号和返回单号仅用于调用工具。',
              coordination.roster,
              delegationGuidance,
              '如需委托，直接调用 wim 的 send_to_agent，传入 memberId（第一列编号）、text 和可选的 criteria。成员交付会直接回传给你汇总。无需查找本机配置或轮询。若本轮没有协作工具，请直接说明。',
              prompt,
            ].join('\n\n')
          : (entry.cooperation && !entry.reportIds) || entry.relay?.phase === 'dispatch'
            ? deliveryGuidance + '\n\n' + prompt
            : prompt
      const mainText = connection
        ? prompt
        : chats && (!nativeBridge || bridge)
          ? readingGuidance(chats) + '\n\n' + instructions
          : instructions
      const available = nativeBridge && !bridge ? undefined : resources
      const guided = !!parent && (!chair || !!discussion?.guided)
      const guidance = resourceGuidance(entry, state, available, this.store, guided)
      const text = [
        guidance,
        entry.role !== 'arrange' && updates?.text,
        mainText,
        !available && fallbackFormat(entry),
      ]
        .filter(Boolean)
        .join('\n\n')
      // Permissions can change while waiting for mkdir, Git or the MCP bridge.
      // A queued request may finish with fewer tools, but it cannot resume a
      // session that still remembers previously granted projects.
      const origin = entry.relay?.phase === 'return' ? origins.get(entry.relay.rootId) : entry
      const epoch = origin?.grant?.readEpoch
      const retired =
        epoch !== undefined &&
        epoch !== (this.store.load().rooms.find((r) => r.id === roomId)?.authority?.seq ?? 0)
      if (retired && !project) {
        cwd = join(this.root, 'sessions', 'isolated-' + id)
        await mkdir(cwd, { recursive: true })
        signal.throwIfAborted()
      }
      const standalone = !!entry.post?.group || retired
      const sessionId = standalone ? parent : (connection?.sessionId ?? this.store.session(key))
      let groupHandle: string | undefined
      const inference: Inference = {}
      if (updates?.seen) inference.seen = updates.seen
      let rejected = false
      const job: Job = {
        onResumeRejected: () => {
          rejected = true
        },
        ...events,
        readOnly,
        publicActivity: publicActivity(entry),
        id,
        memberId,
        roomId,
        effort: agent.persona?.effort,
        approval,
        cwd,
        text,
        coordination,
        projectChats: chats,
        resources: available,
        participation,
        group,
        mcp: bridge?.config,
        history:
          agent.driver === 'local' && !standalone ? localHistory(state, entry, origins) : undefined,
        sessionId,
        onIdle:
          (ordinary && !retired && (!needsBridge || bridge)) || discussion
            ? (session) => {
                parked = this.waiting.park(slot, id, session, {
                  scope: liveScope,
                  bridge,
                  projectIds,
                })
              }
            : undefined,
        onSession: (handle) => {
          if (sessionId && handle === sessionId && !connection) inference.continuation = 'restored'
          if (discussion) groupHandle = handle
          else if (!standalone) this.store.remember(key, handle)
        },
        onUsage: (usage) => {
          inference.usage = usage
        },
        onNative: (fact) => this.store.observe(id, fact),
        onIdentity: (identity) => this.store.bind('native:' + memberId, identity),
      }
      const result = connection
        ? await connection.append(job, signal)
        : await harness.run(job, signal).catch((error: unknown) => {
            if (!parent || !rejected || signal.aborted) throw error
            return undefined
          })
      // Only an explicit rejection before the native turn started can be retried.
      if (result === undefined) {
        await bridge?.close()
        bridge = undefined
        return await this.session(entry, harness, signal, events, lookup, true)
      }
      signal.throwIfAborted()
      if (connection) inference.continuation = 'live'
      if (groupHandle) this.store.remember(key, groupHandle)
      const question = entry.task?.replyFor
      if (
        question &&
        result.trim() &&
        this.store.peerMessage(roomId, question.messageId)?.status === 'open'
      ) {
        recordPeerReply(
          entry,
          { inReplyTo: question.messageId, body: result },
          this.store,
          this.record,
        )
      }
      const answer =
        question && result.trim()
          ? '已答复 ' + question.messageId
          : (!available || agent.driver === 'local') && (entry.task || entry.post?.implementation)
            ? taskReply(entry, result, this.record)
            : result
      return {
        result: answer,
        followup: group?.followup,
        inference:
          inference.continuation || inference.usage || inference.seen ? inference : undefined,
      }
    } catch (cause) {
      const status = this.store.fact(id).state
      return {
        result: '',
        error: cause instanceof Error ? cause.message : '会话中断',
        uncertain: !!project && (status === 'inProgress' || status === 'unconfirmed'),
      }
    } finally {
      connection?.close()
      this.permissions.cancel(id)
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
    let firstText = !!entry.post?.group
    const timeout = new AbortController()
    const watch = ['opinion', 'respond', 'alternative'].includes(entry.role ?? '')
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
      const result = await this.session(
        entry,
        this.adapter(entry.memberId),
        signal,
        {
          onModel: (model) => {
            touch()
            if (!accepting() || typeof model !== 'string' || !model || current.model === model)
              return
            current.model = model
            this.live({ entryId, type: 'model', model })
          },
          onStep: (event) => {
            touch()
            // Private handoffs and peer replies must not enter the public transcript.
            if (publicActivity(entry) && accepting()) execution.update(event)
          },
          onActivity: (label) => {
            touch()
            if (!publicActivity(entry) || !accepting() || current.activity === label) return
            current.activity = label
            this.live({ entryId, type: 'activity', label })
          },
          onText: (delta, replace) => {
            touch()
            if (!publicActivity(entry) || !accepting()) return
            if (firstText && delta.trim()) {
              firstText = false
              const firstTextAt = Date.now()
              this.record((state) => ({
                ...state,
                entries: state.entries.map((row) =>
                  row.id === entryId
                    ? { ...row, inference: { ...row.inference, firstTextAt } }
                    : row,
                ),
              }))
            }
            current.text = replace ? delta : current.text + delta
            this.live({ entryId, type: 'text', delta, replace })
          },
          onPermission: async (description, revoked) => {
            if (!accepting()) return false
            watch?.pause()
            const allow = await this.permissions
              .ask(entryId, description, signal, revoked)
              .finally(() => watch?.resume())
            if (!allow && !revoked?.aborted && accepting()) permissionNote = '已拒绝本次授权。'
            return allow
          },
        },
        (name, sources) => {
          if (accepting()) execution.lookup(name, sources)
        },
      )
      if (timeout.signal.aborted) result.inference = { ...result.inference, absent: 'timeout' }
      if (permissionNote && result.error && !signal.aborted)
        result.error = permissionNote + result.error
      if (current.steps.length) result.stepCount = current.steps.length
      if (
        (entry.task || entry.cooperation || entry.relay?.phase === 'dispatch') &&
        execution.checks.length
      )
        result.checks = execution.checks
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
