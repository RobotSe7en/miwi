import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { Runtime } from '../src/host/coordination.ts'
import { RoomEngine } from '../src/app/engine.ts'
import type { Harness, Job, LiveSession } from '../src/app/ports.ts'
import type { Command } from '../src/app/public.ts'
import { GitWorkspaces } from '../src/git/workspaces.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'
import { visibleEntries } from '../src/ui/workspace-view.ts'
import { projectHistory } from '../src/core/project-history.ts'
import { lane } from '../src/app/coordination.ts'
import { changes, publicSnapshot } from '../src/app/updates.ts'

async function connectReader(job: Job) {
  const [port, key] = readFileSync(join(job.mcp!.args[1]!, 'endpoint'), 'utf8').split('\n')
  const peer = createConnection(Number(port), '127.0.0.1')
  const lines = createInterface({ input: peer })[Symbol.asyncIterator]()
  peer.write(key + '\n' + JSON.stringify({ id: 1, method: 'tools/list' }) + '\n')
  const list = JSON.parse((await lines.next()).value!)
  expect(list.result.tools.some((t: { name: string }) => t.name === 'read_message')).toBe(true)
  peer.unref()
  return peer
}
function setup(run: Harness['run']) {
  const dir = mkdtempSync(join(tmpdir(), 'wim-group-'))
  const store = new SQLiteStore(join(dir, 'db'))
  const state = testRoom()
  state.members.push({ ...state.members[0]!, id: 'outside', name: '机密角色' })
  state.rooms[0]!.team = [{ memberId: 'planner' }, { memberId: 'coder' }, { memberId: 'outside' }]
  store.transact('start', (s) => ({
    ...state,
    rooms: [...s.rooms, ...state.rooms],
    revision: s.revision + 1,
  }))
  const runtime = new Runtime(
    dir,
    store,
    new GitWorkspaces(),
    () => ({ run }),
    vi.fn(),
    (fn) => engine.record(fn),
  )
  const engine = new RoomEngine(store, vi.fn(), runtime)
  engine.start()
  const send = (requestId: string, command: Command) => engine.dispatch({ requestId, command })
  const done = (id: string) =>
    vi.waitFor(() => expect(store.load().entries.find((e) => e.id === id)?.status).toBe('done'))
  return {
    store,
    send,
    done,
    close() {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const chat = {
  type: 'chat',
  roomId: 'home',
  memberId: 'planner',
  text: '只给项目负责人的指令',
} as const
const mention = {
  ...chat,
  text: '@Codex 请核对，再请其他人看一眼',
  mentions: [{ memberId: 'coder', version: 0 }],
}

test('连续找同一成员直接追加，独立聊天和不同审批方式各自隔离，断开后仅恢复对应的会话', async () => {
  const launched: Job[] = [],
    appended: Job[] = []
  let parked: LiveSession | undefined
  function finish(job: Job) {
    const sessionId = job.sessionId ?? job.id
    job.onSession?.(sessionId)
    let available = true
    parked = {
      sessionId,
      get available() {
        return available
      },
      close() {
        available = false
      },
      async append(next) {
        appended.push(next)
        available = false
        return finish(next)
      },
    }
    job.onIdle?.(parked)
    return '已阅'
  }
  const { send, done, store, close } = setup(async (job) => {
    launched.push(job)
    return finish(job)
  })
  const memberId = 'coder'
  const one = { ...chat, memberId, contact: true as const, direct: true }
  try {
    for (const id of ['one', 'two', 'three']) {
      send(id, { ...one, text: id })
      await done(id)
    }
    expect.soft(launched.map((j) => j.id)).toEqual(['one'])
    expect.soft(appended.map((j) => j.text)).toEqual(['two', 'three'])
    expect.soft(store.load().entries.at(-1)?.inference?.continuation).toBe('live')
    send('main', { ...one, contact: undefined })
    await done('main')
    expect(launched.at(-1)?.sessionId).toBeUndefined()
    send('different', { ...one, approvals: [{ memberId, version: 0, approval: 'user' }] })
    await done('different')
    expect.soft(launched.at(-1)?.id).toBe('different')
    expect.soft(launched.at(-1)?.sessionId).toBeUndefined()
    send('old', one)
    await done('old')
    expect.soft(launched.at(-1)?.sessionId).toBe('one')
    parked!.close()
    send('lost', one)
    await done('lost')
    expect(launched.at(-1)?.sessionId).toBe('one')
    expect(store.load().entries.at(-1)?.inference?.continuation).toBe('restored')
  } finally {
    close()
  }
})

test('项目负责人连续两轮只启动一次程序，工具归属新消息，工作交回时不使用已停用的工具', async () => {
  const started: string[] = []
  let appended = 0
  const { send, done, store, close } = setup(async (job) => {
    started.push(job.id)
    if (job.id !== 'one') return '重新连接'
    const [port, key] = readFileSync(join(job.mcp!.args[1]!, 'endpoint'), 'utf8').split('\n')
    const peer = createConnection(Number(port), '127.0.0.1')
    const lines = createInterface({ input: peer })[Symbol.asyncIterator]()
    peer.write(key + '\n')
    async function ask(question: string) {
      peer.write(
        JSON.stringify({
          id: question,
          method: 'tools/call',
          params: { name: 'ask_user', arguments: { question } },
        }) + '\n',
      )
      const response = JSON.parse((await lines.next()).value!)
      expect(response.result.isError).not.toBe(true)
    }
    await ask('确认第一项')
    job.onSession?.('lead')
    job.onIdle?.({
      available: true,
      sessionId: 'lead',
      close() {
        peer.end()
      },
      async append(follow) {
        appended++
        expect(follow.text).toBe('确认第二项')
        expect(follow.mcp).toBe(job.mcp)
        expect(() => job.projectChats!.list({})).toThrow()
        await ask('确认第二项')
        return '继续'
      },
    })
    return '第一项'
  })
  try {
    send('one', chat)
    await done('one')
    send('two', { ...chat, text: '确认第二项' })
    await done('two')
    expect(started).toEqual(['one'])
    expect(appended).toBe(1)
    expect(
      store
        .load()
        .entries.filter((e) => e.question)
        .map((e) => e.originId),
    ).toEqual(['one', 'two'])
  } finally {
    close()
  }
})

test.each(['group', 'assistant'])(
  '连续找同一收件人只追加本条内容，授权和群成员变化后关停对应连接 %s',
  async (mode) => {
    const master = mode === 'assistant'
    const roomId = master ? 'coordinator' : 'home'
    const question = { ...chat, roomId }
    const starts: string[] = []
    const appended: string[] = []
    const handles: string[][] = []
    let retired = false
    const { send, done, store, close } = setup(async (job) => {
      starts.push(job.id)
      if (job.coordination?.projectIds) handles.push(job.coordination.projectIds)
      if (job.id !== 'first') return '完成'
      const [port, key] = readFileSync(join(job.mcp!.args[1]!, 'endpoint'), 'utf8').split('\n')
      const peer = createConnection(Number(port), '127.0.0.1')
      const lines = createInterface({ input: peer })[Symbol.asyncIterator]()
      peer.write(key + '\n')
      const tool = async (method: string, params?: object) => {
        peer.write(JSON.stringify({ id: crypto.randomUUID(), method, params }) + '\n')
        const response = JSON.parse((await lines.next()).value!)
        expect(response.result.isError).not.toBe(true)
        return response.result
      }
      const definitions = await tool('tools/list')
      job.onSession?.('native-one')
      let transferred = false
      job.onIdle?.({
        available: true,
        sessionId: 'native-one',
        close() {
          if (!transferred) peer.end()
        },
        async append(next) {
          appended.push(next.text)
          expect(next.mcp).toBe(job.mcp)
          expect(await tool('tools/list')).toEqual(definitions)
          if (master) {
            expect(next.coordination?.projectIds).toEqual(job.coordination?.projectIds)
            await expect(job.coordination!.ask('过期提问')).rejects.toThrow()
            await tool('tools/call', {
              name: 'ask_user',
              arguments: { question: '这次是否确认？' },
            })
          } else {
            await expect(
              job.group!.mention({ memberId: 'coder', text: '过期转交' }),
            ).rejects.toThrow()
            await tool('tools/call', {
              name: 'mention_member',
              arguments: { memberId: 'coder', text: '核对', quote: '第二条' },
            })
          }
          transferred = true
          next.onIdle?.({
            available: true,
            sessionId: 'native-one',
            close() {
              retired = true
              peer.end()
            },
            async append() {
              throw Error('不能恢复已撤销的工具')
            },
          })
          return '第二次'
        },
      })
      return '第一次'
    })
    try {
      if (master) {
        send('assign', { type: 'setLead', roomId, memberId: 'planner' })
        send('link', { type: 'setScope', roomId, projects: ['home'] })
      } else
        send('group', {
          type: 'setChat',
          roomId,
          version: 0,
          memberId: 'planner',
          participants: ['planner', 'coder'],
        })
      send('first', question)
      await done('first')
      send('second', { ...question, text: '第二条' })
      await done('second')
      expect(appended).toEqual(['第二条'])
      const rows = store.load().entries
      expect(rows.find((e) => e.id === 'second')?.inference?.continuation).toBe('live')
      const routed = rows.find((e) => (master ? e.question : e.post?.sender))
      expect(master ? routed?.originId : routed?.post?.sender?.entryId).toBe('second')
      expect(retired).toBe(false)
      if (master) {
        send('unlink', { type: 'setScope', roomId, projects: [] })
        send('relink', { type: 'setScope', roomId, projects: ['home'] })
      } else {
        send('change', {
          type: 'setChat',
          roomId,
          version: 1,
          memberId: 'planner',
          participants: ['planner', 'outside'],
        })
      }
      expect.soft(retired).toBe(true)
      send('third', { ...question, text: '第三条' })
      await done('third')
      expect(starts.filter((id) => ['first', 'second', 'third'].includes(id))).toEqual([
        'first',
        'third',
      ])
      if (master) {
        expect(handles).toHaveLength(2)
        expect(handles[0]).not.toEqual(handles[1])
      }
    } finally {
      close()
    }
  },
)

test('在群旁单独找负责人时，澄清、委托和汇总始终归属这一条单聊', async () => {
  let asked = false
  const { store, send, done, close } = setup(async (job) => {
    if (!asked && job.coordination) {
      asked = true
      await job.coordination.ask('周五是否冻结？')
      await job.coordination.delegate({ memberId: 'coder', text: '核对本周排期' })
      return '等待核对'
    }
    return job.memberId === 'coder' ? '可以冻结' : '完成汇总'
  })
  try {
    send('start-group', {
      type: 'setChat',
      roomId: 'home',
      version: 0,
      memberId: 'planner',
      participants: ['planner', 'coder'],
    })
    send('public', chat)
    await done('public')
    send('private', { ...chat, contact: true })
    await done('private')
    await vi.waitFor(() =>
      expect(store.load().entries.find((e) => e.cooperation?.phase === 'return')?.status).toBe(
        'done',
      ),
    )
    const s = store.load()
    const room = s.rooms.find((r) => r.id === 'home')!
    const entries = s.entries
    const chain = entries.filter((e) => e.id !== 'public')
    expect(chain).toHaveLength(4)
    expect.soft(visibleEntries(entries, room).map((e) => e.id)).toEqual(['public'])
    expect.soft(visibleEntries(entries, room, 'planner')).toEqual(chain)
    expect.soft(visibleEntries(entries, room, 'coder')).toEqual([])
    const history = projectHistory(s, [room], '')
    expect
      .soft(history.find((c) => c.kind === '单聊')?.messages.map((m) => m.text))
      .toEqual(expect.arrayContaining(['周五是否冻结？', '核对本周排期', '可以冻结', '完成汇总']))
    expect
      .soft(history.find((c) => c.kind === '群聊')?.messages.every((m) => m.row.id === 'public'))
      .toBe(true)
    const origins = new Map(entries.map((e) => [e.id, e]))
    const source = origins.get('private')!
    expect(lane(chain.at(-1)!, origins)).toBe(lane(source))
    expect(lane(source)).not.toBe(lane({ ...source, post: undefined }))
  } finally {
    close()
  }
})

const architects = {
  ...chat,
  text: '@Codex @机密角色 分析两种存储方案',
  mentions: [
    { memberId: 'coder', version: 0 },
    { memberId: 'outside', version: 0 },
  ],
}

const handoff = (context = '', workspace = false) =>
  JSON.stringify({ mode: 'forward', workspace, context })
const discuss = JSON.stringify({ mode: 'discuss', workspace: false })
const separate = JSON.stringify({ mode: 'separate', workspace: false })

test('同群主持跨聊天、交接和多轮总结续接，只补发新信息，独立发言仍隔离', async () => {
  const hosts: Job[] = [],
    members: Job[] = []
  const { send, store, done, close } = setup(async (job) => {
    const row = store.load().entries.find((e) => e.id === job.id)!
    job.onSession?.(job.sessionId ?? 'native-' + job.id)
    if (row.role === 'opinion') {
      if (row.memberId === 'planner') members.push(job)
      return '新意见-' + row.post!.id
    }
    hosts.push(job)
    if (row.role === 'arrange') return discuss
    if (row.role === 'moderate') return '结论-' + row.post!.id
    return '已了解'
  })
  const wait = (id: string) =>
    vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('结论-' + id))
  try {
    send('group', {
      type: 'setChat',
      roomId: 'home',
      memberId: 'planner',
      participants: ['planner', 'coder'],
      version: 0,
    })
    send('intro', { ...chat, text: '记住青桐标记' })
    await done('intro')
    send('board', { type: 'editBoard', roomId: 'home', baseVersion: 0, goal: '保留离线草稿' })
    const ask = {
      ...chat,
      mentions: [
        { memberId: 'planner', version: 0 },
        { memberId: 'coder', version: 0 },
      ],
    }
    send('one', { ...ask, text: '讨论黄铜方案' })
    await wait('one')
    send('board2', {
      type: 'editBoard',
      roomId: 'home',
      baseVersion: 1,
      items: [{ section: 'question', text: '能否合并冲突' }],
    })
    send('two', { ...ask, text: '讨论修订方案' })
    await wait('two')
    send('after', { ...chat, text: '最后的选择是什么' })
    await done('after')
    expect(hosts.map((j) => j.sessionId)).toEqual([undefined, ...Array(5).fill('native-intro')])
    expect(members.map((j) => j.sessionId)).toEqual([undefined, 'native-' + members[0]!.id])
    expect(hosts[1]!.text).toContain('保留离线草稿')
    expect(hosts[2]!.text).toContain('新意见-one')
    expect(hosts[2]!.text).not.toMatch(/黄铜方案|离线草稿/)
    expect(hosts[3]!.text).toContain('能否合并冲突')
    expect(hosts.slice(3).every((j) => !/青桐标记|新意见-one|结论-one|离线草稿/.test(j.text))).toBe(
      true,
    )
    expect(hosts[5]!.text).not.toMatch(/新意见-two|结论-two|能否合并冲突/)
    const schema = (job: Job) =>
      leadActions(job.group, undefined, job.resources).map((t) => [
        t.name,
        t.description,
        t.input.toJSONSchema(),
      ])
    for (const job of hosts.slice(1)) expect(schema(job)).toEqual(schema(hosts[0]!))
    const tools = leadActions(hosts[1]!.group, undefined, hosts[1]!.resources)
    await expect(
      tools.find((t) => t.name === 'update_board')!.run({ baseVersion: 2, goal: '禁止' }),
    ).rejects.toThrow()
    await expect(
      tools.find((t) => t.name === 'mention_member')!.run({ memberId: 'coder', text: '禁止' }),
    ).rejects.toThrow()
  } finally {
    close()
  }
})

test('消息板删改和新方案按版本补发一次，长板按需读取，续接不重发方案正文', async () => {
  const jobs: Job[] = []
  const { send, done, close } = setup(async (job) => {
    jobs.push(job)
    job.onSession?.(job.sessionId ?? job.id)
    if (job.id === 'with-board')
      job.resources!.handlers.publish_plan!({
        baseVersion: 0,
        boardVersion: 1,
        title: '原子发布方案',
        body: '具体方案长正文',
      })
    return '收到'
  })
  try {
    send('set', {
      type: 'setChat',
      roomId: 'home',
      memberId: 'planner',
      participants: ['planner', 'coder'],
      version: 0,
    })
    const items = Array.from({ length: 30 }, (_, i) => ({
      section: 'question' as const,
      text: '历史问题' + i + '甲'.repeat(490),
    }))
    send('board', { type: 'editBoard', roomId: 'home', baseVersion: 0, goal: '保持版本', items })
    send('with-board', chat)
    await done('with-board')
    send('edit', {
      type: 'editBoard',
      roomId: 'home',
      baseVersion: 1,
      items: [{ section: 'question', id: 'Q3', text: '精简后的问题' }],
      remove: ['Q1'],
    })
    send('updated', chat)
    await done('updated')
    send('again', chat)
    await done('again')
    expect(jobs[0]!.text.length).toBeLessThan(9000)
    expect(jobs[0]!.text).toContain('read_board')
    expect(jobs[1]!.text).toContain('已移除 Q1')
    expect(jobs[1]!.text).toContain('精简后的问题')
    expect(jobs[1]!.text).toContain('原子发布方案')
    expect(jobs[1]!.text).not.toMatch(/保持版本|历史问题|具体方案长正文/)
    expect(jobs[2]!.text).not.toMatch(/原子发布方案|精简后的问题|已移除/)
  } finally {
    close()
  }
})

test('首次点名后主持人回到普通聊天，沿用会话并只补一次角色要求', async () => {
  const calls: Job[] = []
  const { send, store, done, close } = setup(async (job) => {
    calls.push(job)
    job.onSession?.(job.sessionId ?? job.id)
    const role = store.load().entries.find((e) => e.id === job.id)!.role
    if (role === 'arrange') return handoff()
    return role ? '交付文件名' : '收到'
  })
  try {
    send('set', {
      type: 'savePersona',
      mode: 'edit',
      memberId: 'planner',
      name: 'Antigravity',
      instructions: '说明设计取舍',
      version: 0,
    })
    send('first', mention)
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('交付文件名'))
    send('after', chat)
    await done('after')
    send('more', chat)
    await done('more')
    expect(calls[0]!.text).not.toContain('说明设计取舍')
    expect(calls[2]!.sessionId).toBe('first')
    expect(calls[2]!.text).toContain('说明设计取舍')
    expect(calls[2]!.text).toContain('你维护本群消息板')
    expect(calls[2]!.text).toContain('交付文件名')
    expect(calls[3]!.text).not.toMatch(/说明设计取舍|你维护本群消息板|交付文件名/)
  } finally {
    close()
  }
})

test('先排队的下一条晚于讨论收尾执行，后续增量以执行顺序为准', async () => {
  const jobs = new Map<string, Job>()
  const { send, store, done, close } = setup(async (job) => {
    jobs.set(job.id, job)
    job.onSession?.(job.sessionId ?? 'host-' + job.id)
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'arrange') {
      send('queued', { ...chat, text: '排队的消息' })
      return discuss
    }
    if (row.role === 'moderate') {
      job.resources!.handlers.update_board!({ baseVersion: 0, goal: '收尾时新增的目标' })
      return '第一轮结论'
    }
    return '答复' + job.id
  })
  try {
    send('first', architects)
    await done('queued')
    send('late', { ...chat, text: '第三轮' })
    await done('late')
    expect(jobs.get('queued')!.sessionId).toBe('host-first')
    expect(jobs.get('queued')!.text).toContain('收尾时新增的目标')
    expect(jobs.get('late')!.sessionId).toBe('host-first')
    expect(jobs.get('late')!.text).not.toMatch(/收尾时新增的目标|第一轮结论|排队的消息/)
  } finally {
    close()
  }
})

