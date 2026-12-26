import { test, expect, vi } from 'vitest'
import { apply } from '../src/app/commands.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import { leadTools } from '../src/app/lead.ts'
import { lane, queueReport } from '../src/app/coordination.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { RoomEngine } from '../src/app/engine.ts'
import { requestSchema } from '../src/app/requests.ts'

const base = initialSnapshot()
const discussion = apply(
  base,
  { type: 'chat', roomId: 'demo', memberId: 'sage', text: '设计与复核' },
  'original',
  1,
)
const parent = { ...discussion.entries[0]!, status: 'running' as const }
const demo = { ...discussion, entries: [parent] }
const ref = (entryId: string, version = 1) => ({ entryId, version, roomId: 'demo' })

test('同轮多份提案和问题独立入库，指定角色，逐张审批，取消后工具失效', async () => {
  let state: typeof discussion = demo
  const tools = leadTools(
    parent,
    () => state,
    async (change) => {
      state = change(state)
    },
  )
  const design = await tools.propose({ text: '设计', role: 'design', criteria: '可扩展' })
  const question = await tools.ask('哪些格式？')
  const review = await tools.propose({ text: '复核', role: 'review', memberId: 'forge' })
  const execute = await tools.propose({ text: '修改', role: 'execute' })
  expect(new Set([design, question, review, execute]).size).toBe(4)
  expect(state.entries.map((e) => e.status)).toEqual(['running', 'draft', 'done', 'draft', 'draft'])
  expect(state.entries[1]).toMatchObject({
    originId: parent.id,
    memberId: 'sage',
    role: 'design',
    criteria: '可扩展',
  })
  expect(state.entries[2]).toMatchObject({ question: true, result: '哪些格式？' })
  expect(tools.read(design)).toContain(design)
  expect(tools.read(design)).not.toContain('可扩展')
  state = apply(state, { type: 'approve', ...ref(review) }, 'approved', 11)
  expect(nextReady(state.entries)?.id).toBe(review)
  state = apply(state, { type: 'stop', ...ref('original') }, 'stop', 12)
  await expect(tools.propose({ text: 'late' })).rejects.toThrow()
  expect(state.entries).toHaveLength(5)
})

test('只有明确授权的汇报进入原主会话，提案来源不能赋予正文读取权', () => {
  const task = {
    ...parent,
    id: 'work',
    kind: 'task' as const,
    status: 'review' as const,
    memberId: 'forge',
    result: '未授权正文',
    tests: '通过 3 项',
    originId: parent.id,
  }
  let state = { ...demo, entries: [parent, task] }
  const tools = leadTools(parent, () => state, vi.fn())
  expect(tools.read('work')).not.toContain('通过 3 项')
  expect(queueReport(state, task, 10)).toBe(state)
  const share = { ...task, reportTo: 'sage' }
  const result = queueReport(state, share, 11)
  expect(result.entries.at(-1)?.text).toContain('通过 3 项')
  expect(result.entries.at(-1)?.text).not.toContain('未授权正文')
  expect(lane(result.entries.at(-1)!)).toBe('lead')
  const full = queueReport(state, { ...share, returnResult: true }, 11)
  expect(full.entries.at(-1)?.text).toContain('未授权正文')
  expect(queueReport(full, { ...share, returnResult: true }, 12).entries.at(-1)?.text).toBe(
    full.entries.at(-1)?.text,
  )
})

test('换主控仅送经确认的摘要，删除项目后回放快照和私有会话也清理', () => {
  const db = new SQLiteStore(':memory:')
  const room = apply(discussion, { type: 'createRoom', name: '保留' }, 'kept', 2)
  const changed = apply(
    room,
    { type: 'handover', memberId: 'forge', roomId: 'demo', text: '允许分享' },
    'next',
    3,
  )
  expect(changed.rooms[0]?.leadId).toBe('forge')
  expect(changed.entries.at(-1)?.text).toBe('允许分享')
  expect(() => apply(changed, { type: 'deleteRoom', roomId: 'demo' }, 'delete', 4)).toThrow()
  db.transact('seed', () => ({
    ...changed,
    revision: 1,
    entries: changed.entries.map((row) => ({ ...row, status: 'done' })),
  }))
  db.remember('demo_sage_lead', 'secret')
  db.transact('del', (state) => ({
    ...apply(state, { type: 'deleteRoom', roomId: 'demo' }, 'delete', 4),
    revision: 2,
  }))
  expect(db.load().rooms).toHaveLength(1)
  expect(db.session('demo_sage_lead')).toBeUndefined()
  db.close()
})

