import { test, expect, vi } from 'vitest'
import { createTools, definitions } from '../src/app/tools.ts'
import { ToolInputError } from '../src/app/ports.ts'
import { messageEntry } from '../src/core/chat.ts'
import { buildPrompt } from '../src/app/prompts.ts'
import { apply } from '../src/app/commands.ts'
import type { Entry, Snapshot, Room, Member } from '../src/core/model.ts'
const members: Member[] = ['one', 'two', 'three'].map((id) => ({
  id,
  name: id,
  driver: 'codex',
  canWrite: true,
  model: 'gpt-6.3-astra',
  description: '',
}))
const room: Room = {
  id: 'r',
  leadId: 'one',
  kind: 'group',
  project: { root: '/work', kind: 'folder' },
  projectKey: 'r',
  name: 'p',
  createdAt: 0,
  authoritySeq: 0,
  chatVersion: 1,
  participants: ['one', 'two', 'three'],
  team: members.map(({ id }) => ({ memberId: id })),
}
function setup(options: Partial<Entry> = {}, origin = room) {
  const entry = {
    ...messageEntry(origin, members[0]!, 'start', 'hi', 1, []),
    status: 'running' as const,
    ...options,
  }
  let state: Snapshot = {
    rooms: [
      origin,
      { ...room, id: 'other', kind: 'dm', participants: undefined, dmMemberId: 'two' },
    ],
    members,
    entries: [entry],
    revision: 1,
  }
  const models = vi.fn(async () => ({
    models: [{ id: 'new', label: 'new', efforts: ['high'] }],
    current: 'auto',
  }))
  const tools = createTools(
    entry.id,
    () => state,
    (change) => {
      state = change(state)
    },
    () => ({ models, run: vi.fn() }),
  )
  return {
    models,
    tools,
    call: async (name: string, args: unknown) => JSON.parse(await tools.call(name, args)),
    get state() {
      return state
    },
  }
}
const role = { action: 'create_role', baseMemberId: 'one', name: '审阅', instructions: '审核' }
test('8 个静态工具，同一轮创建角色、加入项目、创建群聊和盲审等待', async () => {
  const f = setup()
  expect(definitions.map((t) => t.name).sort()).toEqual([
    'ask_user',
    'list_chats',
    'list_members',
    'manage_chat',
    'manage_member',
    'read_chat',
    'send_message',
    'update_note',
  ])
  const { memberId } = await f.call('manage_member', role)
  expect(f.state.members.at(-1)).toMatchObject({
    model: 'gpt-6.3-astra',
    persona: { createdBy: 'one' },
  })
  await f.call('manage_member', { action: 'add_to_project', memberId })
  const { chatId } = await f.call('manage_chat', {
    action: 'create',
    title: '审阅',
    memberIds: ['one', 'two', memberId],
  })
  await f.call('send_message', {
    chatId,
    to: ['two', memberId],
    text: '请分析',
    blind: true,
    waitForReply: true,
  })
  expect(f.state.entries[0]?.waitingBatchId).toBe('start')
  expect(f.state.entries.slice(1).map((e) => e.memberId)).toEqual(['two', memberId])
  expect(f.state.entries[1]).toMatchObject({ roomId: chatId, readOnly: true, fresh: true })
  expect((await f.call('read_chat', { chatId })).entries).toEqual([])
  expect(f.state.rooms[0]!.authoritySeq).toBe(0)
  await f.call('list_members', {})
  expect(f.models).not.toHaveBeenCalled()
})
test('模型探测按需执行，拒绝越权字段、空模型、目录外模型和路由别名', async () => {
  const f = setup()
  for (const patch of [
    { home: 'x' },
    { approval: 'full_access' },
    { model: '' },
    { model: 'router' },
    { model: 'auto' },
    { model: 'gpt-6-luna' },
  ])
    await expect(f.call('manage_member', { ...role, ...patch })).rejects.toThrow(ToolInputError)
  expect(f.models).not.toHaveBeenCalled()
  await expect(f.call('manage_member', { ...role, model: 'missing' })).rejects.toThrow(
    ToolInputError,
  )
  expect(f.models).toHaveBeenCalledOnce()
  await f.call('manage_member', { ...role, model: 'new', effort: 'high' })
  expect(f.state.members.at(-1)?.model).toBe('new')
})
test('盲审禁写和提问，手机权限受配对范围限制，普通成员不能越界', async () => {
  for (const opts of [
    { blindBatchId: 'blind' },
    { paired: 'main' as const },
    { memberId: 'two' },
  ]) {
    const f = setup(opts)
    await expect(f.call('read_chat', { chatId: 'other' })).rejects.toThrow()
    await expect(f.call('manage_member', role)).rejects.toThrow()
    await expect(
      f.call('send_message', { chatId: 'other', to: ['three'], text: 'x' }),
    ).rejects.toThrow()
    if (opts.blindBatchId) await expect(f.call('ask_user', { question: 'hi' })).rejects.toThrow()
  }
  const all = setup({ paired: 'all' })
  expect((await all.call('list_chats', {})).chats).toHaveLength(2)
  await expect(all.call('update_note', { baseVersion: 0, body: 'x' })).rejects.toThrow()
})
test('写入权限不可降级，聊天和笔记按版本确认，严禁在工具中修改红线', async () => {
  for (const f of [setup({ readOnly: true }), setup({}, { ...room, project: undefined })])
    await expect(
      f.call('send_message', { to: ['two'], text: 'x', allowWrite: true }),
    ).rejects.toThrow()
  const f = setup()
  await expect(
    f.call('send_message', { to: ['two', 'three'], text: 'x', blind: true, allowWrite: true }),
  ).rejects.toThrow()
  await expect(f.call('update_note', { baseVersion: 0, locked: 'x', body: 'x' })).rejects.toThrow()
  await f.call('update_note', { baseVersion: 0, body: 'x' })
  await expect(f.call('update_note', { baseVersion: 0, body: 'y' })).rejects.toThrow()
  await expect(
    f.call('manage_chat', { action: 'update', chatId: 'r', expectedVersion: 0, title: 'x' }),
  ).rejects.toThrow()
})
test('用户点名直投不绕经负责人，多人默认独立只读，允许修改显式选择', () => {
  const f = setup()
  const chat = {
    type: 'chat' as const,
    roomId: 'r',
    memberId: 'one',
    text: 'hi',
    mentions: [
      { memberId: 'two', version: 0 },
      { memberId: 'three', version: 0 },
    ],
  }
  const rows = apply(f.state, chat, 'x', 2).entries.slice(1)
  expect(rows.map((e) => e.memberId)).toEqual(['two', 'three'])
  for (const e of rows) expect(e).toMatchObject({ readOnly: true, blindBatchId: 'x' })
  expect(apply(f.state, { ...chat, allowWrite: true }, 'x', 2).entries.at(-1)).toMatchObject({
    readOnly: false,
    blindBatchId: undefined,
  })
  expect(
    apply(f.state, { ...chat, mentions: chat.mentions.slice(0, 1) }, 'x', 2).entries.at(-1)
      ?.memberId,
  ).toBe('two')
})
test('唤醒只加入最新答复，盲审按随机 id 而非完成时间排序；置顶仅版本变更时注入', () => {
  const f = setup()
  const first = { ...f.state.entries[0]!, status: 'done' as const, noteSeenVersion: 1 }
  const replies = ['z', 'a'].map((id) => ({
    ...first,
    id,
    sessionKey: id,
    batchId: first.id,
    blindBatchId: 'b',
    result: 'reply-' + id,
  }))
  const resume = { ...first, id: 'next', resumesEntryId: first.id }
  const note = { version: 1, body: 'new goals', locked: '红线', updatedBy: 'user', updatedAt: 1 }
  const s = { ...f.state, rooms: [{ ...room, note }], entries: [first, ...replies, resume] }
  const prompt = buildPrompt(s, resume, true, true)
  expect(prompt.indexOf('reply-a')).toBeGreaterThan(-1)
  expect(prompt.indexOf('reply-a')).toBeLessThan(prompt.indexOf('reply-z'))
  expect(prompt).not.toContain('new goals')
  note.version++
  expect(buildPrompt(s, resume, true, true)).toContain('红线')
})