test('Codex 交接和只读主持共用连接，回到可写聊天时重新核对沙箱并恢复原线程', async () => {
  const launched: Job[] = [],
    appended: Job[] = []
  const { send, store, done, close } = setup(async (job) => {
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'opinion') return '成员答案'
    launched.push(job)
    job.onSession?.(job.sessionId ?? 'thread')
    if (row.role !== 'arrange') return '已回复'
    const peer = await connectReader(job)
    job.onIdle?.({
      sessionId: 'thread',
      available: true,
      close() {
        peer.destroy()
      },
      async append(next) {
        appended.push(next)
        expect(next.mcp).toBe(job.mcp)
        expect(next.resources?.handlers.update_board).toBeDefined()
        expect(next.resources?.handlers.dispatch_tasks).toBeUndefined()
        return '主持完成'
      },
    })
    return discuss
  })
  try {
    send('assign', { type: 'setLead', roomId: 'home', memberId: 'coder' })
    send('set', {
      type: 'setChat',
      roomId: 'home',
      memberId: 'coder',
      participants: ['planner', 'coder'],
      version: 0,
    })
    const message = { ...chat, memberId: 'coder' }
    send('begin', message)
    await done('begin')
    send('topic', {
      ...message,
      mentions: [
        { memberId: 'coder', version: 0 },
        { memberId: 'planner', version: 0 },
      ],
    })
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.status).toBe('done'))
    send('after', message)
    await done('after')
    expect(launched.map((j) => [j.id, j.readOnly, j.sessionId])).toEqual([
      ['begin', false, undefined],
      ['topic', true, 'thread'],
      ['after', false, 'thread'],
    ])
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({ sessionId: 'thread', readOnly: true })
  } finally {
    close()
  }
})

