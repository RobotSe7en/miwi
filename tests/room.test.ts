import { enqueueBatch, askUser } from '../src/core/orchestration.ts'
import { afterEach, test, expect, vi } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { RoomEngine } from '../src/app/engine.ts'
import type { Command, Entry } from '../src/app/public.ts'
import type { RunReport } from '../src/app/ports.ts'
import { apply } from '../src/app/commands.ts'
import { changes } from '../src/app/updates.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

const chat = {
  type: 'chat',
  memberId: 'planner',
  roomId: 'home',
  text: '请评估 @Codex 的建议',
} as const
const initial = apply(testRoom(), chat, 'original', 1)
const parent = { ...initial.entries[0]!, status: 'running' as const }
const ref = (e: Entry) => ({ roomId: e.roomId, entryId: e.id, version: e.version })
const stores: SQLiteStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function setup(project = false) {
  const db = new SQLiteStore(':memory:')
  stores.push(db)
  db.transact('init', () => {
    const state = testRoom()
    if (project)
      state.rooms[0]!.project = { root: '/repo', branch: 'main', dirty: false, head: 'old' }
    return { ...state, revision: 1 }
  })
  const pending = new Map<string, (value: RunReport) => void>()
  const run = vi.fn(
    (entry: Entry, _signal: AbortSignal) =>
      new Promise<RunReport>((resolve) => pending.set(entry.id, resolve)),
  )
  const engine = new RoomEngine(db, vi.fn(), { run })
  const send = (id: string, command: Command = chat) => engine.dispatch({ requestId: id, command })
  async function finish(id: string, result: RunReport = { result: 'OK' }) {
    pending.get(id)!(result)
    await Promise.resolve()
    return db.load().entries.find((e) => e.id === id)!
  }
  const entries = () => db.load().entries
  return { engine, db, run, send, finish, entries }
}

test('同一请求重放不重复发信，也不能更改收件人或正文', async () => {
  const { send, run, finish } = setup()
  send('one')
  send('one')
  expect(() => send('one', { ...chat, text: '改变内容' })).toThrow(/编号/)
  expect(() => send('one', { ...chat, memberId: 'coder' })).toThrow(/编号/)
  expect(run).toHaveBeenCalledOnce()
  await finish('one')
  send('one')
  expect(run).toHaveBeenCalledOnce()
})

test('忙时同一收件人顺序执行，独立成员并行，正文中的点名无派发权', async () => {
  const { send, run, finish } = setup()
  send('one')
  send('two')
  send('three', { ...chat, memberId: 'coder' })
  expect(run.mock.calls.map(([entry]) => [entry.id, entry.memberId])).toEqual([
    ['one', 'planner'],
    ['three', 'coder'],
  ])
  await finish('one')
  expect(run.mock.calls[2]![0].id).toBe('two')
  await finish('two')
  await finish('three')
})

test('排队时可撤回，停止后隔离迟到的结果，重新发送保留原目标与引用', async () => {
  const { send, run, finish, entries } = setup()
  send('source')
  const source = await finish('source')
  const first = send('one', {
    ...chat,
    quote: { entryId: source.id, version: source.version, part: 'result', text: 'OK' },
  }).entries[1]!
  const second = send('two').entries[2]!
  send('undo', { type: 'stop', ...ref(second) })
  send('cancel', { type: 'stop', ...ref(first) })
  expect(run.mock.calls[1]![1].aborted).toBe(true)
  expect(() => send('stale', { type: 'stop', ...ref(first) })).toThrow(/更新/)
  expect(entries()[1]?.status).toBe('stopping')
  expect(entries()[2]?.status).toBe('stopped')
  expect(entries()[2]?.startedAt).toBeUndefined()
  const stopped = await finish('one', { result: '迟到' })
  expect(stopped).toMatchObject({ status: 'stopped', result: '' })
  send('retry', { type: 'retry', ...ref(stopped) })
  expect(run.mock.calls[2]![0]).toMatchObject({
    id: 'retry',
    memberId: 'planner',
    quote: { entryId: 'source' },
  })
  await finish('retry')
})