test('未授权的角色更改不探测模型，版本冲突不改动原有角色', async () => {
  const f = setup()
  for (const memberId of ['one', 'two']) {
    await expect(
      f.call('manage_member', {
        action: 'update_role',
        memberId,
        expectedVersion: 0,
        model: 'new',
      }),
    ).rejects.toThrow(ToolInputError)
  }
  expect(f.models).not.toHaveBeenCalled()
  const { memberId } = await f.call('manage_member', role)
  const update = { action: 'update_role', memberId, expectedVersion: 1, instructions: '新要求' }
  await f.call('manage_member', update)
  await expect(f.call('manage_member', update)).rejects.toThrow()
  expect(f.state.members.at(-1)?.persona).toMatchObject({ createdBy: 'one', version: 2 })
})
test('无持久会话续接时补上原始问题，不注入无关的聊天或工具历史', () => {
  const f = setup()
  const initial = { ...f.state.entries[0]!, text: '最初的问题', status: 'done' as const }
  const unrelated = { ...initial, id: 'unrelated', text: '其他用户消息' }
  const resume = { ...initial, id: 'next', resumesEntryId: initial.id, text: '汇总答复' }
  const s = { ...f.state, entries: [initial, unrelated, resume] }
  expect(buildPrompt(s, resume, false, true)).toContain('最初的问题')
  expect(buildPrompt(s, resume, false, true)).not.toContain('其他用户消息')
  expect(buildPrompt(s, resume, true, true)).not.toContain('最初的问题')
})
test('聊天修改采用单个版本，挂起成员不得移除，撤权后原工具失效', async () => {
  const f = setup()
  const edit = {
    action: 'update',
    title: '新标题',
    chatId: 'r',
    expectedVersion: 1,
    memberIds: ['one', 'two'],
  }
  await f.call('send_message', { to: ['three'], text: '分析', waitForReply: true })
  await expect(f.call('manage_chat', edit)).rejects.toThrow()
  await expect(
    f.call('manage_member', { action: 'remove_from_project', memberId: 'three' }),
  ).rejects.toThrow()
  const g = setup()
  await g.call('manage_chat', edit)
  expect(g.state.rooms[0]).toMatchObject({
    title: '新标题',
    chatVersion: 2,
    authoritySeq: 1,
    participants: ['one', 'two'],
  })
  await expect(g.call('list_chats', {})).rejects.toThrow()
})
test('指定 entryId 不绕过封存，翻页和发言人检索只读正文', async () => {
  const f = setup()
  const row = f.state.entries[0]!
  f.state.entries.push(
    { ...row, id: 'secret', blindBatchId: 'batch', status: 'done', result: '隐藏回复' },
    { ...row, id: 'pending', blindBatchId: 'batch', status: 'failed' },
    { ...row, id: 'long', status: 'done', text: '用户内容', result: '回复'.repeat(2000) },
  )
  await expect(f.call('read_chat', { entryId: 'secret' })).rejects.toThrow()
  const found = await f.call('read_chat', { from: 'one', query: '回复', limit: 1 })
  expect(found.entries.map((e: { entryId: string }) => e.entryId)).toEqual(['long'])
  expect(found.entries[0].text).toHaveLength(2000)
  expect((await f.call('read_chat', { from: 'one', entryId: 'long', offset: 3998 })).text).toBe(
    '回复',
  )
})