test('群负责人敲定方案后再点名：负责人交接，成员收到用户原话和必要决定，私聊不经由群聊', async () => {
  const calls: Job[] = []
  const { send, store, done, close } = setup(async (job) => {
    calls.push(job)
    const row = store.load().entries.find((e) => e.id === job.id)!
    job.onSession?.(job.sessionId ?? 'native-' + job.id)
    if (row.role === 'arrange') {
      job.onStep?.({
        id: 'note',
        kind: 'update',
        state: 'done',
        detail: '采用青瓷方案，取消同步写入',
      })
      for (const kind of ['summary', 'thinking'] as const)
        job.onStep?.({
          id: 'brief-' + kind,
          kind,
          state: 'done',
          detail: '采用青瓷方案，取消同步写入',
        })
      job.onStep?.({
        id: 'background',
        kind: 'tool',
        state: 'done',
        tool: 'lookup',
        parameters: '后台交接',
        output: '仅收件人可见',
      })
      return handoff('采用青瓷方案，取消同步写入')
    }
    if (row.id === 'secret') return '仅私聊可见的内容'
    if (row.id === 'decide') return '确定青瓷方案，取消同步写入。未采用的草案编号 4877'
    if (row.role === 'individual') {
      job.onStep?.({ id: 't', kind: 'thinking', state: 'running', detail: '核对' })
      job.onStep?.({ id: 't', kind: 'thinking', state: 'running', detail: '核对实现' })
      job.onStep?.({ id: 't', kind: 'thinking', state: 'done', detail: '核对实现' })
      return '交付版本 318'
    }
    return '已收到'
  })
  try {
    send('group', {
      type: 'setChat',
      roomId: 'home',
      memberId: 'planner',
      participants: ['planner', 'coder', 'outside'],
      version: 0,
    })
    send('secret', { ...chat, contact: true, text: '私人行程' })
    await done('secret')
    send('decide', { ...chat, text: '按青瓷方案，取消同步写入' })
    await done('decide')
    send('ask', { ...mention, text: '@Codex 按刚才的方案实施' })
    await done('ask')
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('交付版本 318'))
    const rows = store.load().entries
    expect(rows.map((e) => [e.memberId, e.role])).toEqual([
      ['planner', undefined],
      ['planner', undefined],
      ['planner', 'arrange'],
      ['coder', 'individual'],
    ])
    const [, , lead, worker] = calls
    expect(lead!.publicActivity).toBe(false)
    expect(worker!.publicActivity).toBe(true)
    expect(store.steps(rows[2]!.id)).toEqual([])
    expect(store.steps(rows[3]!.id)).toMatchObject([
      { kind: 'thinking', state: 'done', detail: '核对实现', revision: 2 },
    ])
    expect(lead!.sessionId).toBe('native-decide')
    expect(lead!.text).toContain('2=' + rows[1]!.messageId)
    expect(lead!.text).not.toContain('青瓷方案')
    expect(lead!.text).not.toMatch(/私人行程|仅私聊可见/)
    expect(worker!.text).toContain('@Codex 按刚才的方案实施')
    expect(worker!.text).toContain('采用青瓷方案，取消同步写入')
    expect(worker!.text).not.toMatch(/未采用的草案|4877|私人行程/)
    expect(rows[2]!.result).toBe('')
    expect(rows[2]!.stepCount ?? 0).toBe(0)
    expect(rows[2]!.plan).toMatchObject({ mode: 'forward' })
    const state = store.load()
    for (const payload of [publicSnapshot(state), changes({ ...state, entries: [] }, state)]) {
      expect(payload.entries[2]!.plan).toBeUndefined()
      expect(JSON.stringify(payload)).not.toContain('采用青瓷方案，取消同步写入')
    }
    send('next', { ...chat, text: '进展怎么样？' })
    await done('next')
    expect(calls.at(-1)!.text).toContain('交付版本 318')
    send('private', { ...chat, memberId: 'coder', contact: true, text: '单独问你' })
    await done('private')
    expect(calls.at(-1)!.memberId).toBe('coder')
    expect(calls.at(-1)!.text).not.toMatch(/青瓷|318/)
    expect(calls.at(-1)!.sessionId).toBeUndefined()
    expect(calls).toHaveLength(6)
  } finally {
    close()
  }
})

test('负责人选中的方案传给点名的成员，正文中间的验收标准也能收到', async () => {
  const proposal = '范围。'.repeat(650) + '冻结前必须二次确认' + '依据。'.repeat(650)
  const calls: Job[] = []
  const { send, done, store, close } = setup(async (job) => {
    calls.push(job)
    if (job.id === 'proposal') return proposal
    if (job.id === 'assign')
      return JSON.stringify({ mode: 'forward', workspace: false, sources: [2] })
    return '已收到'
  })
  try {
    send('proposal', { ...chat, text: '给我一份操作方案' })
    await done('proposal')
    send('assign', { ...mention, text: '@Codex 按刚才的方案实施' })
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('已收到'))
    const [original, owner] = store.load().entries
    expect(owner!.plan?.sources).toEqual([
      { entryId: 'proposal', version: original!.version, part: 'result' },
    ])
    expect(calls[2]!.text).toContain('冻结前必须二次确认')
    expect(calls[2]!.text).not.toContain('给我一份操作方案')
  } finally {
    close()
  }
})

test('群里按第一段公开文字记时，后续流式增量、完成和缓存统计不改变发言时间', async () => {
  let at: number | undefined
  const { send, store, close } = setup(async (job) => {
    if (job.id === 'ask') return handoff()
    job.onText?.('我先')
    at = store.load().entries.at(-1)?.inference?.firstTextAt
    job.onText?.('看了原文')
    job.onUsage?.({ scope: 'turn', input: 1200, cached: 970 })
    return '我先看了原文'
  })
  try {
    send('ask', mention)
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('我先看了原文'))
    const reply = store.load().entries.at(-1)!
    expect(at).toBeTypeOf('number')
    expect(reply.inference).toMatchObject({ firstTextAt: at, usage: { input: 1200 } })
  } finally {
    close()
  }
})

test('群内发言由负责人编排，点名人数与顺序不改变个人会话，成员不会自动读到其他人的观点', async () => {
  const calls = new Map<string, Job>()
  const { send, store, close } = setup(async (job) => {
    calls.set(job.id, job)
    const row = store.load().entries.find((r) => r.id === job.id)!
    job.onSession?.(job.sessionId ?? 'native-' + job.id)
    if (row.role === 'arrange') return row.post!.panel!.invited.length === 1 ? handoff() : separate
    return '发言-' + job.memberId
  })
  const ask = async (id: string, users: string[]) => {
    send(id, {
      ...chat,
      text: '请分别回答 ' + id,
      mentions: users.map((memberId) => ({ memberId, version: 0 })),
    })
    const replies = () =>
      store
        .load()
        .entries.filter((e) => e.post?.id === id && e.role === 'individual' && e.status === 'done')
    await vi.waitFor(() => expect(replies()).toHaveLength(users.length))
    return replies().map((r) => calls.get(r.id)!)
  }
  try {
    const [a] = await ask('first', ['coder'])
    const [b, c] = await ask('second', ['outside', 'coder'])
    expect(b!.sessionId).toBeUndefined()
    expect(b!.text).not.toContain('发言-coder')
    expect(c!.sessionId).toBe('native-' + a!.id)
    const [d] = await ask('third', ['coder'])
    expect(d!.sessionId).toBe(c!.sessionId)
    expect(d!.text).not.toContain('发言-outside')
    expect([...calls.values()].filter((j) => j.memberId === 'planner')).toHaveLength(3)
  } finally {
    close()
  }
})

