import { messageBlocker } from '../src/app/public.ts'
import { apply } from '../src/app/commands.ts'
import { testRoom } from '../fixtures/agents.ts'
import { once } from 'node:events'
import { test, expect } from 'vitest'
import { address, phoneCommand, phoneLive, redact } from '../src/desktop/phone.ts'

test('配对默认只共享当前聊天，快照和增量都不夹带成员单聊、澄清与私下委托', () => {
  const base = testRoom()
  const chat = { type: 'chat' as const, memberId: 'planner', roomId: 'home', text: '群内' }
  const direct = { ...chat, contact: true as const, text: '周五私下确认' }
  const state = apply(apply(base, chat, 'main', 1), direct, 'private', 2)
  state.rooms[0]!.contactTitles = {planner:'单聊别名'}
  expect(JSON.stringify(redact(state,'home'))).not.toContain('单聊别名')
  expect(redact(state,'home',true).rooms[0]?.contactTitles).toEqual({planner:'单聊别名'})
  const first = state.entries[1]!
  state.entries.push(
    {
      ...first,
      id: 'ask',
      post: { id: 'ask', contact: true },
      question: true,
      originId: 'private',
    },
    {
      ...first,
      id: 'work',
      post: undefined,
      memberId: 'coder',
      originId: 'private',
      cooperation: {
        rootId: 'private',
        workId: 'work',
        contact: true,
        workerId: 'coder',
        leadId: 'planner',
        phase: 'work',
        teamEpoch: 0,
      },
    },
  )
  for (const update of [
    state,
    { delta: true as const, rooms: [], entries: state.entries, revision: 2 },
  ]) {
    expect.soft(redact(update, 'home').entries.map((e) => e.id)).toEqual(['main'])
    expect.soft(redact(update, 'home', true).entries).toHaveLength(4)
  }
  const ids = new Set(['main'])
  expect.soft(phoneCommand(direct, 'home')).toBe(false)
  expect(phoneCommand({...chat,newChatId:crypto.randomUUID()},'home',true,ids)).toBe(false)
  expect.soft(phoneCommand(direct, 'home', true, ids)).toBe(true)
  expect(phoneCommand({type:'deleteProject',roomId:'home',revision:0},'home',true,ids)).toBe(false)
  expect(phoneCommand({type:'deleteChat',roomId:'home',version:0},'home',true,ids)).toBe(false)
  const stop = { type: 'stop', roomId: 'home', entryId: 'private', version: 1 } as const
  expect.soft(phoneCommand(stop, 'home', false, ids)).toBe(false)
  expect.soft(phoneCommand({ ...stop, entryId: 'main' }, 'home', false, ids)).toBe(true)
  const quote = { entryId: 'private', version: 1, text: '周五', part: 'text' as const }
  expect.soft(phoneCommand({ ...chat, quote }, 'home', false, ids)).toBe(false)
})

test('手机收到的实时和重连步骤不含其他聊天的消息编号，桌面保留跳转', () => {
  const step = {
    index: 0,
    kind: 'tool' as const,
    detail: 'read_project_chat',
    at: 1,
    state: 'done' as const,
    matches: 6,
    sources: [{ entryId: 'other', version: 2, part: 'text' as const, start: 0, end: 12 }],
  }
  for (const event of [
    phoneLive({ type: 'step', entryId: 'one', step }),
    phoneLive({ type: 'resume', entryId: 'one', text: '', steps: [step] }),
  ]) {
    expect(JSON.stringify(event)).not.toMatch(/other|sources|matches/)
    expect(JSON.stringify(event)).toContain('read_project_chat')
  }
  expect(step.sources).toHaveLength(1)
})

test('手机配对视图同样隐藏引用里的本机路径', () => {
  const state = testRoom()
  const text = '/private/workspace/notes.md'
  state.rooms[0]!.project = { kind: 'folder', root: '/private/workspace' }
  const cmd = { type: 'chat' as const, roomId: 'home', memberId: 'planner', text }
  const first = apply(state, cmd, 'original', 1)
  const next = apply(
    first,
    { ...cmd, text: '请阅读', quote: { entryId: 'original', version: 1, part: 'text', text } },
    'cite',
    2,
  )
  next.entries[0]!.task = {
    workId:'x',batchId:'b',phase:'work',ownerId:'planner',key:'x',title:'任务',instruction:'做',multi:true,
    waitingPeer:{title:text,messageId:'P1',toTaskKey:'a'},replyFor:{title:text,messageId:'P1',fromTaskKey:'a'},
    peerAnswer:{text,messageId:'P1',fromTaskKey:'user'}
  }
  expect(JSON.stringify(redact(next, 'home'))).not.toContain('/private/workspace')
  expect(next.entries[1]!.post!.quote!.text).toBe(text)
})

