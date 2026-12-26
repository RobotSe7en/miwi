import { mkdir } from 'node:fs/promises'
import { toolBridge } from './bridge.ts'
import { refreshProject } from '../app/project.ts'
import { leadTools } from '../app/lead.ts'
import { inspectMember } from './capabilities.ts'
import { join } from 'node:path'
import type { Entry, LiveEvent, Snapshot } from '../app/public.ts'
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
import { lane, patchFrom, patchRequest } from '../app/coordination.ts'

export class Permissions {
  private requests = new Map<
    string,
    { description: string; requestId: string; settle: (answer: boolean) => void }
  >()
  constructor(private emit: (event: LiveEvent) => void) {}
  ask(entryId: string, description: string, signal: AbortSignal): Promise<boolean> {
    if (this.requests.has(entryId) || signal.aborted) return Promise.resolve(false)
    return new Promise((resolve) => {
      const requestId = crypto.randomUUID()
      const deny = () => this.cancel(entryId)
      const timer = setTimeout(deny, 120_000)
      signal.addEventListener('abort', deny, { once: true })
      this.requests.set(entryId, {
        description,
        requestId,
        settle: (answer) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', deny)
          resolve(answer)
        },
      })
      this.emit({ entryId, type: 'permission', description, requestId })
    })
  }
  cancel(entryId: string) {
    const request = this.requests.get(entryId)
    if (request) this.answer(entryId, false, request.requestId)
  }
  answer(entryId: string, allow: boolean, requestId: string) {
    const request = this.requests.get(entryId)
    if (!request || request.requestId !== requestId) throw Error('此授权请求已结束')
    this.requests.delete(entryId)
    request.settle(allow)
    this.emit({ type: 'answered', entryId })
  }
  replay() {
    for (const [entryId, { description, requestId }] of this.requests)
      this.emit({ entryId, type: 'permission', description, requestId })
  }
}

interface Records extends Store, SessionMemory {
  observe(id: string, fact: NativeFact): void
  fact(id: string): NativeFact
  bind(memberId: string, identity: string): void
}

export class Runtime implements Coordinator {
  readonly permissions: Permissions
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

  async inspect(id: string, bind = false, signal?: AbortSignal, harness = this.adapter(id)) {
    const member = this.store.load().members.find((m) => m.id === id && !m.archived)
    if (!member) throw Error('请重新选择可用成员')
    const profile = await inspectMember(member, harness, signal)
    signal?.throwIfAborted()
    if (bind && member.driver && profile.available) this.store.bind(member.id, profile.identity)
    return profile
  }

  // The host assigns IDs and checks that the tool still belongs to the lead after async checks.
  private tools(entry: Entry, signal: AbortSignal) {
    return leadTools(
      entry,
      () => this.store.load(),
      async (change, proposal) => {
        const room = this.store.load().rooms.find((r) => r.id === entry.roomId)!
        const write = proposal && (!proposal.role || proposal.role === 'execute')
        const project =
          write && room.project ? await refreshProject(this.git, room.project) : undefined
        // A suggestion alone must not start a different vendor's program.
        const target = proposal && this.store.load().members.find((m) => m.id === proposal.memberId)
        signal.throwIfAborted()
        this.record((state) => {
          const next = change(state)
          const row = next.entries.at(-1)!
          if (row.project && project) row.project = project
          if (target?.driver) row.capability = '批准后检测连接与权限'
          return next
        })
      },
    )
  }