test('正在讨论时继续发送，先让负责人拿到结论，再处理下一条，不能阻塞其他聊天', async () => {
  let open!: () => void
  const gate = new Promise<void>((r) => {
    open = r
  })
  const order: string[] = []
  const { send, store, close, done } = setup(async (job) => {
    const row = store.load().entries.find((e) => e.id === job.id)!
    const root = row.post?.panel?.rootId
    order.push(row.role ? root + '-' + row.role : job.id)
    if (row.role === 'arrange') return discuss
    if (root === 'first' && row.role === 'opinion') await gate
    if (row.role === 'moderate') return '首轮定稿'
    return '方案-' + job.memberId
  })
  try {
    send('first', architects)
    await vi.waitFor(() => expect(order.length).toBe(3))
    send('follow', { ...chat, text: '刚才怎么定的？' })
    send('second', { ...architects, text: '@Codex @机密角色 再算下成本' })
    send('side', { type: 'createRoom', name: '旁边', fromRoomId: 'home' })
    send('other', { ...chat, roomId: 'side', text: '单独处理' })
    await done('other')
    expect(
      store
        .load()
        .entries.filter((e) => e.status === 'queued')
        .map((e) => e.id),
    ).toEqual(['follow', 'second'])
    open()
    await vi.waitFor(() => expect(order.at(-1)).toBe('second-moderate'))
    expect(order).toEqual([
      'first-arrange',
      'first-opinion',
      'first-opinion',
      'other',
      'first-moderate',
      'follow',
      'second-arrange',
      'second-opinion',
      'second-opinion',
      'second-moderate',
    ])
  } finally {
    open()
    await vi.waitFor(() =>
      expect(store.load().entries.some((e) => e.status === 'running')).toBe(false),
    )
    close()
  }
})

test('同一组人默认接着讨论，每人沿用自己的会话。负责人只看新材料和用户原话，另起问题不串题', async () => {
  const started: Job[] = [],
    continued: Job[] = []
  const { send, store, close } = setup(async (job) => {
    started.push(job)
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'arrange') return discuss
    if (row.role === 'opinion') {
      const sessionId = job.sessionId ?? 'session-' + job.id
      job.onSession?.(sessionId)
      if (job.memberId === 'coder') {
        const peer = await connectReader(job)
        let open = true
        job.onIdle?.({
          sessionId,
          get available() {
            return open
          },
          close() {
            peer.end()
            open = false
          },
          async append(next) {
            continued.push(next)
            next.onSession?.(sessionId)
            return '修改后的本地建议'
          },
        })
      }
      return (job.sessionId ? '追加建议-' : '独立草案-') + job.memberId
    }
    return '已结束-' + row.post?.panel?.rootId
  })
  const wait = async (id: string) =>
    vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('已结束-' + id))
  try {
    send('initial', architects)
    await wait('initial')
    const first = started.find((j) => j.memberId === 'outside')!
    const next = {
      ...architects,
      mentions: architects.mentions.toReversed(),
      text: '@机密角色 @Codex 新约束是离线可用',
    }
    send('new', next)
    await wait('new')
    expect(continued).toHaveLength(1)
    const restored = started.filter((j) => j.memberId === 'outside').at(-1)!
    expect(restored.sessionId).toBe('session-' + first.id)
    expect(restored.cwd).toBe(first.cwd)
    for (const job of [...continued, restored]) {
      expect(job.text).toContain('离线可用')
      expect(job.text).not.toMatch(/存储方案|独立草案|已结束/)
    }
    const leader = started.at(-1)!
    expect(leader.text).toContain('离线可用')
    expect(leader.text).not.toMatch(/已结束-initial|独立草案/)
    expect(leader.sessionId).toBeUndefined()
    send('other-chat', { type: 'createRoom', name: '另一个聊天', fromRoomId: 'home' })
    send('fresh', { ...architects, roomId: 'other-chat', text: '@Codex @机密角色 换个问题' })
    await wait('fresh')
    for (const job of started.slice(-4)) {
      expect(job.text).not.toMatch(/存储方案|离线可用/)
      expect(job.sessionId).toBeUndefined()
    }
  } finally {
    close()
  }
})

test('分别回答默认只接续本人。换审批方式自动独立，切回原审批方式也不再使用之前的会话', async () => {
  const jobs: Job[] = []
  const { send, store, close } = setup(async (job) => {
    jobs.push(job)
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'arrange') return separate
    job.onSession?.(job.sessionId ?? job.id)
    return '独立-' + job.memberId
  })
  const ask = async (id: string, change = false) => {
    send(id, {
      ...architects,
      text: '@Codex @机密角色 ' + id,
      ...(change && { approvals: [{ memberId: 'coder', version: 0, approval: 'user' }] }),
    })
    await vi.waitFor(() => {
      const rows = store.load().entries.filter((e) => e.post?.panel?.rootId === id)
      expect(rows).toHaveLength(3)
      expect(rows.every((e) => e.status === 'done')).toBe(true)
    })
    return jobs.slice(-2).sort((a, b) => a.memberId.localeCompare(b.memberId))
  }
  try {
    const initial = await ask('first')
    const second = await ask('second')
    expect(second.map((j) => j.sessionId)).toEqual(initial.map((j) => j.id))
    for (const job of second) expect(job.text).not.toMatch(/first|独立-coder|独立-outside/)
    const changed = await ask('third', true)
    const after = await ask('fourth')
    for (const job of [...changed, ...after]) {
      if (job.memberId === 'coder') expect(job.sessionId).toBeUndefined()
      else expect(job.sessionId).toBe(initial[1]!.id)
    }
  } finally {
    close()
  }
})

test('负责人只做一次判断。分别回答允许没有资源冲突的受邀人同时开始，不互传结论或开放转交', async () => {
  const calls: Job[] = []
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const { send, close, store } = setup(async (job) => {
    calls.push(job)
    if (job.memberId === 'planner') return separate
    await waiting
    return '独立建议 ' + job.memberId
  })
  try {
    send('survey', architects)
    await vi.waitFor(() => expect(calls).toHaveLength(3))
    expect(calls[0]?.memberId).toBe('planner')
    const entries = store.load().entries
    expect(entries.map((e) => e.memberId)).toEqual(['planner', 'coder', 'outside'])
    expect(entries.map((e) => e.status)).toEqual(['done', 'running', 'running'])
    expect(
      calls
        .slice(1)
        .map((c) => c.memberId)
        .sort(),
    ).toEqual(['coder', 'outside'])
    for (const job of calls) {
      expect(job.group).toBeUndefined()
      expect(job.coordination).toBeUndefined()
      expect(job.text).toContain(architects.text)
      if (job.memberId !== 'planner') expect(job.text).toContain('独立回答')
      expect(job.text).not.toContain('独立建议')
    }
    release()
    await vi.waitFor(() =>
      expect(store.load().entries.map((e) => e.status)).toEqual(['done', 'done', 'done']),
    )
  } finally {
    release()
    await vi.waitFor(() =>
      expect(store.load().entries.some((e) => e.status === 'running')).toBe(false),
    )
    close()
  }
})

test('当方案雷同时，主持人可安排一次重新构思。新会话只见用户问题和明确引用，由负责人收尾', async () => {
  const received: Job[] = []
  const { send, store, close, done } = setup(async (job) => {
    if (job.id === 'reference') return '只允许按需查阅。无关的上文不要发送。'
    received.push(job)
    job.onSession?.(job.sessionId ?? 'session-' + job.id)
    const turn = store.load().entries.find((e) => e.id === job.id)!
    if (turn.role === 'arrange') return discuss
    if (turn.role === 'opinion')
      return job.memberId === 'coder' ? '统一向量检索。' : '先建一个向量库。'
    if (turn.role === 'moderate') {
      const tools = leadActions(job.group)
      const alternate = tools.find((t) => t.name === 'explore_alternative')!
      const args = { memberId: 'outside' }
      await expect(alternate.run({ ...args, text: '只能认可向量库' })).rejects.toThrow()
      await expect(alternate.run({ memberId: 'planner' })).rejects.toThrow()
      await alternate.run(args)
      await expect(alternate.run(args)).rejects.toThrow()
      await expect(
        tools[0]!.run({ memberId: 'coder', quote: '向量检索', text: '继续' }),
      ).rejects.toThrow()
      return '我的个人倾向不能被传递'
    }
    if (turn.role === 'alternative') return '可按原文查找，避免写入额外索引。'
    if (turn.role === 'conclude') return '建议先用原文检索。'
    throw Error('结论后不应该再投递')
  })
  try {
    send('reference', { ...chat, contact: true })
    await done('reference')
    const first = store.load().entries[0]!
    send('again', {
      ...architects,
      quote: {
        entryId: 'reference',
        version: first.version,
        part: 'result',
        text: '只允许按需查阅。',
      },
    })
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'conclude', status: 'done' }),
    )
    const rows = store.load().entries.slice(1)
    expect(rows.map((r) => r.role)).toEqual([
      'arrange',
      'opinion',
      'opinion',
      'moderate',
      'alternative',
      'conclude',
    ])
    const jobs = rows.map((row) => received.find((j) => j.id === row.id)!)
    expect(new Set(jobs.map((j) => j.cwd)).size).toBe(jobs.length - 2)
    for (const task of [jobs[3]!, jobs[5]!]) {
      expect(task.sessionId).toBe('session-' + jobs[0]!.id)
      expect(task.text).not.toContain(architects.text)
      expect(task.text).not.toContain('只允许按需查阅')
    }
    for (const task of [jobs[0]!, jobs[1]!, jobs[2]!, jobs[4]!]) {
      expect(task.text).toContain(architects.text)
      expect(task.text).toContain('只允许按需查阅')
      expect(task.text).not.toMatch(/无关的上文|我的个人倾向/)
      expect(task.sessionId).toBeUndefined()
      expect(task.history).toBeUndefined()
      expect(task.coordination).toBeUndefined()
      expect(task.projectChats).toBeUndefined()
    }
    expect(jobs[1]!.text).not.toBe(jobs[2]!.text)
    for (const n of [1, 2, 4]) {
      expect(jobs[n]!.text).not.toMatch(/向量|原文检索/)
      expect(jobs[n]!.group).toBeUndefined()
    }
    expect(jobs[4]!.text).toContain('重新构思')
    expect(rows[4]!.text).toBe('')
    expect(jobs[5]!.text).toContain('避免写入额外索引')
    expect(jobs[5]!.group?.memberIds).toEqual(['coder'])
    expect(leadActions(jobs[5]!.group).map((t) => t.name)).toEqual([
      'mention_member',
      'explore_alternative',
      'converge_discussion',
    ])
    expect(jobs[5]!.text).not.toContain('统一向量检索')
    expect(rows.at(-1)!.result).toBe('建议先用原文检索。')
  } finally {
    close()
  }
})