test('公网直连仅允许 HTTPS，IPv6 和 IPv4 可分别指定', () => {
  expect(() => address('http://203.0.113.7:41782')).toThrow()
  expect(address('https://[2001:db8::1]:44080').host).toBe('::')
  expect(address('https://203.0.113.7').port).toBe(41782)
  expect(address('http://127.0.0.1:42000').host).toBe('127.0.0.1')
})
test('手机只有被授权项目，不能管理成员或操作另一个项目', () => {
  expect(phoneCommand({ type: 'archive', version: 0, memberId: 'test' }, 'home')).toBe(false)
  expect(phoneCommand({ type: 'chat', memberId: 'test', text: 'OK', roomId: 'home' }, 'home')).toBe(
    true,
  )
  expect(
    phoneCommand({ type: 'chat', memberId: 'test', text: 'OK', roomId: 'second' }, 'home'),
  ).toBe(false)
  const state = testRoom()
  state.rooms.push({ ...state.rooms[0]!, id: 'private' })
  state.members[0]!.home = '/private/path'
  const view = redact(state, 'home')
  expect(view.rooms.map((r) => r.id)).toEqual(['home'])
  expect('members' in view && view.members[0]?.home).toBeUndefined()
})

test('手机隐藏真实路径后，完整快照和消息增量仍指向同一仓库，跨成员排队与电脑一致', () => {
  const state = testRoom()
  state.rooms[0]!.project = {
    root: '/private/workspace',
    branch: 'main',
    head: 'abc',
    dirty: false,
  }
  const next = apply(
    state,
    { type: 'chat', roomId: 'home', memberId: 'planner', text: '先检查' },
    'turn',
    1,
  )
  const full = redact(next, 'home')
  const delta = redact({ delta: true, revision: 2, rooms: [], entries: next.entries }, 'home')
  expect(JSON.stringify([full, delta])).not.toContain('/private/workspace')
  expect('members' in full).toBe(true)
  if (!('members' in full)) throw Error('缺少成员')
  for (const view of [full, delta])
    expect(messageBlocker(view.entries, full.members, full.rooms[0]!, full.members[1]!)?.id).toBe(
      'turn',
    )
})

test('直连拒绝误填的低端口、路径或带账号的地址', () => {
  for (const value of [
    'https://203.0.113.7:443',
    'https://203.0.113.7:81',
    'https://203.0.113.7/path',
    'https://me@203.0.113.7',
  ]) {
    expect(() => address(value)).toThrow()
  }
})

test('启动共享尚未完成时停止，旧操作不能再次打开监听', async () => {
  const { PhoneServer } = await import('../src/desktop/phone.ts')
  const { createServer } = await import('node:net')
  const temp = createServer().listen(0, '127.0.0.1')
  await once(temp, 'listening')
  const where = temp.address()
  if (!where || typeof where === 'string') throw Error()
  temp.close()
  const server = new PhoneServer(
    '.',
    async () => testRoom(),
    () => {},
  )
  const start = server.control({
    type: 'start',
    roomId: 'home',
    origin: 'http://127.0.0.1:' + where.port,
  })
  try {
    server.stop()
    await start.catch(() => {})
    expect(await server.control({ type: 'status' })).toEqual({ active: false })
  } finally {
    server.stop()
  }
})

test('手机可回复当前已配对会话明确提出的求助，不能答复其他会话', () => {
  const reply = {
    type: 'answerHelp',
    roomId: 'home',
    entryId: 'help',
    version: 2,
    text: '按只读处理',
  } as const
  expect(phoneCommand(reply, 'home')).toBe(true)
  expect(phoneCommand(reply, 'other')).toBe(false)
})