  async run(entry: Entry, signal: AbortSignal, started: (dir: string) => void): Promise<RunReport> {
    const { id, roomId, memberId } = entry
    const harness = this.adapter(memberId)
    const profile = await this.inspect(memberId, true, signal, harness)
    const state = this.store.load()
    const member = state.members.find((m) => m.id === memberId)!
    const task = entry.kind === 'task'
    const write = task && (!entry.role || entry.role === 'execute')
    if (!profile.available || (write && !profile.writable))
      throw Error(profile.summary + '。' + profile.detail)
    const key = [roomId, memberId, lane(entry)].join('_')
    const directWrite = write && member.driver === 'codex'
    const sessionDir = join(this.root, 'sessions', key)
    let worktree: string | undefined
    signal.throwIfAborted()
    if (write && entry.project) {
      if (entry.inPlace) {
        const current = await this.git.inspect(entry.project.root)
        if (
          !directWrite ||
          current.head !== entry.project.head ||
          current.branch !== entry.project.branch ||
          current.root !== entry.project.root
        )
          throw Error('项目基线或权限已变化，无法直接实施')
        worktree = current.root
      } else worktree = await this.git.create(entry.project, id)
      started(worktree)
    }
    const cwd = directWrite ? worktree : sessionDir
    if (cwd === sessionDir && member.driver) await mkdir(sessionDir, { recursive: true })
    signal.throwIfAborted()
    const lead =
      !task &&
      !entry.direct &&
      !entry.originId &&
      this.store.load().rooms.find((r) => r.id === roomId)?.leadId === memberId
    const coordination = lead && profile.coordinate ? this.tools(entry, signal) : undefined
    const viaMcp = member.driver === 'acp' || member.driver === 'codex'
    const bridge = coordination && viaMcp ? await toolBridge(this.root, coordination) : undefined
    const guide =
      coordination && (bridge || !viaMcp)
        ? '你负责协调成员和用户。对明确的委派请求，按角色分别调用 propose_task 提案，设计和复核使用只读角色。用户批准前不得宣称已执行。需要澄清时用 ask_user，只依据获准状态和证据汇报。\n'
        : ''
    const brief = entry.criteria ? entry.text + '\n\n验收条件\n' + entry.criteria : entry.text
    const instruction = !task
      ? ''
      : !write
        ? '本次只做' +
          (entry.role === 'review' ? '复核' : '方案设计') +
          '，仅依据以下材料回答，不要修改文件或转派任务。\n'
        : directWrite
          ? ''
          : patchRequest
    const job: Job = {
      id,
      memberId,
      roomId,
      kind: write ? 'task' : 'chat',
      cwd,
      text: guide + instruction + brief,
      onText: (delta) => {
        if (!signal.aborted) this.live({ entryId: id, type: 'text', delta })
      },
      onPermission: (description) => this.permissions.ask(id, description, signal),
      onNative: (fact) => this.store.observe(id, fact),
      coordination,
      mcp: bridge?.config,
    }
    if (!task && member.driver) {
      job.sessionId = this.store.session(key)
      job.onSession = (handle) => this.store.remember(key, handle)
      if (member.driver === 'local') {
        job.history = state.entries
          .filter(
            (e) =>
              e.roomId === roomId &&
              e.memberId === memberId &&
              lane(e) === lane(entry) &&
              e.status === 'done' &&
              !e.question,
          )
          .slice(-6)
          .flatMap((e) => [
            { role: 'user', content: e.text },
            { role: 'assistant', content: e.result },
          ])
      }
    }
    try {
      signal.throwIfAborted()
      const result = await harness.run(job, signal)
      signal.throwIfAborted()
      if (!worktree || !entry.project) return { result }
      if (!directWrite) {
        const patch = patchFrom(result)
        if (!patch) return { result, error: '未生成可应用的统一差异，请补充文件内容后重新起草。' }
        try {
          await this.git.patch(worktree, patch)
        } catch (reason) {
          return { result, error: reason instanceof Error ? reason.message : '无法应用补丁' }
        }
      }
      const changes = entry.inPlace
        ? await this.git.currentDiff!(entry.project)
        : await this.git.diff(worktree, entry.project.head)
      return { result, changes, tests: this.store.fact(id).tests }
    } catch (cause) {
      const fact = this.store.fact(id)
      const uncertain = (directWrite && fact.state === 'inProgress') || fact.state === 'unconfirmed'
      return {
        result: '',
        tests: fact.tests,
        uncertain,
        error: cause instanceof Error ? cause.message : '执行失败',
      }
    } finally {
      this.permissions.cancel(id)
      await bridge?.close()
    }
  }
}