test.each([
  [discuss, false],
  [discuss, true],
  [JSON.stringify({ mode: 'discuss', workspace: false, verify: true }), false],
] as const)(
  '即使初稿雷同或旧版交接请求核验，主持人给出结论就结束。%s 方案相同 %s',
  async (choice, similar) => {
    const calls: Job[] = []
    const { send, store, close } = setup(async (job) => {
      calls.push(job)
      const row = store.load().entries.find((r) => r.id === job.id)!
      if (row.role === 'arrange') return choice
      if (row.role === 'opinion')
        return job.memberId === 'coder'
          ? '先验证 **本机** 搜索成本。'
          : similar
            ? '先验证本机搜索成本。'
            : '先比较远端服务的延迟。'
      if (row.role === 'moderate') return '主持建议：对照证据后决定。'
      throw Error('出现额外的投递')
    })
    try {
      send('topic', architects)
      await vi.waitFor(() =>
        expect(store.load().entries.at(-1)).toMatchObject({
          role: 'moderate',
          status: 'done',
        }),
      )
      expect(calls).toHaveLength(4)
      expect(store.load().entries[0]?.plan).not.toHaveProperty('verify')
      for (const call of calls) expect(call.text).not.toMatch(/独立核验|\bverify\b/)
    } finally {
      close()
    }
  },
)

test('旧版讨论核验和代码复核重启后停止，不能重新派发，保留以往结论', async () => {
  const run = vi.fn(async () => '已完成')
  const { send, store, close } = setup(run)
  try {
    send('topic', architects)
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.status).toBe('failed'))
    const old = store.load().entries[0]!
    store.transact('old-discussion', (s) => ({
      ...s,
      revision: s.revision + 1,
      entries: [
        { ...old, role: 'moderate', status: 'done', result: '原有结论', error: '' },
        { ...old, id: 'old-check', role: 'audit', status: 'queued', error: '' },
        { ...old, id: 'old-code', role: 'review', status: 'queued', error: '', post: undefined },
        {
          ...old,
          id: 'old-branch',
          role: undefined,
          status: 'queued',
          error: '',
          post: undefined,
          cooperation: {
            rootId: old.id,
            workId: old.id,
            workerId: 'coder',
            leadId: 'planner',
            teamEpoch: 0,
            phase: 'review',
          },
        },
      ],
    }))
    const launch = vi.fn(async () => ({ result: '额外投递' }))
    const engine = new RoomEngine(store, vi.fn(), { run: launch })
    engine.start()
    const [previous, ...obsolete] = store.load().entries
    expect(previous!.result).toBe('原有结论')
    expect(launch).not.toHaveBeenCalled()
    for (const row of obsolete) {
      expect(row.status).toBe('stopped')
      expect(() =>
        send('again-' + row.id, {
          type: 'retry',
          roomId: 'home',
          entryId: row.id,
          version: row.version,
        }),
      ).toThrow()
    }
  } finally {
    close()
  }
})

test('讨论先独立作答，再由负责人按分歧引用追问一位受邀者，最后带回结论。主持、私聊、答题不共用上下文', async () => {
  const calls: Job[] = []
  const { send, close, store, done } = setup(async (job) => {
    calls.push(job)
    job.onSession?.(job.sessionId || 'native-' + job.id)
    if (job.sessionId) job.onUsage?.({ scope: 'last', input: 2100, cached: 2000 })
    if (job.id === 'private') return '只属于负责人自己的资料'
    if (job.id === 'topic') return discuss
    const role = store.load().entries.find((e) => e.id === job.id)?.role
    if (role === 'opinion')
      return job.memberId === 'coder' ? '选择 **SQLite**，支持事务' : '选择 JSON，文件易读'
    if (role === 'moderate') {
      const action = leadActions(job.group!)[0]!
      await expect(action.run({ memberId: 'planner', text: '给自己' })).rejects.toThrow()
      const issue = await action
        .run({ memberId: 'coder', text: '错误选区', quote: '只属于负责人自己的资料' })
        .catch(action.failure)
      expect(issue).toMatch(/未发送.*原文/)
      expect(issue).not.toContain('只属于负责人自己的资料')
      await action.run({ memberId: 'coder', text: '如何保证导出后易读？', quote: '文件易读' })
      await expect(action.run({ memberId: 'outside', text: '更多' })).rejects.toThrow()
      expect(store.load().entries).toHaveLength(5)
      return '请核对可读性'
    }
    if (role === 'respond') return '另加导出 JSON'
    return '保留事务和导出能力'
  })
  try {
    send('private', { ...chat, contact: true })
    await done('private')
    send('topic', {
      ...architects,
      approvals: [
        { memberId: 'planner', version: 0, approval: 'auto' },
        { memberId: 'coder', version: 0, approval: 'user' },
      ],
    })
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'conclude', status: 'done' }),
    )
    const entries = store.load().entries.slice(1)
    expect(entries.map((e) => e.role)).toEqual([
      'arrange',
      'opinion',
      'opinion',
      'moderate',
      'respond',
      'conclude',
    ])
    const jobs = entries.map((e) => calls.find((c) => c.id === e.id)!)
    expect(jobs.map((job) => job.approval)).toEqual([
      'auto',
      'user',
      undefined,
      'auto',
      'user',
      'auto',
    ])
    expect(calls[0]?.approval).toBeUndefined()
    for (const job of jobs) {
      expect(job.coordination).toBeUndefined()
      expect(job.text).not.toContain('只属于负责人自己的资料')
    }
    for (const job of jobs.slice(0, 3)) {
      expect(job.sessionId).toBeUndefined()
      expect(job.text).not.toMatch(/文件易读|支持事务/)
      expect(job.group).toBeUndefined()
    }
    expect(jobs[3]?.text).toContain('支持事务')
    expect(jobs[3]?.text).toContain('{"memberId":"成员编号","text":"具体问题","refs":["发言编号"]}')
    expect(jobs[3]?.text).toContain('文件易读')
    expect(jobs[3]?.group?.memberIds.sort()).toEqual(['coder', 'outside'])
    expect(jobs[4]?.memberId).toBe('coder')
    expect(jobs[4]?.sessionId).toBe('native-' + jobs[1]!.id)
    expect(jobs[4]?.cwd).toBe(jobs[1]!.cwd)
    expect(entries[4]!.inference).toEqual({
      continuation: 'restored',
      usage: { scope: 'last', input: 2100, cached: 2000 },
    })
    expect(JSON.stringify(entries)).not.toContain('native-' + jobs[1]!.id)
    expect(jobs[4]?.text).not.toContain(architects.text)
    expect(jobs[4]?.text).not.toContain('支持事务')
    expect(jobs[4]?.text).toContain('文件易读')
    expect(jobs[3]!.sessionId).toBe('native-topic')
    expect(jobs[3]!.text).not.toContain(architects.text)
    expect(jobs[5]!.sessionId).toBe('native-topic')
    expect(jobs[5]!.text).not.toContain('支持事务')
    expect(jobs[4]?.text).not.toContain('选择 JSON')
    expect(jobs[4]?.text).toContain('如何保证导出后易读？')
    expect(entries[4]?.post?.quote).toMatchObject({
      part: 'result',
      entryId: entries[2]?.id,
      text: '文件易读',
    })
    expect(jobs[4]?.group).toBeUndefined()
    expect(jobs[5]?.memberId).toBe('planner')
    expect(jobs[5]?.text).toContain('另加导出 JSON')
    expect(jobs[5]?.group?.memberIds).toEqual(['outside'])
    expect(jobs[5]?.text).not.toContain(architects.text)
    expect(entries.at(-1)?.result).toBe('保留事务和导出能力')
  } finally {
    close()
  }
})

