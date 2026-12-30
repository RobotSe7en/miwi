import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { groupResources } from '../src/app/group-resources.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'
import { apply } from '../src/app/commands.ts'
import { messageEntry } from '../src/core/chat.ts'
import { publicSnapshot } from '../src/app/updates.ts'
import type { Snapshot } from '../src/app/public.ts'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'wim-records-'))
  const file = join(dir, 'db')
  let store = new SQLiteStore(file)
  const state = testRoom()
  const room = state.rooms[0]!
  room.chat = { memberId: 'planner', version: 1, participants: ['planner', 'coder'] }
  const add = (id: string, text: string, result: string, member = 0) => {
    const row = messageEntry(room, state.members[member]!, id, text, 1, {
      post: { id, group: true, groupVersion: 1 },
    })
    Object.assign(row, { status: result ? 'done' : 'running', result })
    state.entries.push(row)
    return row
  }
  const privateRow = add('private', '秘密指令', '秘密私聊')
  privateRow.post = { id: 'private', contact: true }
  add('other', '秘密房间', '秘密内容').roomId = 'other'
  const router = add('router', '用户问题', '秘密路由')
  router.role = 'arrange'
  const original = add('source', '看一下', '字'.repeat(11000) + '结尾', 1)
  original.role = 'opinion'
  add('current', '我的请求', '')
  store.transact('start', () => ({ ...state, revision: 1 }))
  const load = () => store.load()
  const save = (change: (state: Snapshot) => Snapshot) =>
    store.transact(crypto.randomUUID(), (s) => ({ ...change(s), revision: s.revision + 1 }))
  const resources = (id: string) =>
    groupResources(
      load().entries.find((e) => e.id === id)!,
      load,
      save,
      store,
    )!
  const call = (name: string, args: unknown, id = 'current') =>
    leadActions(undefined, undefined, resources(id))
      .find((t) => t.name === name)!
      .run(args)
  return {
    dir,
    load,
    call,
    save,
    resources,
    get store() {
      return store
    },
    reopen() {
      store.close()
      store = new SQLiteStore(file)
    },
    close() {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
test('同群公开原文与可见执行可逐页查阅，短编号重启不变，隐藏私聊、其他群和内部交接', async () => {
  const f = fixture()
  try {
    const source = f.load().entries.find((e) => e.id === 'source')!
    const messageId = source.messageId!
    expect(messageId).toMatch(/^M\d+$/)
    f.store.saveStep('source', {
      index: 0,
      at: 2,
      state: 'done',
      kind: 'tool',
      detail: '执行',
      output: 'OK',
    })
    const read = async (name: string, args: unknown) => JSON.parse(await f.call(name, args))
    const page = await read('read_message', { messageId })
    expect(page.text).toHaveLength(8000)
    expect((await read('read_message', { messageId, offset: page.nextOffset })).text).toContain(
      '结尾',
    )
    expect(await f.call('search_discussion', { query: '结尾' })).toContain(messageId)
    expect((await read('read_execution', { messageId })).steps[0]).toMatchObject({
      index: 0,
      kind: 'tool',
    })
    const step = await read('read_execution', { messageId, stepIndex: 0, limit: 1 })
    expect(step.output).toBe('O')
    expect(
      (await read('read_execution', { messageId, stepIndex: 0, offset: step.nextOffset })).output,
    ).toBe('K')
    expect(await f.call('read_session', { memberId: 'planner' })).not.toContain('秘密')
    expect(await f.call('search_discussion', { query: '秘密' })).not.toContain('秘密')
    await expect(f.call('read_message', { messageId: 'M999' })).rejects.toThrow()
    f.reopen()
    expect(f.load().entries.find((e) => e.id === 'source')?.messageId).toBe(messageId)
  } finally {
    f.close()
  }
})
test('主持人增量更新消息板，用户确认受保护，方案按版本发布并重建缺少的文件', async () => {
  const f = fixture()
  try {
    const from = f.load().entries.find((e) => e.id === 'source')!.messageId!
    await f.call('update_board', {
      baseVersion: 0,
      goal: '降低延迟',
      items: [{ section: 'proposal', text: '批量读取', sources: [from] }],
    })
    const board = f.load().rooms[0]!.board!
    expect(board.version).toBe(1)
    expect(board.items[0]?.id).toBe('P1')
    await expect(f.call('update_board', { baseVersion: 0, goal: '旧目标' })).rejects.toThrow(/版本/)
    f.save((state) =>
      apply(
        state,
        {
          type: 'editBoard',
          roomId: 'home',
          baseVersion: 1,
          items: [{ ...board.items[0]!, confirmed: true }],
        },
        'confirm',
        3,
      ),
    )
    await expect(f.call('update_board', { baseVersion: 2, remove: ['P1'] })).rejects.toThrow(/用户/)
    await expect(
      f.call('update_board', {
        baseVersion: 2,
        items: [{ section: 'question', text: '问题', sources: ['M999'] }],
      }),
    ).rejects.toThrow()
    for (const baseVersion of [0, 1])
      await f.call('publish_plan', {
        baseVersion,
        boardVersion: 2,
        title: '实施方案',
        body: '## 实现\n采用批量读取' + baseVersion,
      })
    expect(JSON.parse(await f.call('read_board', { version: 1 })).items[0]).toMatchObject({
      id: 'P1',
      text: '批量读取',
    })
    expect(await f.call('read_plan', { version: 1, section: '实现' })).toContain('采用批量读取0')
    expect(publicSnapshot(f.load()).rooms[0]!.publication?.version).toBe(2)
    const path = join(f.dir, 'groups', 'home')
    expect(readFileSync(join(path, 'BOARD.md'), 'utf8')).toContain('P1')
    expect(readFileSync(join(path, 'plans', 'v1.md'), 'utf8')).toContain('采用批量读取0')
    rmSync(join(path, 'PLAN.md'))
    f.reopen()
    expect(readFileSync(join(path, 'PLAN.md'), 'utf8')).toContain('采用批量读取1')
    expect(f.load().rooms.find((r) => r.id === 'home')!.board?.items[0]?.confirmed).toBe(true)
    f.save((s) => ({ ...s, rooms: [], entries: [] }))
    expect(existsSync(path)).toBe(false)
  } finally {
    f.close()
  }
})

test('工具来源挂在原生调用上，一次读取只占一行，不重复存储原文', async () => {
  const { Execution } = await import('../src/app/execution.ts')
  const e = new Execution(() => {})
  const sources = [{ entryId: 'entry', part: 'result' as const, version: 3, start: 0, end: 8 }]
  e.update({
    id: 'call',
    kind: 'tool',
    state: 'running',
    tool: 'read_message',
    detail: 'read_message',
    parameters: '{"messageId":"M2"}',
  })
  e.lookup('read_message', sources)
  e.update({ id: 'call', kind: 'tool', state: 'done', output: '已查阅' })
  expect(e.steps).toHaveLength(1)
  expect(e.steps[0]?.sources).toEqual(sources)
  e.lookup('search_discussion', [])
  expect(e.steps).toHaveLength(2)
})

test('群里普通追问可以查到已完成的本群任务，不提供分派或交付工具', async () => {
  const f = fixture()
  try {
    f.save((s) => ({
      ...s,
      entries: s.entries.map((e) =>
        e.id === 'source'
          ? {
              ...e,
              task: {
                workId: 'w',
                ownerId: 'planner',
                key: 'a',
                phase: 'work' as const,
                batchId: 'batch',
                title: '历史任务',
                multi: false,
                instruction: '指令',
                delivery: { summary: '已交付成果', cleanup: 'done' as const },
              },
            }
          : e,
      ),
    }))
    expect(await f.call('read_task', {})).toContain('历史任务')
    expect(await f.call('read_delivery', { key: 'a' })).toContain('已交付成果')
    expect(f.resources('current').handlers.dispatch_tasks).toBeUndefined()
    expect(f.resources('current').handlers.report_delivery).toBeUndefined()
  } finally {
    f.close()
  }
})

test('盲审与独立替代方案仅能查历史和原问题，冻结消息板与方案版本包括零版本', async () => {
  const f = fixture()
  try {
    const publish = async (baseVersion: number) => {
      await f.call('update_board', { baseVersion, goal: '目标' + baseVersion })
      await f.call('publish_plan', {
        baseVersion,
        boardVersion: baseVersion + 1,
        title: '方案',
        body: '正文' + baseVersion,
      })
    }
    for (const cap of [0, 1]) {
      const rootId = 'root' + cap
      f.save((s) =>
        apply(
          s,
          {
            type: 'chat',
            roomId: 'home',
            memberId: 'planner',
            text: '盲审原题',
            mentions: [{ memberId: 'coder', version: 0 }],
          },
          rootId,
          2,
        ),
      )
      const root = f.load().entries.at(-1)!
      const row = (id: string) => ({
        ...root,
        id,
        text: '',
        memberId: 'coder',
        status: 'running' as const,
      })
      f.save((s) => ({
        ...s,
        entries: [
          ...s.entries,
          { ...row('draft' + cap), role: 'opinion', status: 'done', result: '同期秘密' + cap },
          { ...row('blind' + cap), role: 'opinion' },
          {
            ...row('alt' + cap),
            role: 'alternative',
            post: {
              ...root.post!,
              id: 'alt' + cap,
              sender: { entryId: rootId, memberId: 'planner', name: '主持' },
            },
          },
        ],
      }))
      await publish(cap)
      const messageId = f.load().entries.at(-3)!.messageId
      for (const id of ['blind' + cap, 'alt' + cap]) {
        const call = (name: string, args: unknown) => f.call(name, args, id)
        for (const name of ['read_message', 'read_execution'])
          await expect(call(name, { messageId })).rejects.toThrow(/找不到/)
        expect(await call('read_message', { messageId: root.questionId })).toContain('盲审原题')
        expect(await call('search_discussion', { query: '同期秘密' + cap })).not.toContain(
          '同期秘密',
        )
        expect(await call('search_discussion', { query: '结尾' })).toContain('结尾')
        expect(await call('read_session', { memberId: 'coder', cursor: 11000 })).not.toContain(
          '同期秘密' + cap,
        )
        for (const name of ['read_board', 'read_plan']) {
          expect(JSON.parse(await call(name, {})).version).toBe(cap)
          await expect(call(name, { version: cap + 1 })).rejects.toThrow(/版本/)
        }
      }
    }
  } finally {
    f.close()
  }
})

test('已排除路径有独立编号；未决分歧必须显式确认，待解决问题只提示', async () => {
  const f = fixture()
  try {
    await f.call('update_board', {
      baseVersion: 0,
      items: [
        { section: 'ruled_out', text: '不覆盖用户改动' },
        { section: 'dispute', text: '兼容范围' },
        { section: 'question', text: '迁移时间' },
      ],
    })
    expect(await f.call('read_board', { section: 'ruled_out' })).toContain('X1')
    expect(readFileSync(join(f.dir, 'groups', 'home', 'BOARD.md'), 'utf8')).toContain('已排除路径')
    const plan = { baseVersion: 0, boardVersion: 1, title: '执行', body: '实施步骤' }
    await expect(f.call('publish_plan', plan)).rejects.toThrow(/D1.*allowUnresolved/)
    await f.call('publish_plan', { ...plan, allowUnresolved: true })
    expect(f.load().rooms[0]!.publication?.version).toBe(1)
    await f.call('update_board', { baseVersion: 1, remove: ['D1'] })
    expect(await f.call('publish_plan', { ...plan, baseVersion: 1, boardVersion: 2 })).toMatch(
      /已发布方案 v2.*Q1/,
    )
  } finally {
    f.close()
  }
})