test('请求 ID 不允许改动接收人或正文后重用', () => {
  const store = new SQLiteStore(':memory:')
  const engine = new RoomEngine(
    store,
    () => ({ run: async () => '' }),
    () => {},
  )
  const request = requestSchema.parse({
    requestId: crypto.randomUUID(),
    command: { type: 'draft', roomId: 'demo', memberId: 'forge', text: '原文' },
  })
  engine.dispatch(request)
  expect(() =>
    engine.dispatch({
      ...request,
      command: {
        ...request.command,
        type: 'draft',
        roomId: 'demo',
        memberId: 'forge',
        text: '另一份',
      },
    }),
  ).toThrow()
  expect(engine.dispatch(request).entries).toHaveLength(1)
  store.close()
})

test('重新发送主控请求仍可提案，来自拍板后自动汇报的重试不能升级为主控', async () => {
  const failed = { ...parent, status: 'failed' as const }
  for (const source of [failed, { ...failed, originId: 'job', reportIds: ['job'] }]) {
    const retry = apply(
      { ...demo, entries: [source] },
      { type: 'retry', ...ref(parent.id) },
      'again',
      3,
    ).entries.at(-1)!
    const live = { ...retry, status: 'running' as const }
    const tools = leadTools(
      live,
      () => ({ ...demo, entries: [live] }),
      async () => {},
    )
    if ('originId' in source && source.originId)
      await expect(tools.propose({ text: '自动汇报' })).rejects.toThrow()
    else await expect(tools.propose({ text: '主控请求' })).resolves.toBeTruthy()
  }
})
test('核对恢复通知原接收者，外部改写后撤回正文授权且不沿用未批准的选择', () => {
  const task = {
    ...parent,
    kind: 'task' as const,
    id: 'xyz',
    status: 'unknown' as const,
    memberId: 'forge',
    reportTo: 'sage',
    returnResult: true,
    result: '旧内容',
  }
  const state = { ...demo, entries: [parent, task] }
  const restored = apply(state, { type: 'reconcile', ...ref('xyz') }, 'recover', 21, undefined, {
    finished: true,
    recovery: '已完成',
  })
  expect(restored.entries.at(-1)?.reportIds).toEqual(['xyz'])
  expect(restored.entries.at(-1)?.text).not.toContain('旧内容')
  for (const previousStatus of ['draft', 'review'] as const) {
    const returned = apply(
      { ...state, entries: [parent, { ...task, external: true, previousStatus }] },
      { type: 'returnExternal', ...ref('xyz'), text: '我的外部说明' },
      'outside',
      22,
      undefined,
      { recovery: '核实' },
    )
    expect(returned.entries[1]!.returnResult).toBeFalsy()
    const tools = leadTools(parent, () => returned, vi.fn())
    expect(tools.read('xyz')).not.toContain('外部说明')
    expect(returned.entries.length).toBe(previousStatus === 'draft' ? 2 : 3)
  }
})

test('同一程序的不同账号配置先后运行，独立程序成员仍能并行讨论', () => {
  const program = {
    name: 'demo',
    description: '',
    driver: 'acp' as const,
    executable: '/tmp/cli',
    canWrite: false,
  }
  const members = [
    { ...program, id: 'sage', home: '/tmp/a' },
    { ...program, id: 'second', home: '/tmp/b' },
  ]
  const queued = { ...parent, id: 'queued', status: 'queued' as const, memberId: 'second' }
  expect(nextReady([parent, queued], members)).toBeUndefined()
  expect(
    nextReady([parent, queued], [members[0]!, { ...members[1]!, executable: '/tmp/other' }]),
  ).toBe(queued)
})

test('接入真实的主控后，不把实施任务自动路由给内置模拟成员', async () => {
  const state = {
    ...demo,
    members: demo.members.map((m) =>
      m.id === 'sage' ? { ...m, driver: 'local' as const, model: 'test' } : m,
    ),
  }
  const save = vi.fn()
  const tools = leadTools(parent, () => state, save)
  await expect(tools.propose({ text: '修改导出逻辑' })).rejects.toThrow(/执行/)
  expect(save).not.toHaveBeenCalled()
})

test('重发私聊与复核时只续接原收件通道，重试不会改变会话用途', () => {
  for (const originId of [undefined, 'assignment']) {
    const original = { ...parent, direct: true, originId, status: 'failed' as const }
    const retry = apply(
      { ...demo, entries: [original] },
      { type: 'retry', ...ref(original.id) },
      'retry',
      5,
    )
    expect(lane(retry.entries.at(-1)!)).toBe(lane(original))
  }
})
