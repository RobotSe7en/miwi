import { join, dirname } from 'node:path'
import { RoomEngine } from '../app/engine.ts'
import { changes } from '../app/updates.ts'
import { randomUUID } from 'node:crypto'
import { currentEntry } from '../app/commands.ts'
import { handoff, rollbackHandoff } from '../app/external.ts'
import { verifyNode, evidence, checkFiles } from './evidence.ts'
import { ProjectActions } from '../app/project.ts'
import type { Harness } from '../app/ports.ts'
import type { HostAction, Snapshot, Request } from '../app/public.ts'
import { DemoHarness } from '../harnesses/demo.ts'
import { NativeHarness } from '../harnesses/native/index.ts'
import { SdkHarness } from '../harnesses/sdk/index.ts'
import { OllamaHarness } from '../harnesses/ollama.ts'
import { GitWorkspaces } from '../git/workspaces.ts'
import { SQLiteStore } from '../storage/sqlite.ts'
import { Runtime } from './coordination.ts'

const port = process.parentPort
const file = process.argv[2]!
const root = dirname(file)
const database = new SQLiteStore(file)
const git = new GitWorkspaces(join(root, 'worktrees'))
const actions = new ProjectActions(git)

function adapter(id: string): Harness {
  const member = database.load().members.find((m) => m.id === id && !m.archived)
  if (!member) throw new Error('成员未连接')
  switch (member.driver) {
    case 'codex':
    case 'pi':
    case 'acp':
      return new NativeHarness(member)
    case 'claude':
    case 'copilot':
      return new SdkHarness(member)
    case 'local':
      return new OllamaHarness(member.model!)
    default:
      return new DemoHarness(member.canWrite ? 'implementer' : 'planner')
  }
}

const runtime: Runtime = new Runtime(
  root,
  database,
  git,
  adapter,
  (live) => port.postMessage({ live }),
  (change) => engine.record(change),
)
const engine = new RoomEngine(database, adapter, publish, runtime)
let previous = engine.start()
function publish(next: Snapshot) {
  if (next.revision <= previous.revision) return
  port.postMessage({ state: changes(previous, next) })
  previous = next
}

const busy = new Set<string>()
async function dispatch(request: Request, mobile = false) {
  const { command: c, requestId } = request
  if (database.received(requestId, c)) return
  const entry = 'entryId' in c ? currentEntry(previous, c) : undefined
  if (mobile && entry?.inPlace && ['edit', 'approve'].includes(c.type))
    throw Error('直接写入需要在电脑端确认')
  if (entry && busy.has(entry.id)) throw Error('正在核对或更新此任务，请稍候')
  const lock =
    entry && ['verify', 'apply', 'cleanup', 'returnExternal', 'reconcile'].includes(c.type)
      ? entry.id
      : undefined
  if (lock) busy.add(lock)
  try {
    const prepared = await actions.prepare(request, previous)
    if (c.type === 'draft' || c.type === 'edit' || (c.type === 'retry' && entry?.kind === 'task')) {
      const profile = await runtime.inspect(c.type === 'retry' ? entry!.memberId : c.memberId, true)
      prepared.facts = { capability: profile.summary }
    }
    if (entry) {
      if (c.type === 'verify') {
        if (!entry.worktree || entry.status !== 'review' || entry.inPlace || !entry.project)
          throw Error('仅能在待验收的独立工作区运行测试')
        const now = await git.diff(entry.worktree, entry.project.head)
        if (now.blocked || now.diff !== entry.changes?.diff)
          throw Error('工作区有新改动，请重新核对后再执行')
        const tests = await verifyNode(entry.worktree)
        prepared.facts = { tests, changes: await checkFiles(entry, git) }
      }
      if (c.type === 'resolve' && entry.project && !entry.external) {
        const member = previous.members.find((m) => m.id === entry.memberId)!
        prepared.facts = await evidence(entry, member, database.fact(entry.id), git)
      }
      if (c.type === 'reconcile' || c.type === 'returnExternal') {
        if (entry.status !== 'unknown' || !!entry.external !== (c.type === 'returnExternal'))
          throw Error('此任务当前无需核对')
        const member = previous.members.find((m) => m.id === entry.memberId)!
        prepared.facts = await evidence(entry, member, database.fact(entry.id), git)
      }
    }
    publish(engine.dispatch(prepared))
  } finally {
    if (lock) busy.delete(lock)
  }
}

// Reconnect to known attempts only for a status check. Never resend a prompt.
async function recover() {
  for (const entry of previous.entries.filter(
    (e) => e.status === 'unknown' && !e.external && e.project,
  )) {
    try {
      await dispatch({
        requestId: randomUUID(),
        command: { type: 'reconcile', entryId: entry.id, version: entry.version, roomId: entry.roomId },
      })
    } catch {
      /* Unconfirmed attempts remain reserved and can be rechecked manually. */
    }
  }
}
void recover()

async function handle(action: HostAction) {
  switch (action.type) {
    case 'snapshot':
      return previous
    case 'permissions':
      return runtime.permissions.replay()
    case 'load':
      port.postMessage({ state: previous })
      runtime.permissions.replay()
      return
    case 'inspect':
      return git.inspect(action.path)
    case 'dispatch':
      return dispatch(action.request, action.mobile)
    case 'probe':
      return (await runtime.inspect(action.memberId)).summary
    case 'capabilities': {
      const profile = await runtime.inspect(action.memberId, true)
      return [
        profile.summary,
        profile.detail,
        profile.writable ? '可接收实施任务。' : '未启用实施。',
        profile.coordinate ? '可用主控提案工具。' : '可手动转为任务。',
      ].join('\n')
    }
    case 'releaseExternal':
      return engine.record((state) => rollbackHandoff(state, action.entryId))
    case 'answer':
      return runtime.permissions.answer(action.entryId, action.allow, action.requestId)
    case 'context':
      return previous.rooms.find((r) => r.id === action.roomId)?.project?.root
    case 'directory': {
      const current = previous.entries.find((e) => e.id === action.entryId)
      if (!current) throw new Error('该记录不存在')
      if (action.target === 'folder') return current.worktree
      if (action.target !== 'official' || busy.has(action.entryId)) throw Error('此任务正在更新')
      engine.record((state) => handoff(state, action.entryId))
      return current.worktree ?? previous.rooms.find((r) => r.id === current.roomId)?.project?.root
    }
  }
}

port.on('message', async ({ data }: { data: { seq: number; action: HostAction } }) => {
  const { seq, action } = data
  try {
    const value = await handle(action)
    port.postMessage({ seq, value })
  } catch (cause) {
    port.postMessage({ seq, error: cause instanceof Error ? cause.message : '操作失败' })
  }
})