test('内置助理可查阅未勾选项目，但只有明确授权的项目允许派发和管理', async () => {
  for (const id of ['coordinator', 'custom']) {
    const origin: Room = {
      id,
      kind: 'assistant',
      name: '助理',
      createdAt: 1,
      authoritySeq: 0,
      leadId: 'one',
      chatVersion: 1,
      coordinated: [],
    }
    const f = setup({}, origin)
    const send = { chatId: 'other', to: ['two'], text: '工作' }
    expect((await f.call('list_chats', {})).chats).toHaveLength(id === 'coordinator' ? 2 : 1)
    await expect(f.call('send_message', send)).rejects.toThrow()
    await expect(
      f.call('manage_chat', { action: 'create', memberIds: ['two'], title: '会话' }),
    ).rejects.toThrow()
    origin.coordinated = ['other']
    expect((await f.call('list_chats', {})).chats).toHaveLength(2)
    await f.call('send_message', send)
    await f.call('manage_chat', {
      action: 'create',
      memberIds: ['two'],
      title: '会话',
      projectChatId: 'other',
    })
    expect(f.state.rooms.at(-1)).toMatchObject({
      kind: 'dm',
      dmMemberId: 'two',
      project: room.project,
    })
  }
})
test('普通成员不能借单聊向其他项目成员派发，也不能修改笔记', async () => {
  const dm: Room = { ...room, kind: 'dm', dmMemberId: 'two', participants: undefined }
  const f = setup({ memberId: 'two' }, dm)
  await expect(f.call('send_message', { to: ['three'], text: '看这里' })).rejects.toThrow()
  await expect(f.call('update_note', { baseVersion: 0, body: 'x' })).rejects.toThrow()
})
test('归档单聊成员后保留单聊边界和历史归属', () => {
  const f = setup()
  const state = { ...f.state, rooms: f.state.rooms.map((r) => ({ ...r, team: undefined })) }
  const archived = apply(state, { type: 'archive', memberId: 'two', version: 0 }, 'archive', 3)
  expect(archived.rooms[1]).toMatchObject({ kind: 'dm', dmMemberId: 'two', authoritySeq: 1 })
})