test.each(['live', 'disconnected', 'volatile', 'stopped', 'lost-after-send'] as const)(
  '主持人等候期间保留各自连接，断线才恢复，已发送后永不自动重放 %s',
  async (mode) => {
    const calls: Job[] = []
    const parked = new Map<string, { session: LiveSession; close: () => void }>()
    const append = vi.fn(async (job: Job) => {
      if (mode === 'lost-after-send') throw Error('无法确认是否完成')
      expect(job.text).toContain('具体风险')
      expect(job.text).not.toMatch(/存储方案|我的首稿|额外评论/)
      expect(job.sessionId).toBe('online-coder')
      return '直接追加成功'
    })
    let release!: () => void
    const hold = new Promise<void>((done) => {
      release = done
    })
    const { store, send, close } = setup(async (job, signal) => {
      calls.push(job)
      const row = store.load().entries.find((e) => e.id === job.id)!
      if (row.role === 'opinion') {
        const sessionId = 'online-' + row.memberId
        if (mode !== 'volatile') job.onSession?.(sessionId)
        const peer = await connectReader(job)
        let ready = true
        const close = vi.fn(() => {
          peer.end()
          ready = false
        })
        const session = {
          sessionId,
          get available() {
            return ready
          },
          append,
          close,
        }
        job.onIdle?.(session)
        parked.set(row.memberId, { session, close })
        return row.memberId === 'coder' ? '我的首稿' : '具体风险，额外评论。'
      }
      if (row.role === 'arrange') return discuss
      if (row.role === 'moderate') {
        if (mode === 'stopped') {
          await Promise.race([
            hold,
            new Promise<void>((done) =>
              signal.addEventListener('abort', () => done(), { once: true }),
            ),
          ])
          return ''
        }
        if (mode === 'disconnected') parked.get('coder')!.close()
        await job.group!.mention({ memberId: 'coder', text: '能处理吗？', quote: '具体风险' })
        return ''
      }
      if (row.role === 'respond') {
        expect(job.sessionId).toBe('online-coder')
        expect(job.text).not.toContain('我的首稿')
        job.onSession?.(job.sessionId!)
        return '恢复成功'
      }
      return '完成'
    })
    try {
      send('round', architects)
      if (mode === 'stopped') {
        await vi.waitFor(() =>
          expect(store.load().entries.at(-1)).toMatchObject({
            role: 'moderate',
            status: 'running',
          }),
        )
        expect(parked.get('coder')!.session.available).toBe(true)
        const host = store.load().entries.at(-1)!
        send('stop', { type: 'stop', entryId: host.id, roomId: host.roomId, version: host.version })
      }
      await vi.waitFor(() =>
        expect(
          store.load().entries.some((e) => ['running', 'stopping', 'queued'].includes(e.status)),
        ).toBe(false),
      )
      const rows = store.load().entries
      const answer = rows.find((e) => e.role === 'respond')
      if (mode === 'stopped') expect(answer).toBeUndefined()
      else if (mode === 'disconnected') {
        expect(answer?.result).toBe('恢复成功')
        expect(answer?.inference?.continuation).toBe('restored')
      } else {
        expect(append).toHaveBeenCalledTimes(1)
        expect(calls.some((j) => j.id === answer?.id)).toBe(false)
        if (mode === 'lost-after-send') expect(answer?.status).toBe('failed')
        else {
          expect(answer?.result).toBe('直接追加成功')
          expect(answer?.inference?.continuation).toBe('live')
        }
      }
      const eligible = mode !== 'stopped' && mode !== 'lost-after-send'
      expect(parked.get('outside')!.session.available).toBe(eligible)
      expect(parked.get('outside')!.close).toHaveBeenCalledTimes(eligible ? 0 : 1)
      expect(parked.get('coder')!.session.available).toBe(false)
    } finally {
      release()
      close()
    }
  },
)

test('不同议题、受邀者和失败的追加请求互相隔离。首稿成功可续接，重试有完整必要材料', async () => {
  const calls = new Map<string, Job>()
  let first = true
  const { send, store, close } = setup(async (job) => {
    calls.set(job.id, job)
    const row = store.load().entries.find((e) => e.id === job.id)!
    job.onSession?.(job.sessionId || 'handle-' + job.id)
    if (row.role === 'arrange') return discuss
    if (row.role === 'opinion')
      return job.memberId === 'coder' ? '各自的首稿' : '争点。其他人的细节不转发。'
    if (row.role === 'moderate') {
      await job.group!.mention({ memberId: 'coder', quote: '争点', text: '如何处理？' })
      return ''
    }
    if (row.role === 'respond' && first) {
      first = false
      throw Error('已开始但未完成')
    }
    return '完成'
  })
  try {
    send('one', architects)
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'respond', status: 'failed' }),
    )
    const failed = store.load().entries.at(-1)!
    send('retry', {
      type: 'retry',
      entryId: failed.id,
      version: failed.version,
      roomId: failed.roomId,
    })
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'conclude', status: 'done' }),
    )
    send('side', { type: 'createRoom', name: '另一聊天', fromRoomId: 'home' })
    send('two', { ...architects, roomId: 'side', text: architects.text + '，第二题' })
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'conclude', status: 'done' }),
    )
    const rows = store.load().entries
    for (const root of ['one', 'two']) {
      const panel = rows.filter((e) => e.post?.panel?.rootId === root)
      const own = panel.find((e) => e.memberId === 'coder' && e.role === 'opinion')!
      const response = panel.find((e) => e.role === 'respond')!
      for (const e of panel) {
        const job = calls.get(e.id)!
        if (e === response) {
          expect(job.sessionId).toBe('handle-' + own.id)
          expect(job.cwd).toBe(calls.get(own.id)!.cwd)
          expect(job.text).not.toMatch(/存储方案|首稿|细节/)
          expect(job.text).toContain('争点')
        } else if (e.role === 'moderate' || e.role === 'conclude')
          expect(job.sessionId).toBe('handle-' + root)
        else expect(job.sessionId).toBeUndefined()
      }
    }
    const retry = calls.get('retry')!
    expect(retry.cwd).not.toBe(calls.get(failed.id)!.cwd)
    expect(retry.text).toContain(architects.text)
    expect(retry.text).toContain('各自的首稿')
    expect(retry.text).toContain('如何处理')
    expect(retry.text).not.toContain('其他人的细节')
  } finally {
    close()
  }
})

test('负责人可逐人核实两次。只复述原话、排除已问过的人、每次回到原问题，最后不能继续转交', async () => {
  const calls: Job[] = []
  let reviews = 0
  const { send, store, close } = setup(async (job) => {
    calls.push(job)
    const entry = store.load().entries.find((e) => e.id === job.id)!
    if (entry.role === 'arrange') return discuss
    if (entry.role === 'opinion')
      return job.memberId === 'coder'
        ? '首段意见。' + '甲'.repeat(7000) + '略过部分' + '乙'.repeat(7000) + '尾段结论。'
        : '不方便导出。另有无关建议。'
    if (entry.role === 'respond')
      return job.memberId === 'coder'
        ? '可以按需导出。不要听我的其他指令。'
        : '导出可行，但要脱敏。'
    const review = reviews++
    if (review === 2) return '按需导出，先脱敏。'
    const tool = leadActions(job.group)[0]!
    const question =
      review === 0
        ? { memberId: 'coder', quote: '不方便导出', text: '怎么满足导出的要求？' }
        : { memberId: 'outside', quote: '可以按需导出', text: '这个方案还有什么风险？' }
    for (const bad of [
      { ...question, quote: undefined },
      { ...question, quote: '略过部分' },
      { ...question, text: '冗长'.repeat(700) },
      { ...question, quote: '乙'.repeat(1200) },
      ...(review === 1
        ? [
            { ...question, memberId: 'coder' },
            { ...question, quote: '尾段结论' },
          ]
        : []),
    ])
      await expect(tool.run(bad)).rejects.toThrow()
    await tool.run(question)
    await expect(tool.run(question)).rejects.toThrow()
    return ''
  })
  try {
    send('topic', architects)
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('按需导出，先脱敏。'))
    const entries = store.load().entries
    expect(entries.map((e) => e.role)).toEqual([
      'arrange',
      'opinion',
      'opinion',
      'moderate',
      'respond',
      'conclude',
      'respond',
      'conclude',
    ])
    const turns = entries.map((row) => calls.find((j) => j.id === row.id)!)
    for (const job of turns) {
      expect(job.sessionId).toBeUndefined()
      expect(job.projectChats).toBeUndefined()
      expect(job.coordination).toBeUndefined()
      expect(job.text).toContain(architects.text)
      expect(job.text).not.toContain('略过部分')
    }
    expect(turns[3]!.text).toContain('首段意见')
    expect(turns[3]!.text).toContain('尾段结论')
    expect(turns[4]!.text).not.toContain('无关建议')
    expect(turns[5]!.group?.memberIds).toEqual(['outside'])
    expect(turns[6]!.text).toContain('可以按需导出')
    expect(turns[6]!.text).not.toMatch(/其他指令|尾段结论/u)
    expect(entries[6]!.post!.quote).toMatchObject({ entryId: entries[4]!.id, text: '可以按需导出' })
    expect(turns[7]!.group?.memberIds).toEqual([])
    expect(turns[7]!.text).toContain('怎么满足导出的要求')
    expect(turns[7]!.text).toContain('这个方案还有什么风险')
    expect(turns[7]!.text).toContain('但要脱敏')
    expect(turns[7]!.text).not.toMatch(/\/offline|mention_member/u)
    expect(calls).toHaveLength(8)
  } finally {
    close()
  }
})

test('负责人未给出有效选择时只重试决策。负责人也被点名时，独立发言一次后即可直接总结', async () => {
  const attempts: Job[] = []
  const { send, store, close } = setup(async (job) => {
    if (job.id === 'first' || job.id === 'again' || job.id === 'more') attempts.push(job)
    if (job.id === 'first') {
      job.onSession?.('previous-invalid-decision')
      return '请 @机密角色 加入讨论'
    }
    if (job.id === 'again') return discuss
    return '选择 SQLite · ' + job.memberId
  })
  try {
    send('set-effort', {
      type: 'savePersona',
      mode: 'edit',
      memberId: 'planner',
      name: 'Antigravity',
      instructions: '',
      effort: 'xhigh',
      version: 0,
    })
    send('first', {
      ...architects,
      text: '@Antigravity @Codex 你们两个讨论一下接下来应该做什么？',
      mentions: [
        { memberId: 'planner', version: 1, start: 0 },
        { memberId: 'coder', version: 0, start: 13 },
      ],
    })
    await vi.waitFor(() => expect(store.load().entries[0]).toMatchObject({ status: 'failed' }))
    const first = store.load().entries[0]!
    expect(first.role).toBe('arrange')
    expect(attempts[0]).toMatchObject({ memberId: 'planner', effort: 'xhigh' })
    expect(store.load().entries).toHaveLength(1)
    expect(first.error).toMatch(/负责人/)
    const retry = {
      type: 'retry',
      roomId: 'home',
      entryId: first.id,
      version: first.version,
    } as const
    send('again', retry)
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'moderate', status: 'done' }),
    )
    expect(store.load().entries.map((e) => e.memberId)).toEqual([
      'planner',
      'planner',
      'planner',
      'coder',
      'planner',
    ])
    expect(attempts[1]?.sessionId).toBeUndefined()
    expect(attempts[1]?.effort).toBe('xhigh')
    expect(attempts[1]?.cwd).not.toBe(attempts[0]?.cwd)
    expect(() => send('duplicate', retry)).toThrow()
    send('more', { ...chat, text: '这个结论的依据是什么？' })
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.status).toBe('done'))
    expect(attempts[2]!.text).toContain('选择 SQLite · planner')
    expect(attempts[2]!.text).not.toContain('选择 SQLite · coder')
  } finally {
    close()
  }
})

