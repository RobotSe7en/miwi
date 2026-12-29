import { projectItem } from './project-files.ts'
import { dirname } from 'node:path'
import { messageProject } from '../core/scheduling.ts'
import { RoomEngine } from '../app/engine.ts'
import { changes, publicSnapshot } from '../app/updates.ts'
import { randomUUID } from 'node:crypto'
import { currentEntry } from '../app/commands.ts'
import { evidence } from './evidence.ts'
import { currentChanges, refreshProject, observeProject } from '../app/project.ts'
import type { Harness } from '../app/ports.ts'
import { projectUnavailable, type HostAction, type Snapshot, type Request, type ProjectInfo } from '../app/public.ts'
import { NativeHarness } from '../harnesses/native/index.ts'
import { SdkHarness } from '../harnesses/sdk/index.ts'
import { OllamaHarness } from '../harnesses/ollama.ts'
import { GitWorkspaces } from '../git/workspaces.ts'
import { SQLiteStore } from '../storage/sqlite.ts'
import { discoverAgents } from '../harnesses/shared/discovery.ts'
import { registerAgents } from '../app/agents.ts'
import { Runtime } from './coordination.ts'

const port = process.parentPort
const file = process.argv[2]!
const root = dirname(file)
const database = new SQLiteStore(file)
const git = new GitWorkspaces()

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
const engine = new RoomEngine(database, publish, runtime)
let previous = engine.start()
function publish(next: Snapshot) {
  if (next.revision <= previous.revision) return
  port.postMessage({ state: changes(previous, next) })
  previous = next
}

async function dispatch(request: Request) {
  const { command, requestId } = request
  if (database.received(requestId, command)) return
  if (command.type === 'chat' || command.type === 'handover' || command.type === 'retry') {
    const room = previous.rooms.find(r => r.id === command.roomId)
    const ids = command.type === 'retry' ? [currentEntry(previous, command).memberId]
      : command.type === 'chat' && command.mentions ? command.mentions.map(m => m.memberId)
      : [command.memberId]
    const target = room && previous.members.some(m => ids.includes(m.id) && messageProject(m, room)) && room.project
    if (target) {
      try { await refreshProject(git, target) }
      catch { throw Error(projectUnavailable) }
    }
  }
  const project =
    command.type === 'createRoom' && command.path ? await git.inspect(command.path) : undefined
  if (command.type === 'reconcile' || command.type === 'resolve') {
    const entry = currentEntry(previous, command)
    if (entry.status !== 'unknown') throw Error('该消息无需核对')
    const member = previous.members.find((m) => m.id === entry.memberId)!
    const facts = await evidence(member, database.fact(entry.id))
    publish(engine.dispatch({ ...request, facts }))
    return
  }
  publish(engine.dispatch({ ...request, project }))
}

// Reconnect to known attempts only for a status check. Never resend a prompt.
async function recover() {
  for (const entry of previous.entries.filter((e) => e.status === 'unknown' && e.project)) {
    try {
      await dispatch({
        requestId: randomUUID(),
        command: {
          type: 'reconcile',
          entryId: entry.id,
          version: entry.version,
          roomId: entry.roomId,
        },
      })
    } catch {
      /* Unconfirmed attempts remain reserved and can be rechecked manually. */
    }
  }
}
void recover()

function observed(project: ProjectInfo) {
  const next = observeProject(previous, project)
  if (next !== previous) engine.record(() => next)
  return project
}

async function handle(action: HostAction) {
  switch (action.type) {
    case 'discover': {
      const catalog = await discoverAgents()
      const next = registerAgents(previous, catalog)
      if (next !== previous) engine.record(() => next)
      return catalog
    }
    case 'snapshot':
      return publicSnapshot(previous)
    case 'replay':
      return runtime.replay()
    case 'groupVersion':{
      const {kind,roomId,version}=action
      if(!previous.rooms.some(r=>r.id===roomId && r.chat?.participants) || !Number.isInteger(version)) throw Error('请重新选择群资料')
      return kind==='board'?database.board(roomId,version):database.plan(roomId,version)
    }
    case 'steps':
      if (typeof action.entryId !== 'string') throw Error('无效的消息编号')
      return database.steps(action.entryId)
    case 'load':
      port.postMessage({ state: publicSnapshot(previous) })
      runtime.replay()
      return
    case 'refresh':
    case 'projectItem':
    case 'changes': {
      const project = previous.rooms.find((r) => r.id === action.roomId)?.project
      if (!project) throw Error('请先打开项目')
      if (action.type === 'projectItem') return projectItem(project.root, action.path)
      if (action.type === 'changes') return currentChanges(git, project, observed, action.file)
      observed(await refreshProject(git, project))
      return
    }
    case 'inspect':
      return observed(await git.inspect(action.path))
    case 'dispatch':
      return dispatch(action.request)
    case 'probe':
      return adapter(action.memberId).probe?.() ?? '此成员不支持检测'
    case 'models':
      return adapter(action.memberId).models?.() ?? { models: [] }
    case 'answer':
      return runtime.permissions.answer(action.entryId, action.allow, action.requestId)
    case 'context':
      return previous.rooms.find((r) => r.id === action.roomId)?.project?.root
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
