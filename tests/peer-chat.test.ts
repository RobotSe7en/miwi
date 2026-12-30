import { expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { testRoom } from '../fixtures/agents.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { apply } from '../src/app/commands.ts'
import { groupResources } from '../src/app/group-resources.ts'
import { taskPrompt } from '../src/app/task-tools.ts'
import { RoomEngine } from '../src/app/engine.ts'
import { Runtime } from '../src/host/coordination.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'
import { advanceTask, dispatchTasks } from '../src/core/group-tasks.ts'
import { latestTasks, taskStatus, missingReport } from '../src/core/task-state.ts'
import { nativeReadOnly, nextReady } from '../src/core/scheduling.ts'
import { chatRemoval } from '../src/core/chat-removal.ts'
import { actorSession } from '../src/core/group-memory.ts'
import { awaitingReply } from '../src/app/coordination.ts'
import type { Entry, Snapshot } from '../src/app/public.ts'

const input = { type: 'chat', roomId: 'home', memberId: 'planner', text: '开始实施' } as const
const spec = (key: string, memberId: string, dependsOn?: string[]) => ({
  key,
  memberId,
  dependsOn,
  title: '任务' + key,
  instruction: '执行' + key,
})
const a = spec('a', 'planner'),
  b = spec('b', 'coder'),
  c = spec('c', 'third')
const ask = {
  toTaskKey: 'b',
  title: '接口',
  body: '完整提问',
  artifacts: { branch: 'dev', files: ['src/a.ts:5'] },
}
const notice = { kind: 'contract', title: '约定', body: '使用 v2' }
const reply = { inReplyTo: 'P1', body: '完整答复', artifacts: { commit: 'abc' } }
const delivery = { commit: 'b1', cleanup: 'pending' as const, summary: '已实现' }

function seed() {
  const s = testRoom()
  s.members.push({ ...s.members[1]!, id: 'third' })
  const room = s.rooms[0]!
  room.chat = { version: 1, memberId: 'planner', participants: ['planner', 'coder', 'third'] }
  room.project = { root: '/test', branch: 'dev', head: '1234', dirty: false }
  return apply(
    s,
    {
      type: 'editBoard',
      roomId: 'home',
      baseVersion: 0,
      goal: '固定目标',
      items: [
        { section: 'decision', text: '固定决定', confirmed: true },
        { section: 'requirement', text: '固定要求', confirmed: true },
        { section: 'proposal', text: '未确认建议' },
      ],
    },
    'board',
    1,
  )
}

function batch(tasks = [a, b, c]) {
  const dir = mkdtempSync(join(tmpdir(), 'wim-peer-')),
    file = join(dir, 'db')
  let db = new SQLiteStore(file)
  const s = apply(seed(), input, 'batch', 2)
  const root = s.entries[0]!
  root.status = 'running'
  const dispatched = dispatchTasks(s, root, tasks, 3)
  root.status = 'done'
  for (const row of dispatched.entries.slice(1))
    if (!row.task!.dependsOn?.length) row.status = 'running'
  db.transact('seed', (init) => ({
    ...dispatched,
    rooms: [...dispatched.rooms, ...init.rooms],
    revision: 1,
  }))
  const load = () => db.load()
  const change = (fn: (s: Snapshot) => Snapshot) =>
    db.transact(crypto.randomUUID(), (s) => ({ ...fn(s), revision: s.revision + 1 }))
  const row = (key: string) =>
    latestTasks(load().entries, 'batch').find((e) => e.task!.key === key)!
  const tools = (key: string, entry = row(key)) => groupResources(entry, load, change, db)!.handlers
  const run = (key: string, name: string, args: unknown) =>
    leadActions(undefined, undefined, { scope: 'test', handlers: tools(key) })
      .find((t) => t.name === name)!
      .run(args)
  const finish = (key: string, status: Entry['status'] = 'done', entry = row(key)) =>
    change((s) => {
      const next = { ...entry, status, updatedAt: 10 }
      return advanceTask(
        { ...s, entries: s.entries.map((e) => (e.id === entry.id ? next : e)) },
        next,
        10,
      )
    })
  const start = (entry: Entry) =>
    change((s) => ({
      ...s,
      entries: s.entries.map((e) => (e.id === entry.id ? { ...e, status: 'running' } : e)),
    }))
  const answer = () => {
    const source = row('a')
    return change((s) =>
      apply(
        s,
        {
          type: 'answerTask',
          roomId: 'home',
          entryId: source.id,
          version: source.version,
          text: '人工决定',
        },
        'manual',
        13,
      ),
    )
  }
  return {
    load,
    change,
    row,
    tools,
    run,
    start,
    finish,
    answer,
    dir,
    get db() {
      return db
    },
    reopen() {
      db.close()
      db = new SQLiteStore(file)
    },
    close() {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('抢答时仅登记回复，提问方退出后只续接一次，清零实测并附带目标、决定和增量', () => {
  const f = batch()
  try {
    const first = f.row('a')
    const sender = f.tools('a'),
      receiver = f.tools('b')
    expect(sender.ask_peer!(ask)).toContain('P1')
    expect(() => sender.report_delivery!(delivery)).toThrow()
    expect(missingReport(f.row('a'), f.load().entries)).toBeUndefined()
    expect(receiver.read_task!({})).toMatch(/P1.*接口/)
    expect(receiver.read_task!({})).not.toContain('新消息')
    receiver.reply_peer_message!(reply)
    expect(() => receiver.reply_peer_message!(reply)).toThrow()
    expect(f.row('a').id).toBe(first.id)
    expect(f.row('a').task?.waitingPeer?.replyId).toBe('P2')
    f.change((s) =>
      apply(
        s,
        {
          type: 'editBoard',
          roomId: 'home',
          baseVersion: 1,
          items: [{ section: 'question', text: '新增问题' }],
        },
        'edit',
        8,
      ),
    )
    f.finish('a')
    const next = f.row('a')
    expect(next.status).toBe('queued')
    expect(next.task?.waitingPeer).toBeUndefined()
    expect(next.task?.peerAnswer).toEqual({ messageId: 'P1', replyId: 'P2', fromTaskKey: 'b' })
    expect(next.task?.boardVersion).toBe(2)
    const prompt = taskPrompt(next, f.load(), first, f.db)
    for (const text of ['固定目标', '固定决定', '固定要求', '新增问题', '完整答复', 'abc'])
      expect(prompt).toContain(text)
    expect(prompt).not.toContain('未确认建议')
    expect(f.load().entries.filter((e) => e.task?.key === 'a')).toHaveLength(2)
    expect(f.db.peerMessage('home', 'P1')?.status).toBe('answered')
  } finally {
    f.close()
  }
})

test('阻塞提问与依赖合并判环；热回合读板收到一次提醒并立即唤醒已等待方', () => {
  const f = batch([a, b, c, spec('d', 'third', ['a'])])
  try {
    const worker = f.tools('b')
    expect(() => f.tools('a').ask_peer!({ ...ask, toTaskKey: 'd' })).toThrow(/request_help/)
    f.tools('a').ask_peer!(ask)
    f.finish('a')
    expect(taskStatus(f.row('a'), f.load().entries)).toBe('waiting_peer')
    expect(() => worker.ask_peer!({ ...ask, toTaskKey: 'a' })).toThrow(/request_help/)
    expect(() => f.answer()).toThrow()
    expect(worker.read_board!({})).toContain('P1 a 接口')
    expect(worker.read_board!({})).not.toContain('新消息')
    expect(() => f.tools('c').reply_peer_message!(reply)).toThrow()
    worker.reply_peer_message!(reply)
    expect(f.row('a').status).toBe('queued')
    expect(f.row('a').task!.peerAnswer?.replyId).toBe('P2')
    expect(f.load().entries.some((e) => e.task?.phase === 'peer_reply')).toBe(false)
  } finally {
    f.close()
  }
})

test('成员、同人多任务、跨批和跨群校验，旧回合不能再调用工具，失败事务不留孤儿消息', async () => {
  const f = batch([a, b, c, spec('same', 'planner')])
  try {
    const owner = f.tools('a')
    for (const key of ['a', 'same', 'absent']) {
      expect(() => owner.ask_peer!({ ...ask, toTaskKey: key })).toThrow()
      expect(() => owner.notify_peer!({ ...notice, kind: 'finding', toTaskKeys: [key] })).toThrow()
    }
    const row = f.row('a')
    for (const patch of [
      { roomId: 'other' },
      { memberId: 'third' },
      { task: { ...row.task!, batchId: 'other' } },
    ])
      expect(() => f.tools('a', { ...row, ...patch }).ask_peer!(ask)).toThrow()
    await expect(f.run('a', 'ask_peer', { ...ask, body: 'x'.repeat(64001) })).rejects.toThrow()
    await expect(f.run('a', 'notify_peer', { ...notice, title: 'x'.repeat(121) })).rejects.toThrow()
    const message = {
      ...notice,
      kind: 'finding' as const,
      roomId: 'home',
      batchId: 'batch',
      fromTaskKey: 'a',
      fromMemberId: 'planner',
      status: 'open' as const,
      createdAt: 2,
    }
    expect(() => f.db.savePeerMessage(message)).toThrow()
    expect(() =>
      f.change(() => {
        f.db.savePeerMessage(message)
        throw Error('回滚')
      }),
    ).toThrow('回滚')
    expect(f.db.peerMessages('home', 'batch')).toHaveLength(0)
    f.finish('a', 'failed')
    expect(() => owner.ask_peer!(ask)).toThrow()
    expect(() => f.tools('b').ask_peer!({ ...ask, toTaskKey: 'a' })).toThrow(/request_help/)
  } finally {
    f.close()
  }
})

test('每个 workId 三次提问，通知二十次，跨续接不重置', () => {
  const f = batch()
  try {
    for (let i = 0; i < 3; i++) {
      f.tools('a').ask_peer!(ask)
      f.finish('a')
      f.tools('b').reply_peer_message!({ ...reply, inReplyTo: 'P' + (2 * i + 1) })
      f.start(f.row('a'))
    }
    expect(() => f.tools('a').ask_peer!(ask)).toThrow(/request_help/)
    for (let i = 0; i < 20; i++) f.tools('a').notify_peer!({ ...notice, kind: 'finding' })
    expect(() => f.tools('a').notify_peer!({ ...notice, kind: 'finding' })).toThrow()
  } finally {
    f.close()
  }
})

test.each(['deleteRoom', 'deleteChat'] as const)(
  '六万字完整落盘、索引不带正文、按权限分页、替代旧版和 %s 清理',
  async (type) => {
    const f = batch()
    try {
      const body = '字'.repeat(7999) + '😀' + 'z'.repeat(52000)
      const worker = f.tools('b')
      await f.run('a', 'notify_peer', { ...notice, body, toTaskKeys: ['b'] })
      expect(worker.publish_progress!({ summary: '进度' })).toContain('P1')
      expect(worker.publish_progress!({ summary: '进度' })).not.toContain('P1')
      expect(f.tools('c').read_peer_messages!({ includeAll: true })).not.toContain('P1')
      expect(() => f.tools('c').read_peer_messages!({ id: 'P1' })).toThrow()
      expect(() =>
        f.tools('b').notify_peer!({ ...notice, kind: 'finding', supersedes: 'P1' }),
      ).toThrow()
      expect(JSON.stringify(f.load())).not.toContain('zzzz')
      expect(taskPrompt(f.row('b'), f.load(), undefined, f.db)).toContain('P1')
      expect(taskPrompt(f.row('b'), f.load(), undefined, f.db)).not.toContain('zzzz')
      f.reopen()
      const read = f.tools('b').read_peer_messages!
      let text = '',
        offset = 0
      do {
        const page = JSON.parse(read({ id: 'P1', offset }))
        text += page.text
        offset = page.nextOffset
      } while (offset)
      expect(text).toBe(body)
      await f.run('a', 'notify_peer', { ...notice, supersedes: 'P1', title: '新约定' })
      expect(JSON.parse(read({})).messages.map((m: { id: string }) => m.id)).toEqual(['P2'])
      expect(read({ includeAll: true })).toContain('superseded')
      expect(read({ includeAll: true })).not.toContain('zzzz')
      expect(() =>
        f.tools('a').notify_peer!({ ...notice, kind: 'finding', supersedes: 'P1' }),
      ).toThrow()
      f.change((s) => ({ ...s, entries: s.entries.map((e) => ({ ...e, status: 'stopped' })) }))
      const cmd =
        type === 'deleteRoom'
          ? { type, roomId: 'home' }
          : chatRemoval(
              f.load().rooms.find((r) => r.id === 'home')!,
              f.load().entries,
            )
      f.db.transact(
        'remove',
        (s) => ({ ...apply(s, cmd, 'remove', 20), revision: s.revision + 1 }),
        cmd,
      )
      expect(f.db.peerMessages('home', 'batch')).toHaveLength(0)
    } finally {
      f.close()
    }
  },
)

test.each(['failed', 'stopped'] as const)(
  '目标 %s 可人工答复，重开后状态与回复编号一致',
  (status) => {
    const f = batch()
    try {
      f.tools('a').ask_peer!(ask)
      f.finish('a')
      f.finish('b', status)
      f.answer()
      f.reopen()
      expect(f.row('a').task?.peerAnswer).toEqual({
        messageId: 'P1',
        replyId: 'P2',
        text: '人工决定',
        fromTaskKey: 'user',
      })
      expect(f.db.peerMessage('home', 'P1')?.status).toBe('answered')
      expect(f.db.peerMessage('home', 'P2')?.body).toBe('人工决定')
      expect(f.load().entries.find((e) => e.task?.waitingPeer)?.task?.waitingPeer).toMatchObject({
        replyId: 'P2',
        answeredBy: 'user',
      })
      expect(() => f.answer()).toThrow()
    } finally {
      f.close()
    }
  },
)

test('目标失败后重试，交付后补派只读答复，保留目录与交付，不占会话，禁止常规实施工具', () => {
  const f = batch([a, b])
  try {
    f.tools('a').ask_peer!(ask)
    f.finish('a')
    f.finish('b', 'failed')
    const bad = f.row('b')
    f.change((s) =>
      apply(
        s,
        { type: 'retry', roomId: 'home', entryId: bad.id, version: bad.version },
        'retry',
        11,
      ),
    )
    f.start(f.row('b'))
    f.tools('b').report_delivery!(delivery)
    f.finish('b')
    const answer = f.load().entries.at(-1)!
    expect(answer.task?.phase).toBe('peer_reply')
    expect(answer.project?.root).toBe('/test')
    expect(nextReady(f.load().entries, f.load().members)).toBe(answer)
    expect(f.row('b').task?.delivery).toEqual(delivery)
    expect(awaitingReply(f.row('b').id, f.load())).toBe(false)
    const coder = f.load().members[1]!
    expect(nativeReadOnly(answer, coder, ['codex'])).toBe(true)
    expect(actorSession(answer, f.load().rooms[0]!, coder, f.load().entries)).toBeUndefined()
    f.start(answer)
    const tools = f.tools('b', answer)
    expect(Object.keys(tools).sort()).toEqual([
      'read_delivery',
      'read_peer_messages',
      'read_task',
      'reply_peer_message',
    ])
    expect(() => f.answer()).toThrow()
    tools.reply_peer_message!(reply)
    expect(f.row('a').task?.peerAnswer?.replyId).toBe('P2')
    expect(
      missingReport(
        f.load().entries.find((e) => e.id === answer.id)!,
        f.load().entries,
      ),
    ).toBeUndefined()
    expect(f.load().entries.some((e) => e.task?.phase === 'integrate')).toBe(false)
  } finally {
    f.close()
  }
})

test('自然语言兜底走同一事务，已交付成员只读回合自动唤醒原任务并恰好集成一次', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wim-peer-'))
  const db = new SQLiteStore(join(dir, 'db'))
  const s = seed()
  db.transact('init', () => ({ ...s, revision: 1 }))
  const calls: string[] = [],
    prompts: string[] = []
  const live = vi.fn()
  const runtime = new Runtime(
    dir,
    db,
    { inspect: async () => s.rooms[0]!.project!, diffSnapshot: vi.fn() },
    () => ({
      async run(job) {
        const row = db.load().entries.find((e) => e.id === job.id)!
        const tools = job.resources!.handlers,
          task = row.task
        if (!task) {
          tools.dispatch_tasks!({ tasks: [b, a] })
          return '已分派'
        }
        calls.push(task.phase === 'work' ? task.key : task.phase)
        prompts.push(job.text)
        if (task.phase === 'peer_reply') {
          if (!job.readOnly || job.onIdle || job.sessionId) throw Error('错误的会话')
          job.onText?.('自然语言结论')
          job.onActivity?.('自然语言结论')
          return '自然语言结论'
        }
        if (task.key === 'a' && !task.peerAnswer) {
          tools.ask_peer!(ask)
          return '提问'
        }
        if (task.phase === 'integrate')
          tools.report_delivery!({ ...delivery, integrated: true, cleanup: 'done' })
        else tools.report_delivery!(delivery)
        return '完成'
      },
    }),
    live,
    (fn) => engine.record(fn),
  )
  const engine: RoomEngine = new RoomEngine(db, vi.fn(), runtime)
  try {
    engine.dispatch({ requestId: 'batch', command: input })
    await vi.waitFor(() => expect(db.load().entries.at(-1)?.task?.delivery?.integrated).toBe(true))
    expect(calls).toEqual(['b', 'a', 'peer_reply', 'a', 'integrate'])
    expect(prompts[2]).toContain('完整提问')
    expect(prompts[2]).toContain('b1')
    expect(prompts[3]).toContain('自然语言结论')
    expect(JSON.stringify(db.load())).not.toContain('自然语言结论')
    expect(JSON.stringify(live.mock.calls)).not.toContain('自然语言结论')
    expect(db.peerMessages('home', 'batch')).toHaveLength(2)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('定向直聊不会经公开执行步骤泄露参数和正文', async () => {
  const { stepsFor } = await import('../src/harnesses/shared/steps.ts')
  const onStep = vi.fn()
  const send = stepsFor({
    resources: { scope: 'tasks', handlers: {} },
    publicActivity: true,
    onStep,
  })
  for (const name of ['ask_peer', 'reply_peer_message', 'notify_peer', 'read_peer_messages'])
    send({ id: name, name, input: { body: '定向正文' }, output: '定向正文', state: 'done' })
  expect(onStep).toHaveBeenCalledTimes(4)
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('定向正文')
})

test('同批只读补答可与已隔离任务并行，普通目录与未隔离任务仍互斥', () => {
  const f = batch()
  try {
    const a = f.row('a'),
      b = f.row('b')
    const reply = {
      ...b,
      status: 'queued' as const,
      task: { ...b.task!, phase: 'peer_reply' as const },
    }
    const entries = [f.load().entries[0]!, a, reply]
    const ready = () => nextReady(entries, f.load().members)
    expect(ready()).toBeUndefined()
    a.task!.workspace = { mode: 'isolated' }
    expect(ready()).toBe(reply)
    a.status = 'queued'
    Object.assign(reply, { status: 'running' })
    expect(ready()).toBe(a)
    a.project = reply.project = { root: '/test', kind: 'folder' }
    expect(ready()).toBeUndefined()
  } finally {
    f.close()
  }
})

test('常规工具只读轻量信封，正文仅在按编号查阅时加载，跨群和跨批编号无效', () => {
  const f = batch()
  try {
    const large = '😀'.repeat(31000)
    const bodies = vi.spyOn(f.db, 'peerMessages'),
      one = vi.spyOn(f.db, 'peerMessage')
    const b = f.tools('b')
    f.tools('a').notify_peer!({ ...notice, kind: 'contract', body: large })
    const envelope = JSON.parse(b.read_peer_messages!({})).messages[0]
    expect(envelope.bodyLength).toBe(large.length)
    expect(envelope).not.toHaveProperty('body')
    b.read_task!({})
    taskPrompt(f.row('b'), f.load(), undefined, f.db)
    expect(bodies).not.toHaveBeenCalled()
    expect(one).not.toHaveBeenCalled()
    expect(JSON.parse(b.read_peer_messages!({ id: 'P1', limit: 2 })).text).toBe('😀')
    expect(one).toHaveBeenCalledTimes(1)
    f.change((s) => {
      for (const [roomId, batchId] of [
        ['other', 'batch'],
        ['home', 'different'],
      ] as const) {
        f.db.savePeerMessage({
          roomId,
          batchId,
          kind: 'contract',
          title: '其他消息',
          body: '无权读取',
          fromTaskKey: 'a',
          fromMemberId: 'planner',
          status: 'open',
          createdAt: 10,
        })
      }
      return s
    })
    expect(() => b.read_peer_messages!({ id: 'P2' })).toThrow()
    expect(() =>
      f.tools('a').notify_peer!({ ...notice, kind: 'finding', supersedes: 'P2' }),
    ).toThrow()
    expect(b.read_peer_messages!({ includeAll: true })).not.toContain('其他消息')
    expect(f.db.peerMessage('other', 'P1')?.body).toBe('无权读取')
  } finally {
    f.close()
  }
})

test('同批多个问题按次补答，代答后不再启动旧补答，任务实测只随当次交付', () => {
  const f = batch()
  try {
    f.tools('a').ask_peer!(ask)
    f.finish('a')
    f.tools('c').ask_peer!({ ...ask, title: '第二个问题' })
    f.finish('c')
    f.tools('b').report_delivery!(delivery)
    f.finish('b')
    const replies = f.load().entries.filter((e) => e.task?.phase === 'peer_reply')
    expect(replies.map((e) => e.task!.replyFor?.messageId)).toEqual(['P1', 'P2'])
    f.start(replies[0]!)
    f.tools('b', replies[0]).reply_peer_message!(reply)
    f.finish(
      'b',
      'done',
      f.load().entries.find((e) => e.id === replies[0]!.id)!,
    )
    f.start(f.row('a'))
    f.tools('a').reply_peer_message!({ ...reply, inReplyTo: 'P2' })
    expect(f.row('c').task!.peerAnswer?.fromTaskKey).toBe('a')
    expect(f.load().entries.find((e) => e.id === replies[1]!.id)?.status).toBe('stopped')
    expect(f.db.peerMessage('home', 'P2')?.status).toBe('answered')
  } finally {
    f.close()
  }
})

test('提前答复后提问方异常退出，重试直接带答复继续且不重复提问', () => {
  const f = batch()
  try {
    f.tools('a').ask_peer!(ask)
    f.tools('b').reply_peer_message!(reply)
    f.finish('a', 'failed')
    const failed = f.row('a')
    f.change((s) =>
      apply(
        s,
        { type: 'retry', roomId: 'home', entryId: failed.id, version: failed.version },
        'again',
        13,
      ),
    )
    expect(f.row('a').task!.waitingPeer).toBeUndefined()
    expect(f.row('a').task!.peerAnswer?.replyId).toBe('P2')
    f.start(f.row('a'))
    f.tools('a').report_delivery!(delivery)
    expect(f.db.peerMessages('home', 'batch')).toHaveLength(2)
  } finally {
    f.close()
  }
})

test('只读任务完成答复后进程异常退出，已先完成全部交付的批次仍会集成一次', () => {
  const f = batch([a, b])
  try {
    f.tools('a').ask_peer!(ask)
    f.finish('a')
    f.tools('b').report_delivery!(delivery)
    f.finish('b')
    const responder = f.load().entries.at(-1)!
    f.start(responder)
    f.tools('b', responder).reply_peer_message!(reply)
    f.start(f.row('a'))
    f.tools('a').report_delivery!(delivery)
    f.finish('a')
    expect(f.load().entries.some((e) => e.task?.phase === 'integrate')).toBe(false)
    f.finish(
      'b',
      'failed',
      f.load().entries.find((e) => e.id === responder.id)!,
    )
    expect(f.load().entries.filter((e) => e.task?.phase === 'integrate')).toHaveLength(1)
    expect(f.load().rooms[0]!.chat?.phaseEpoch ?? 0).toBe(0)
  } finally {
    f.close()
  }
})

test('转交求助时负责人按需查阅此前的直聊，明确提示群内答复可见范围和定向回复方式', () => {
  const f = batch([b, c])
  try {
    f.tools('b').ask_peer!({ ...ask, toTaskKey: 'c' })
    f.finish('b')
    f.tools('c').reply_peer_message!(reply)
    f.start(f.row('b'))
    f.tools('b').request_help!({ question: '请私下核实' })
    f.finish('b')
    const help = f.load().entries.at(-1)!
    f.start(help)
    expect(help.task?.phase).toBe('help')
    const prompt = taskPrompt(help, f.load(), undefined, f.db)
    expect(prompt).not.toContain(reply.body)
    expect(prompt).toContain('群内公开')
    expect(prompt).toContain('notify_peer')
    expect(prompt).toContain('toTaskKeys')
    expect(f.tools('b', help).read_peer_messages!({ id: 'P2' })).toContain(reply.body)
  } finally {
    f.close()
  }
})

test('集成人员求助时不建议把保留编号 integrate 当作直聊目标', () => {
  const f = batch([b, c])
  try {
    f.change((s) => {
      s.entries[0]!.post!.implementation!.assignees = [b.memberId, c.memberId]
      return s
    })
    for (const key of ['b', 'c']) {
      f.tools(key).report_delivery!(delivery)
      f.finish(key)
    }
    f.start(f.row('integrate'))
    f.tools('integrate').request_help!({ question: '如何解决合并冲突？' })
    f.finish('integrate')
    const help = f.load().entries.at(-1)!
    expect(help.task?.phase).toBe('help')
    expect(taskPrompt(help, f.load(), undefined, f.db)).not.toContain('["integrate"]')
  } finally {
    f.close()
  }
})

test('求助回合的负责人可发通知、代答和查阅本批消息，不提醒本人刚发出的通知', () => {
  const f = batch([b, c])
  try {
    f.tools('b').request_help!({ question: '请裁决范围' })
    f.finish('b')
    const help = f.load().entries.at(-1)!
    f.start(help)
    const chair = f.tools('b', help)
    expect(chair.ask_peer).toBeUndefined()
    expect(chair.notify_peer!({ ...notice, kind: 'contract' })).not.toContain('同伴新消息')
    f.tools('c').ask_peer!(ask)
    f.finish('c')
    expect(chair.read_peer_messages!({})).toContain('P2')
    chair.reply_peer_message!({ inReplyTo: 'P2', body: '按原接口执行' })
    expect(f.row('c').task?.peerAnswer).toMatchObject({ fromTaskKey: 'chair', replyId: 'P3' })
  } finally {
    f.close()
  }
})