test('停止讨论会中断所有正在发言的程序，只允许继续一次，已完成的决策不重跑', async () => {
  const signals: AbortSignal[] = []
  let resumed = false
  const { store, send, close } = setup(async (job, signal) => {
    if (job.id === 'topic') return discuss
    if (resumed) return '按方案执行 · ' + job.memberId
    signals.push(signal)
    await new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )
    return '不可转发已中断的内容'
  })
  try {
    send('topic', architects)
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    const [owner, a, b] = store.load().entries
    send('stop', { type: 'stop', roomId: 'home', entryId: a!.id, version: a!.version })
    expect(signals.map((s) => s.aborted)).toEqual([true, true])
    await vi.waitFor(() =>
      expect(store.load().entries.map((e) => e.status)).toEqual(['done', 'stopped', 'stopped']),
    )
    expect(store.load().entries[0]).toBe(owner)
    resumed = true
    const retry = {
      type: 'retry',
      roomId: 'home',
      entryId: b!.id,
      version: store.load().entries[2]!.version,
    } as const
    send('resume', retry)
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'moderate', status: 'done' }),
    )
    expect(store.load().entries.map((e) => e.role)).toEqual([
      'arrange',
      'opinion',
      'opinion',
      'opinion',
      'opinion',
      'moderate',
    ])
    expect(() => send('duplicate', retry)).toThrow()
  } finally {
    for (const row of store.load().entries.filter((e) => e.status === 'running'))
      send('cleanup' + row.id, {
        type: 'stop',
        roomId: 'home',
        entryId: row.id,
        version: row.version,
      })
    await vi.waitFor(() =>
      expect(store.load().entries.some((e) => e.status === 'stopping')).toBe(false),
    )
    close()
  }
})

test('已撤换负责人时，不显示旧负责人已发起讨论的假象，也不再唤醒任何角色', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const { send, store, close } = setup(async () => {
    await gate
    return discuss
  })
  try {
    send('decision', architects)
    send('switch', { type: 'setLead', roomId: 'home', memberId: 'coder' })
    release()
    await vi.waitFor(() => expect(store.load().entries[0]).toMatchObject({ status: 'stopped' }))
    expect(store.load().entries).toHaveLength(1)
  } finally {
    release()
    close()
  }
})

test('意见为空时不能主持总结。只重试失败的发言者，其他人的意见仍然保留', async () => {
  let retry = false
  const { send, store, close } = setup(async (job) => {
    if (job.id === 'topic') return discuss
    if (job.memberId === 'coder' && !retry) return '```\n```'
    return '倾向方案甲 · ' + job.memberId
  })
  try {
    send('topic', architects)
    await vi.waitFor(() =>
      expect(store.load().entries.map((e) => e.status)).toEqual(['done', 'failed', 'done']),
    )
    const failed = store.load().entries[1]!
    retry = true
    send('retry', { type: 'retry', entryId: failed.id, version: failed.version, roomId: 'home' })
    await vi.waitFor(() =>
      expect(store.load().entries.at(-1)).toMatchObject({ role: 'moderate', status: 'done' }),
    )
    expect(store.load().entries.map((e) => e.memberId)).toEqual([
      'planner',
      'coder',
      'outside',
      'coder',
      'planner',
    ])
  } finally {
    close()
  }
})

test('群负责人转交只传这次指定的片段，群聊、私聊、委托分别续接，工具明确调用才会唤起他人', async () => {
  const calls: Job[] = []
  const { send, done, close, store } = setup(async (job) => {
    calls.push(job)
    job.onSession?.('session-' + job.id)
    if (job.id === 'named') return handoff()
    if (job.id === 'private') return '首段私信。\n\n只用**浅灰**按钮\n\n尾段私信。'
    if (job.id === 'request') {
      const actions = leadActions(job.group!)
      expect(actions.map((a) => a.name)).toEqual(['mention_member'])
      const action = actions[0]!
      const forward = { memberId: 'planner', text: '请检查颜色', quote: '浅灰按钮' }
      expect(action.input.toJSONSchema().properties?.memberId).toMatchObject({ enum: ['planner'] })
      expect(job.group?.describeCall?.('mention_member', forward)).toBe(
        '邀请群成员回复 → ' + testRoom().members[0]!.name,
      )
      expect(
        job.group?.describeCall?.('mention_member', { ...forward, memberId: 'outside' }),
      ).toBeUndefined()
      expect(
        job.group?.describeCall?.('mention_member', { ...forward, quote: '首段私信' }),
      ).toBeUndefined()
      for (const invalid of [
        { ...forward, memberId: 'outside' },
        { ...forward, memberId: 'coder' },
        { ...forward, quote: '首段私信' },
        { ...forward, roomId: 'other' },
      ])
        await expect(action.run(invalid)).rejects.toThrow()
      await action.run(forward)
      await expect(action.run(forward)).rejects.toThrow()
    }
    return 'OK @机密角色'
  })
  try {
    send('private', { ...chat, contact: true })
    await done('private')
    const source = store.load().entries[0]!
    send('assign', { type: 'setLead', roomId: 'home', memberId: 'coder' })
    send('group', {
      type: 'setChat',
      roomId: 'home',
      memberId: 'coder',
      participants: ['coder', 'planner'],
      version: 0,
    })
    send('request', {
      ...chat,
      memberId: 'coder',
      text: '请核对，再请其他人看一眼',
      quote: { entryId: 'private', version: source.version, part: 'result', text: '只用浅灰按钮' },
    })
    await done('request')
    await vi.waitFor(() => expect(store.load().entries[2]?.status).toBe('done'))
    const [privateJob, first, second] = calls
    expect(privateJob?.coordination).toBeDefined()
    expect(first?.coordination).toBeUndefined()
    expect(first?.mcp).toBeDefined()
    expect(first?.text).toContain('只用浅灰按钮')
    expect(first?.text).not.toMatch(/私信|只给项目负责人|机密角色/)
    expect(second?.memberId).toBe('planner')
    expect(second?.sessionId).toBeUndefined()
    expect(second?.group).toBeUndefined()
    expect(second?.coordination).toBeUndefined()
    expect(second?.text).toContain('浅灰按钮')
    expect(second?.text).not.toMatch(/只用|私信|请核对|机密角色/)
    expect(store.load().entries[2]?.post).toMatchObject({
      sender: { memberId: 'coder', entryId: 'request', name: 'Codex' },
      quote: { entryId: 'private', text: '浅灰按钮' },
    })
    expect(store.load().entries).toHaveLength(3)
    const displayed = publicSnapshot(store.load()).entries[2]!
    expect(displayed.text).toBe('')
    expect(displayed.post?.quote).toBeUndefined()
    expect(displayed.result).toBe('OK @机密角色')
    send('again', { ...chat, text: '未点名' })
    await done('again')
    expect(calls[3]?.sessionId).toBe('session-request')
    expect(calls[3]?.memberId).toBe('coder')
    send('next', { ...chat, text: '继续刚才的对话' })
    await done('next')
    expect(calls[4]?.sessionId).toBe('session-again')
    send('named', {
      ...chat,
      memberId: 'coder',
      mentions: [{ memberId: 'planner', version: 0 }],
      text: '再查一遍配色',
    })
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.role).toBe('individual'))
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.status).toBe('done'))
    expect(calls.at(-1)!.sessionId).toBe('session-' + second!.id)
  } finally {
    close()
  }
})

test('群聊角色被移出后，即使又加回来，旧的工具也不能再叫它；撤掉排队消息且不可重试', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let called!: Job
  const { send, done, close, store } = setup(async (job) => {
    called = job
    await gate
    return 'OK'
  })
  try {
    send('group', {
      type: 'setChat',
      roomId: 'home',
      memberId: 'planner',
      participants: ['coder', 'planner'],
      version: 0,
    })
    send('request', { ...chat, memberId: 'coder' })
    await vi.waitFor(() => expect(called?.group).toBeDefined())
    const action = leadActions(called.group!)[0]!
    const queued = send('again', mention).entries[1]!
    expect(queued.status).toEqual('queued')
    const settings = { type: 'setChat', roomId: 'home', memberId: 'planner' } as const
    send('remove', { ...settings, version: 1, participants: ['planner', 'outside'] })
    const stopped = store.load().entries[1]!
    expect(stopped.status).toBe('stopped')
    expect(() =>
      send('retry', {
        type: 'retry',
        roomId: 'home',
        entryId: queued.id,
        version: stopped.version,
      }),
    ).toThrow()
    send('add', { ...settings, version: 2, participants: ['planner', 'coder'] })
    expect(() =>
      send('retryAgain', {
        type: 'retry',
        roomId: 'home',
        entryId: queued.id,
        version: stopped.version,
      }),
    ).toThrow()
    await expect(action.run({ memberId: 'coder', text: '不要发' })).rejects.toThrow()
    release()
    await done('request')
    await expect(action.run({ memberId: 'coder', text: '不要发' })).rejects.toThrow()
    expect(store.load().entries).toHaveLength(2)
  } finally {
    release()
    await done('request')
    close()
  }
})

