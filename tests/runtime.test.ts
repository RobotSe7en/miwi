import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { RoomEngine } from '../src/app/engine.ts'
import type { Harness } from '../src/app/ports.ts'
import type { Command } from '../src/app/public.ts'
import { GitWorkspaces } from '../src/git/workspaces.ts'
import { Runtime } from '../src/host/coordination.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

test.each(['ACP', '停止 Codex'])('%s 缺少外部终态时保持待核对', async (mode) => {
  const stopping = mode === '停止 Codex'
  const root = mkdtempSync(join(tmpdir(), 'wim-runtime-'))
  const filename = join(root, 'test.db')
  const project = { root, head: 'base', branch: 'main', dirty: false }
  const store = new SQLiteStore(filename)
  try {
    const git = new GitWorkspaces()
    vi.spyOn(git, 'inspect').mockResolvedValue(project)
    const run = vi.fn<Harness['run']>(async (job, signal) => {
      job.onStep?.({ id: 'c', state: 'running', kind: 'command', command: 'rg abc' })
      job.onStep?.({ id: 'c', state: 'running', outputDelta: 'interrupted' })
      job.onNative?.({ state: stopping ? 'inProgress' : 'unconfirmed' })
      if (stopping)
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      throw Error('未收到确认')
    })
    const adapter = () => ({ run })
    const runtime = new Runtime(root, store, git, adapter, vi.fn(), vi.fn())
    const engine = new RoomEngine(store, vi.fn(), runtime)
    engine.start()
    const roomId = 'repo'
    const send = (requestId: string, command: Command) =>
      engine.dispatch({ requestId, command, project })
    const message = (id: string, memberId: string) =>
      send(id, { type: 'chat', memberId, roomId, text: '执行' })
    for (const name of ['first', 'other'])
      send(name, {
        type: 'addMember',
        name,
        canWrite: true,
        driver: stopping ? 'codex' : 'acp',
        executable: process.execPath,
      })
    send(roomId, { type: 'createRoom', name: '项目', leadId: 'first' })
    const row = () => store.load().entries[0]!
    message('one', 'first')
    if (stopping) {
      await vi.waitFor(() => expect(store.fact('one').state).toBe('inProgress'))
      message('two', 'other')
      send('cancel', { type: 'stop', roomId, entryId: 'one', version: row().version })
      expect(row().status).toBe('stopping')
    }
    await vi.waitFor(() => expect(row().status).toBe('unknown'))
    expect(row().recovery).toContain('核对')
    expect(row().project).toEqual(project)
    expect(run).toHaveBeenCalledTimes(1)
    store.close()
    const persisted = new SQLiteStore(filename)
    try {
      expect(persisted.steps('one')[0]).toMatchObject({ command: 'rg abc', output: 'interrupted' })
      const statuses = persisted.load().entries.map((entry) => entry.status)
      expect(statuses).toEqual(stopping ? ['unknown', 'queued'] : ['unknown'])
    } finally {
      persisted.close()
    }
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('窗口重载恢复正在执行的步骤和输出，结束后只按需读取本轮明细，下一轮不继承', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wim-progress-'))
  const store = new SQLiteStore(join(root, 'db'))
  const saves = vi.spyOn(store, 'saveStep')
  const live = vi.fn()
  let finish!: (s: string) => void
  const done = new Promise<string>((resolve) => {
    finish = resolve
  })
  const run = vi.fn<Harness['run']>(async (job) => {
    job.onModel?.('current-model')
    job.onStep?.({ id: 'tool-id', kind: 'command', state: 'running', detail: 'node --test' })
    for (let i = 0; i < 40; i++) job.onStep?.({ id: 'tool-id', state: 'running', outputDelta: 'x' })
    job.onActivity?.('正在运行命令')
    job.onText?.('正在检查')
    const result = await done
    job.onStep?.({ id: 'tool-id', state: 'done', exitCode: 0 })
    return result
  })
  try {
    const adapter = () => ({ run })
    const runtime = new Runtime(root, store, new GitWorkspaces(), adapter, live, vi.fn())
    const engine = new RoomEngine(store, vi.fn(), runtime)
    engine.start()
    const send = (requestId: string, command: Command) => engine.dispatch({ requestId, command })
    send('member', {
      type: 'addMember',
      driver: 'codex',
      name: 'test',
      canWrite: true,
      executable: process.execPath,
    })
    send('lead', { type: 'setLead', roomId: 'coordinator', memberId: 'member' })
    const chat = {
      type: 'chat',
      roomId: 'coordinator',
      memberId: 'member',
      text: '运行测试',
    } as const
    send('one', chat)
    await vi.waitFor(() => expect(live).toHaveBeenCalled())
    expect(live).toHaveBeenCalledWith({ type: 'model', entryId: 'one', model: 'current-model' })
    expect(saves.mock.calls.length).toBeLessThan(4)
    expect(live).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'stepOutput', offset: 39, delta: 'x' }),
    )
    live.mockClear()
    runtime.replay()
    expect(live).toHaveBeenCalledWith(
      expect.objectContaining({
        entryId: 'one',
        type: 'resume',
        model: 'current-model',
        text: '正在检查',
        activity: '正在运行命令',
        steps: [expect.objectContaining({ index: 0, state: 'running', output: 'x'.repeat(40) })],
      }),
    )
    await vi.waitFor(() => expect(store.steps('one')[0]?.output).toBe('x'.repeat(40)))
    expect(saves).toHaveBeenCalledTimes(2)
    finish('ok')
    await vi.waitFor(() => expect(store.load().entries[0]?.status).toBe('done'))
    expect(store.load().entries[0]?.stepCount).toBe(1)
    expect(store.steps('one')[0]).toMatchObject({
      state: 'done',
      exitCode: 0,
      output: 'x'.repeat(40),
    })
    live.mockClear()
    runtime.replay()
    expect(live).not.toHaveBeenCalled()
    const previous = run.mock.calls[0]![0]
    previous.onText?.('迟到的输出')
    previous.onModel?.('previous-model')
    previous.onStep?.({ id: 'late', kind: 'tool', state: 'running' })
    previous.onActivity?.('迟到的事件')
    expect(live).not.toHaveBeenCalled()
    expect(store.steps('one')).toHaveLength(1)
    expect(await previous.onPermission?.('迟到的请求')).toBe(false)
    send('two', chat)
    await vi.waitFor(() => expect(store.load().entries[1]?.status).toBe('done'))
    expect(run.mock.calls[1]![0].text).toContain('运行测试')
    expect(run.mock.calls[1]![0].text).not.toContain('x'.repeat(40))
    expect(store.steps('two')).toHaveLength(1)
  } finally {
    finish('ok')
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('在用户思考期间不替程序做审批决定，保留用户的明确拒绝，旧答复不能放行后续请求', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wim-wait-user-'))
  const store = new SQLiteStore(join(root, 'room.db'))
  const live = vi.fn()
  const run = vi.fn<Harness['run']>(async (job) => {
    if (job.id === 'next' || (await job.onPermission?.('node --test'))) return '已完成'
    throw Error('没有收到可显示的回复')
  })
  try {
    const runtime = new Runtime(root, store, new GitWorkspaces(), () => ({ run }), live, vi.fn())
    const engine = new RoomEngine(store, vi.fn(), runtime)
    engine.start()
    const send = (requestId: string, command: Command) => engine.dispatch({ requestId, command })
    send('agent', {
      type: 'addMember',
      driver: 'acp',
      name: '产品',
      canWrite: true,
      executable: process.execPath,
    })
    send('lead', { type: 'setLead', roomId: 'coordinator', memberId: 'agent' })
    const command = {
      type: 'chat',
      roomId: 'coordinator',
      memberId: 'agent',
      text: '检查',
    } as const
    vi.useFakeTimers()
    send('first', command)
    await vi.waitFor(() =>
      expect(live).toHaveBeenCalledWith(expect.objectContaining({ type: 'permission' })),
    )
    const { requestId } = live.mock.calls.find(([e]) => e.type === 'permission')![0]
    await vi.advanceTimersByTimeAsync(600_000)
    expect(store.load().entries[0]?.status).toBe('running')
    runtime.interactions.replay()
    expect(live).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'permission', requestId }),
    )
    runtime.interactions.answer('first', true, requestId)
    await vi.waitFor(() => expect(store.load().entries[0]?.status).toBe('done'))
    expect(() => runtime.interactions.answer('first', true, requestId)).toThrow('已结束')
    send('decline', command)
    await vi.waitFor(() =>
      expect(live).toHaveBeenCalledWith(
        expect.objectContaining({ entryId: 'decline', type: 'permission' }),
      ),
    )
    const decline = live.mock.calls.find(
      ([e]) => e.type === 'permission' && e.entryId === 'decline',
    )![0]
    runtime.interactions.answer('decline', false, decline.requestId)
    await vi.waitFor(() => expect(store.load().entries[1]?.status).toBe('failed'))
    expect(store.load().entries[1]?.error).toContain('已拒绝本次授权')
    send('next', command)
    await vi.waitFor(() => expect(store.load().entries[2]?.status).toBe('done'))
  } finally {
    vi.useRealTimers()
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('只读 ACP 缺少沙箱时保留只读提醒，异步启动期间的笔记编辑留给下一轮', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wim-note-'))
  const store = new SQLiteStore(':memory:')
  const git = new GitWorkspaces()
  const project = { root, kind: 'folder' as const }
  vi.spyOn(git, 'inspect').mockResolvedValue(project)
  const run = vi.fn<Harness['run']>(async () => 'ok')
  const runtime = new Runtime(
    root,
    store,
    git,
    () => ({ run }),
    vi.fn(),
    (change) => engine.record(change),
  )
  runtime.readOnlyDrivers.splice(0)
  const engine = new RoomEngine(store, vi.fn(), runtime)
  const send = (requestId: string, command: Command) =>
    engine.dispatch({ requestId, command, project })
  const roomId = 'room'
  try {
    for (const id of ['one', 'two'])
      send(id, {
        type: 'addMember',
        name: id,
        driver: 'acp',
        executable: process.execPath,
        canWrite: true,
      })
    send(roomId, { type: 'createRoom', leadId: 'one', name: '项目' })
    send('note1', { type: 'updateNote', roomId, baseVersion: 0, body: '启动版本' })
    send('review', {
      type: 'chat',
      roomId,
      memberId: 'one',
      text: '并行检查',
      mentions: [
        { memberId: 'one', version: 0 },
        { memberId: 'two', version: 0 },
      ],
    })
    expect(store.load().entries.map((e) => e.status)).toEqual(['running', 'queued'])
    send('note2', { type: 'updateNote', roomId, baseVersion: 1, body: '刚编辑的新版本' })
    await vi.waitFor(() =>
      expect(store.load().entries.every((e) => e.status === 'done')).toBe(true),
    )
    expect(store.load().entries.map((e) => e.noteSeenVersion)).toEqual([1, 2])
    expect(run.mock.calls[0]![0]).toMatchObject({
      readOnly: false,
      text: expect.stringContaining('本轮只读'),
    })
    expect(run.mock.calls[0]![0].onUserInput).toBeUndefined()
    expect(run.mock.calls[0]![0].text).toContain('启动版本')
    expect(run.mock.calls[1]![0].text).toContain('刚编辑的新版本')
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('助理停止后重试、重试失败后追问，都把同一个原生会话交给供应商', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wim-assistant-session-'))
  const store = new SQLiteStore(join(root, 'test.db'))
  const run = vi.fn<Harness['run']>(async (job, signal) => {
    if (job.id === 'retry') throw Error('网络中断')
    job.onSession?.(job.sessionId ?? 'session-' + job.id)
    if (job.id === 'first')
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    return '收到'
  })
  try {
    const runtime = new Runtime(root, store, new GitWorkspaces(), () => ({ run }), vi.fn(), vi.fn())
    const engine = new RoomEngine(store, vi.fn(), runtime)
    engine.start()
    const send = (requestId: string, command: Command) => engine.dispatch({ requestId, command })
    const roomId = 'coordinator'
    const chat = { type: 'chat', memberId: 'agent', roomId, text: '设计方案' } as const
    send('agent', {
      type: 'addMember',
      driver: 'codex',
      name: 'Codex',
      executable: process.execPath,
      canWrite: true,
    })
    send('lead', { type: 'setLead', roomId, memberId: 'agent' })
    const last = () => store.load().entries.at(-1)!
    send('first', chat)
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    send('stop', { type: 'stop', roomId, entryId: 'first', version: last().version })
    await vi.waitFor(() => expect(last().status).toBe('stopped'))
    send('retry', { type: 'retry', roomId, entryId: 'first', version: last().version })
    await vi.waitFor(() => expect(last().status).toBe('failed'))
    send('next', { ...chat, text: '继续' })
    await vi.waitFor(() => expect(last().status).toBe('done'))
    const sessions = run.mock.calls.map(([job]) => job.sessionId)
    expect(sessions).toEqual([undefined, 'session-first', 'session-first'])
    expect(last().continuation).toBe('restored')
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('原生答复留在同一轮，输入框补充走原会话，继续聊天沿用该句柄', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wim-input-'))
  const path = join(root, 'room.db')
  const store = new SQLiteStore(path)
  const live = vi.fn()
  const prompt = { questions: [{ id: 'day', question: '哪天发版？', allowText: true }] }
  const replies: unknown[] = []
  const run = vi.fn<Harness['run']>(async (job) => {
    job.onSession?.('native')
    if (job.id === 'next') return '沿用'
    replies.push(await job.onUserInput!(prompt))
    replies.push(await job.onUserInput!({ ...prompt, canSteer: true }))
    return '已确认'
  })
  const runtime = new Runtime(root, store, new GitWorkspaces(), () => ({ run }), live, change => engine.record(change))
  const engine = new RoomEngine(store, vi.fn(), runtime)
  const roomId = 'coordinator'
  const send = (requestId: string, command: Command) => engine.dispatch({ requestId, command })
  const chat = { type: 'chat', roomId, memberId: 'agent', text: '安排发版' } as const
  try {
    engine.start()
    send('agent', { type: 'addMember', driver: 'claude', name: '产品', canWrite: true, executable: process.execPath })
    send('lead', { type: 'setLead', roomId, memberId: 'agent' })
    send('one', chat)
    for (const text of ['周五', '改成周一']) {
      await vi.waitFor(() => expect(live).toHaveBeenCalledWith(expect.objectContaining({ type: 'userInput' })))
      const { requestId } = live.mock.calls.find(([e]) => e.type === 'userInput')![0]
      expect(store.load().entries).toMatchObject([{ id: 'one', status: 'running' }])
      runtime.interactions.respond('one', { kind: 'text', text }, requestId)
      live.mockClear()
    }
    await vi.waitFor(() => expect(store.load().entries[0]?.status).toBe('done'))
    expect(replies).toEqual([{ kind: 'answers', answers: { day: ['周五'] } }, { kind: 'text', text: '改成周一' }])
    expect(run).toHaveBeenCalledTimes(1)
    expect(await run.mock.calls[0]![0].onUserInput!(prompt)).toEqual({ kind: 'cancel' })
    send('next', chat)
    await vi.waitFor(() => expect(store.load().entries[1]?.status).toBe('done'))
    expect(run.mock.calls[1]![0].sessionId).toBe('native')
    const persisted = new SQLiteStore(path)
    try {
      expect(persisted.load().entries[0]?.inputs).toEqual([
        { question: '哪天发版？', answer: '周五' }, { question: '哪天发版？', answer: '改成周一' },
      ])
    } finally {
      persisted.close()
    }
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test.each(['答复', '停止'])('受托成员等用户%s期间保留上游等待，超时不跳过，收尾只执行一次', async action => {
  const root = mkdtempSync(join(tmpdir(), 'wim-delegate-'))
  const store = new SQLiteStore(':memory:')
  const setup = testRoom()
  setup.rooms[0]!.team = setup.members.map(({ id }) => ({ memberId: id }))
  setup.members.forEach(m => { m.driver = 'claude' })
  store.transact('setup', () => ({ ...setup, revision: 1 }))
  const live = vi.fn()
  const run = vi.fn<Harness['run']>(async (job) => {
    if (job.id === 'root') {
      job.onSession!('parent')
      await job.tools!.call('send_message', { to: ['coder'], text: '确认范围', waitForReply: true })
      return '等待成员'
    }
    if (job.memberId === 'coder') {
      const reply = await job.onUserInput!({ questions: [{ id: 'scope', question: '涉及哪些文件？' }] })
      return reply.kind === 'answers' ? '检查' + reply.answers.scope![0] : ''
    }
    return '已汇总'
  })
  const runtime = new Runtime(root, store, new GitWorkspaces(), () => ({ run }), live, change => engine.record(change))
  const engine = new RoomEngine(store, vi.fn(), runtime)
  const entries = () => store.load().entries
  vi.useFakeTimers()
  try {
    engine.start()
    engine.dispatch({
      requestId: 'root',
      command: { type: 'chat', roomId: 'home', memberId: 'planner', text: '组织检查' },
    })
    await vi.waitFor(() => expect(live).toHaveBeenCalledWith(expect.objectContaining({ type: 'userInput' })))
    const { entryId, requestId } = live.mock.calls.find(([e]) => e.type === 'userInput')![0]
    await vi.advanceTimersByTimeAsync(660_000)
    expect(entries()).toMatchObject([
      { id: 'root', status: 'done', waitingBatchId: 'root' },
      { id: entryId, status: 'running', parentId: 'root' },
    ])
    const reply = () => runtime.interactions.respond(entryId, { kind: 'answers', answers: { scope: ['全部'] } }, requestId)
    if (action === '停止') {
      engine.dispatch({ requestId: 'stop', command: {
        type: 'stop', roomId: 'home', entryId: 'root', version: entries()[0]!.version,
      } })
      await vi.waitFor(() => expect(entries().map(e => e.status)).toEqual(['stopped', 'stopped']))
      expect(entries()[1]?.inputs).toBeUndefined()
    } else {
      reply()
      await vi.waitFor(() => expect(entries()[2]?.status).toBe('done'))
      expect(entries()).toHaveLength(3)
      expect(entries()[2]?.resumesEntryId).toBe('root')
      expect(run.mock.calls[2]![0]).toMatchObject({ sessionId: 'parent', text: expect.stringContaining('检查全部') })
    }
    expect(reply).toThrow('已结束')
    expect(live.mock.calls.filter(([e]) => e.type === 'inputClosed')).toHaveLength(1)
  } finally {
    vi.useRealTimers()
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