test('程序重启后在途写入保持占用，不重放，核对前不放行下一条', async () => {
  const { db, send, entries } = setup(true)
  send('one')
  send('two', { ...chat, memberId: 'coder' })
  const run = vi.fn(async () => ({ result: 'OK' }))
  const restarted = new RoomEngine(db, vi.fn(), { run })
  restarted.start()
  expect(entries().map((e) => e.status)).toEqual(['unknown', 'queued'])
  expect(run).not.toHaveBeenCalled()
  const command = { type: 'resolve' as const, ...ref(entries()[0]!) }
  expect(() =>
    restarted.dispatch({ requestId: 'first', command, facts: { active: true } }),
  ).toThrow(/仍在运行/)
  restarted.dispatch({ requestId: 'resolve', command, facts: { active: false } })
  expect(run).toHaveBeenCalledOnce()
  await Promise.resolve()
  expect(entries().map((e) => e.status)).toEqual(['stopped', 'done'])
})

test('项目负责人变动不改旧消息，跨项目操作被拒绝，只发布增量', async () => {
  const { send, finish, db } = setup()
  const first = send('one')
  expect(() => send('busy', { type: 'setLead', roomId: 'home', memberId: 'coder' })).toThrow(
    /未完成/,
  )
  await finish('one')
  const before = db.load()
  const changed = send('lead', { type: 'setLead', roomId: 'home', memberId: 'coder' })
  expect(changes(before, changed).entries).toEqual([])
  expect(changed.entries[0]?.memberId).toBe('planner')
  send('other', { type: 'createRoom', name: '另一会话' })
  expect(() =>
    send('elsewhere', { type: 'stop', ...ref(first.entries[0]!), roomId: 'other' }),
  ).toThrow()
  await finish('one')
})

test('失败记录保留错误，不阻塞后续消息或触发复核', async () => {
  const { send, finish, entries } = setup()
  send('one', chat)
  send('two')
  expect(await finish('one', { result: '', error: '连接中断' })).toMatchObject({
    status: 'failed',
    error: '连接中断',
  })
  expect(entries().map((e) => e.status)).toEqual(['failed', 'running'])
  await finish('two')
})

test('换项目负责人仅送经确认的摘要，删除项目后回放快照和私有会话也清理', () => {
  const db = new SQLiteStore(':memory:')
  const room = apply(
    { ...initial, entries: [{ ...parent, status: 'done' }] },
    { type: 'createRoom', name: '保留' },
    'kept',
    2,
  )
  const changed = apply(
    room,
    { type: 'handover', memberId: 'coder', roomId: 'home', text: '允许分享' },
    'next',
    3,
  )
  expect(changed.rooms[0]?.leadId).toBe('coder')
  expect(changed.entries.at(-1)?.text).toBe('允许分享')
  expect(() => apply(changed, { type: 'deleteRoom', roomId: 'home' }, 'delete', 4)).toThrow()
  db.transact('seed', () => ({
    ...changed,
    revision: 1,
    entries: changed.entries.map((row) => ({ ...row, status: 'done' })),
  }))
  db.remember(parent.sessionKey, 'secret')
  db.transact('del', (state) => ({
    ...apply(state, { type: 'deleteRoom', roomId: 'home' }, 'delete', 4),
    revision: 2,
  }))
  expect(db.load().rooms).toHaveLength(1)
  expect(db.session(parent.sessionKey)).toBeUndefined()
  db.close()
})

test('同一程序的不同账号配置先后运行，独立程序成员仍能并行讨论', () => {
  const program = {
    name: 'home',
    description: '',
    driver: 'acp' as const,
    executable: '/tmp/cli',
    canWrite: false,
  }
  const members = [
    { ...program, id: 'planner', home: '/tmp/a' },
    { ...program, id: 'second', home: '/tmp/b' },
  ]
  const queued = { ...parent, id: 'queued', status: 'queued' as const, memberId: 'second' }
  expect(nextReady([parent, queued], members)).toBeUndefined()
  expect(
    nextReady([parent, queued], [members[0]!, { ...members[1]!, executable: '/tmp/other' }]),
  ).toBe(queued)
})

test.each(['失败', '手动停止', '结果未知', '无需等待'])(
  '父回合%s时只中止需要取消的子进程',
  async (mode) => {
    const { engine, run, send, finish, entries } = setup()
    send('one')
    engine.record((s) =>
      enqueueBatch(
        s,
        s.entries[0]!,
        s.rooms[0]!,
        { to: ['coder'], text: '检查', waitForReply: mode !== '无需等待' },
        2,
      ),
    )
    const [child, signal] = run.mock.calls[1]!
    expect(signal.aborted).toBe(false)
    if (mode === '手动停止') send('cancel', { type: 'stop', ...ref(entries()[0]!) })
    await finish('one', { result: '', error: '失败', uncertain: mode === '结果未知' })
    const stopped = mode === '失败' || mode === '手动停止'
    expect(signal.aborted).toBe(stopped)
    expect(entries()[1]!.status).toBe(stopped ? 'stopping' : 'running')
    expect((await finish(child.id)).status).toBe(stopped ? 'stopped' : 'done')
    expect(entries()).toHaveLength(2)
  },
)