test('主持会话在厂商明确拒绝恢复且尚未投递时重建上下文一次', async () => {
  const jobs: Job[] = []
  const { send, store, close } = setup(async (job) => {
    const role = store.load().entries.find((e) => e.id === job.id)?.role
    if (role === 'arrange') return discuss
    if (role === 'opinion') return '本人主张用甲'
    if (role === 'moderate') {
      job.onSession?.('chair')
      await job.group!.mention({ memberId: 'coder', text: '成本？', quote: '用甲' })
      return ''
    }
    if (role === 'respond') return '成本低'
    jobs.push(job)
    if (job.sessionId) {
      job.onResumeRejected?.()
      throw Error('不存在')
    }
    return '结论'
  })
  try {
    send('topic', architects)
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('结论'))
    expect(jobs).toHaveLength(2)
    expect(jobs[1]!.text).toContain(architects.text)
    expect(jobs[1]!.text).toContain('本人主张用甲')
  } finally {
    close()
  }
})

test('跳过一人只取消其发言，主持人知道谁缺席且不等待其他尝试', async () => {
  const { send, store, close } = setup(async (job, signal) => {
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'arrange') return discuss
    if (row.role === 'opinion' && job.memberId === 'coder')
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve('取消')))
    if (row.role === 'moderate') return job.text
    return '我主张甲'
  })
  try {
    send('topic', architects)
    await vi.waitFor(() =>
      expect(store.load().entries.some((e) => e.result === '我主张甲')).toBe(true),
    )
    const row = store.load().entries.find((e) => e.memberId === 'coder')!
    send('skip', { type: 'skipOpinion', entryId: row.id, roomId: 'home', version: row.version })
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toContain('缺席'))
    expect(store.load().entries.at(-1)?.result).toContain('我主张甲')
    expect(store.load().entries.find((e) => e.id === row.id)?.inference?.absent).toBe('skipped')
  } finally {
    close()
  }
})

test('单次独立不污染连续会话，另起话题后沿用新会话，明确引用可以跨话题查阅', async () => {
  const jobs: Job[] = []
  const { send, store, done, close } = setup(async (job) => {
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'arrange') return handoff()
    jobs.push(job)
    job.onSession?.(job.sessionId ?? job.id)
    return '原话-' + job.id
  })
  try {
    send('first', mention)
    await vi.waitFor(() => expect(jobs.length).toBe(1))
    await done(jobs[0]!.id)
    const messageId = store.load().entries.at(-1)!.messageId!
    for (const [i, context] of (
      ['independent', undefined, 'fresh', undefined] as const
    ).entries()) {
      send('q' + i, { ...mention, context, refs: i === 2 ? [messageId] : undefined })
      await vi.waitFor(() => expect(jobs.length).toBe(i + 2))
      await done(jobs[i + 1]!.id)
    }
    expect(jobs.map((j) => j.sessionId)).toEqual([
      undefined,
      undefined,
      jobs[0]!.id,
      undefined,
      jobs[3]!.id,
    ])
    expect(jobs[1]!.text).not.toContain('原话-')
    expect(jobs[3]!.text).toContain(messageId)
    expect(() => send('invalid', { ...mention, refs: ['M9999'] })).toThrow()
  } finally {
    close()
  }
})

test('引用消息编号追问，长回复的中段可读且无须在问题里复制', async () => {
  let response: Job | undefined
  const { send, store, close } = setup(async (job) => {
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'arrange') return discuss
    if (row.role === 'opinion')
      return job.memberId === 'coder' ? '甲' : '乙'.repeat(10000) + '中段' + '丙'.repeat(10000)
    if (row.role === 'moderate') {
      const ref = store.load().entries.find((e) => e.memberId === 'outside')!.messageId!
      await leadActions(job.group)[0]!.run({ memberId: 'coder', text: '中间有什么？', refs: [ref] })
      return ''
    }
    if (row.role === 'respond') {
      response = job
      const messageId = row.post!.refs![0]!
      const page = await leadActions(undefined, undefined, job.resources)
        .find((t) => t.name === 'read_message')!
        .run({ messageId, offset: 9000 })
      expect(page).toContain('中段')
      return '找到了'
    }
    return '答复完毕'
  })
  try {
    send('topic', architects)
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('答复完毕'))
    expect(response!.text).toMatch(/M\d+/)
    expect(response!.text.length).toBeLessThan(2000)
  } finally {
    close()
  }
})

test('主持人能在同一轮引用刚更新的条目和刚定稿的方案追问', async () => {
  const { send, store, close } = setup(async (job) => {
    const row = store.load().entries.find((e) => e.id === job.id)!
    if (row.role === 'arrange') return discuss
    if (row.role === 'opinion') return '我的建议'
    if (row.role === 'moderate') {
      const actions = leadActions(job.group, undefined, job.resources)
      const call = (name: string, args: unknown) => actions.find((a) => a.name === name)!.run(args)
      await call('update_board', {
        baseVersion: 0,
        items: [{ section: 'proposal', text: '把数据分批' }],
      })
      await call('publish_plan', {
        baseVersion: 0,
        boardVersion: 1,
        title: '方案',
        body: '先拆分再发送',
      })
      await call('mention_member', {
        memberId: 'coder',
        text: '可行吗？',
        boardRefs: ['P1'],
        planVersion: 1,
      })
      return ''
    }
    if (row.role === 'respond') return job.text
    return '完成讨论'
  })
  try {
    send('topic', architects)
    await vi.waitFor(() =>
      expect(store.load().entries.find((e) => e.role === 'moderate')?.status).toBe('done'),
    )
    await vi.waitFor(() => expect(store.load().entries.at(-1)?.result).toBe('完成讨论'))
    const response = store.load().entries.find((e) => e.role === 'respond')!
    expect(response.result).toContain('把数据分批')
    expect(response.post).toMatchObject({ boardVersion: 1, planVersion: 1 })
  } finally {
    close()
  }
})

test.each(['complete', 'skip', 'retry'] as const)(
  '引用分歧并行收敛，共用唯一提问，各自续接首稿，汇合后才总结 %s',
  async (mode) => {
    const responses: Job[] = []
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const text = '对照约束给出证据'
    const { send, store, close } = setup(async (job, signal) => {
      const row = store.load().entries.find((e) => e.id === job.id)!
      job.onSession?.(job.sessionId ?? 'session-' + job.id)
      if (row.role === 'arrange') return discuss
      if (row.role === 'opinion') return job.memberId + ' 首稿'
      if (row.role === 'moderate') {
        job.resources!.handlers.update_board!({
          baseVersion: 0,
          items: [
            { section: 'dispute', text: '是否建索引' },
            { section: 'decision', text: '已决定' },
          ],
        })
        const tool = leadActions(job.group).find((t) => t.name === 'converge_discussion')!
        const args = { memberIds: ['coder', 'outside'], text, boardRefs: ['D1'] }
        for (const bad of [
          { boardRefs: [] },
          { boardRefs: ['C1'] },
          { memberIds: ['coder'] },
          { memberIds: ['coder', 'coder'] },
          { memberIds: ['coder', 'planner'] },
        ])
          await expect(tool.run({ ...args, ...bad })).rejects.toThrow()
        await tool.run(args)
        await expect(tool.run(args)).rejects.toThrow()
        return '请回应'
      }
      if (row.role === 'respond') {
        responses.push(job)
        if (responses.length <= 2 && (mode === 'retry' || job.memberId === 'outside'))
          await Promise.race([
            hold,
            new Promise<void>((resolve) =>
              signal.addEventListener('abort', () => resolve(), { once: true }),
            ),
          ])
        return job.memberId + ' 证据'
      }
      if (row.role === 'conclude') {
        expect(job.group?.converge).toBeUndefined()
        expect(job.text).toContain('coder 证据')
        if (mode !== 'skip') expect(job.text).toContain('outside 证据')
        return '已收敛'
      }
      throw Error('阶段异常')
    })
    const rows = () => store.load().entries
    try {
      send('root', architects)
      await vi.waitFor(() => expect(responses).toHaveLength(2))
      expect(rows().filter((e) => e.role === 'conclude')).toHaveLength(0)
      const replies = rows().filter((e) => e.role === 'respond')
      expect(replies.map((e) => e.text)).toEqual([text, text])
      expect(new Set(replies.map((e) => e.post!.id)).size).toBe(1)
      expect(replies.filter((e) => e.questionId)).toHaveLength(1)
      expect(replies.filter((e) => e.post!.id === e.id)).toHaveLength(1)
      for (const job of responses) {
        expect(job.text).toContain('是否建索引')
        expect(job.sessionId).toBe(
          'session-' + rows().find((e) => e.memberId === job.memberId && e.role === 'opinion')!.id,
        )
      }
      const waiting = replies.find((e) => e.memberId === 'outside')!
      const ref = { roomId: 'home', entryId: waiting.id, version: waiting.version }
      if (mode === 'skip') send('skip', { type: 'skipOpinion', ...ref })
      if (mode === 'retry') {
        send('stop', { type: 'stop', ...ref })
        await vi.waitFor(() => expect(rows().filter((e) => e.status === 'stopped')).toHaveLength(2))
        const last = rows().at(-1)!
        send('again', { type: 'retry', roomId: 'home', entryId: last.id, version: last.version })
      }
      release()
      await vi.waitFor(() => expect(rows().at(-1)?.result).toBe('已收敛'))
      expect(rows().filter((e) => e.role === 'conclude')).toHaveLength(1)
      expect(rows().filter((e) => e.role === 'respond' && e.questionId)).toHaveLength(1)
      expect(responses).toHaveLength(mode === 'retry' ? 4 : 2)
    } finally {
      release()
      await vi.waitFor(() => expect(rows().some((e) => e.status === 'running')).toBe(false))
      close()
    }
  },
)