test('等待用户答复可跨引擎重启，答复重放仅续接一次', async () => {
  const { engine, db, send, finish, entries } = setup()
  send('one')
  engine.record((s) => askUser(s, s.entries[0]!, '如何处理？', 2))
  await finish('one')
  const run = vi.fn(() => new Promise<RunReport>(() => {}))
  const restarted = new RoomEngine(db, vi.fn(), { run })
  restarted.start()
  expect(run).not.toHaveBeenCalled()
  const command: Command = { type: 'answerQuestion', ...ref(entries()[1]!), text: '继续' }
  restarted.dispatch({ requestId: 'answer', command })
  restarted.dispatch({ requestId: 'answer', command })
  expect(run).toHaveBeenCalledOnce()
  expect(entries()[2]).toMatchObject({
    resumesEntryId: 'one',
    sessionKey: entries()[0]!.sessionKey,
  })
  expect(() => restarted.dispatch({ requestId: 'again', command })).toThrow()
})

test.each([true, false])('恢复跳过中的 ACP 回合，原生只读保护 %s', (protectedRun) => {
  const { db, send, entries } = setup(true)
  send('one')
  db.transact('beforeCrash', (s) => ({
    ...s,
    revision: s.revision + 1,
    entries: [{ ...s.entries[0]!, readOnly: true, status: 'stopping', absent: 'skipped' }],
  }))
  new RoomEngine(db, vi.fn(), {
    run: vi.fn(),
    readOnlyDrivers: protectedRun ? ['acp'] : [],
  }).start()
  expect(entries()[0]!.status).toBe(protectedRun ? 'stopped' : 'unknown')
  expect(entries()[0]!.absent).toBe(protectedRun ? 'skipped' : undefined)
})

test('执行器启动时同步上报进度，其他待执行记录只运行一次', () => {
  const { db } = setup()
  const calls: string[] = []
  const engine = new RoomEngine(db, vi.fn(), {
    run(entry) {
      calls.push(entry.id)
      if (entry.id === 'one')
        engine.record((s) => ({
          ...s,
          entries: s.entries.map((e) => (e.id === entry.id ? { ...e, firstTextAt: 3 } : e)),
        }))
      return new Promise<RunReport>(() => {})
    },
  })
  db.transact('queued', (s) => ({
    ...apply(apply(s, chat, 'one', 1), { ...chat, memberId: 'coder' }, 'two', 2),
    revision: s.revision + 1,
  }))
  const after = engine.start()
  expect(calls).toEqual(['one', 'two'])
  expect(after.revision).toBe(db.load().revision)
  expect(after.entries[0]?.firstTextAt).toBe(3)
})

test('四个并发位置占满后环形派发，各回合能交出执行位置并且只续接一次', async () => {
  const { db, send, engine, finish, entries, run } = setup()
  const ids = ['a', 'b', 'c', 'd']
  db.transact('group', (s) => ({
    ...s,
    revision: s.revision + 1,
    members: ids.map((id) => ({ ...s.members[0]!, id, name: id })),
    rooms: [{ ...s.rooms[0]!, kind: 'group', leadId: 'a', participants: ids }],
  }))
  for (const memberId of ids)
    send(memberId, { ...chat, memberId: 'a', mentions: [{ memberId, version: 0 }] })
  for (const [index, id] of ids.entries())
    engine.record((s) =>
      enqueueBatch(
        s,
        s.entries.find((e) => e.id === id)!,
        s.rooms[0]!,
        { text: '核对', to: [ids[(index + 1) % ids.length]!], waitForReply: true },
        3,
      ),
    )
  expect(run).toHaveBeenCalledTimes(4)
  for (const id of ids) await finish(id)
  for (const child of entries().filter((e) => e.batchId)) await finish(child.id)
  const resumed = entries().filter((e) => e.resumesEntryId)
  expect(resumed.map((e) => e.resumesEntryId).sort()).toEqual(ids)
  for (const row of resumed) await finish(row.id)
  expect(run).toHaveBeenCalledTimes(12)
  expect(entries().every((e) => e.status === 'done')).toBe(true)
})
