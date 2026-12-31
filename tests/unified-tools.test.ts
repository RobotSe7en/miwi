import {validActor} from '../src/core/orchestration.ts'
import { test, expect, vi } from 'vitest'
import { createTools, definitions } from '../src/app/tools.ts'
import { ToolInputError } from '../src/app/ports.ts'
import type { ModelCatalog } from '../src/app/public.ts'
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
function setup(options: Partial<Entry> = {}, origin = room, ask?: Parameters<typeof createTools>[4]) {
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
  const models = vi.fn(async (): Promise<ModelCatalog> => ({
    models: [{ id: 'new', label: 'new', efforts: ['high'] }],
    current: 'auto',
  }))
  const adapter = vi.fn((_id: string) => ({ models, run: vi.fn() }))
  const tools = createTools(
    entry.id,
    () => state,
    (change) => {
      state = change(state)
    },
    adapter,
    ask,
  )
  return {
    models,
    adapter,
    tools,
    call: async (name: string, args: unknown) => JSON.parse(await tools.call(name, args)),
    get state() {
      return state
    },
  }
}
const role = { action: 'create_role', baseMemberId: 'one', name: '审阅', instructions: '审核' }
const assistant: Room = {
  id: 'coordinator',
  kind: 'assistant',
  name: '助理',
  createdAt: 0,
  leadId: 'one',
  authoritySeq: 0,
  chatVersion: 1,
  coordinated: [],
}
const catalog = {
  models: [
    { id: 'first', label: 'First', efforts: ['low'] },
    { id: 'chosen', label: 'Chosen', efforts: ['high'] },
  ],
  current: 'chosen',
  approvals: [
    { id: 'user', label: '请求批准' },
    { id: 'full_access', label: '完全访问' },
  ],
}
const options = { action: 'role_options', baseMemberId: 'two' }

test.each(['coordinator', 'custom'])('未授权项目的助理 %s 可以创建和编辑独立角色', async (id) => {
  const f = setup({}, { ...assistant, id })
  f.state.members = members.map((m) => ({ ...m, model: undefined }))
  f.models.mockResolvedValue(catalog)
  const created = await f.call('manage_member', role)
  expect(created).toMatchObject({ model: 'chosen', provider: 'codex', createdBy: 'one' })
  expect(f.state.members.at(-1)?.model).toBe('chosen')
  const { memberId } = created
  const update = { action: 'update_role', memberId, expectedVersion: 1 }
  await expect(f.call('manage_member', { ...update, instructions: '设计与评审' }))
    .resolves.toMatchObject({ version: 2, model: 'chosen' })
  for (const change of [
    { action: 'add_to_project', memberId, chatId: 'other' },
    { action: 'remove_from_project', memberId: 'two', chatId: 'other' },
  ])
    await expect(f.call('manage_member', change)).rejects.toThrow(ToolInputError)
  await expect(
    f.call('send_message', { chatId: 'other', to: ['two'], text: '派发' }),
  ).rejects.toThrow(ToolInputError)
  expect(f.state.rooms[1]?.team).toEqual(room.team)
  expect(f.state.entries).toHaveLength(1)
  expect(f.models).toHaveBeenCalledOnce()
})

test('助理仅把 Codex 架构师改为极高，保留账号、模型、审批、职责和项目', async () => {
  const f = setup({}, assistant)
  const { memberId } = await f.call('manage_member', { ...role, name: 'Codex 架构师' })
  const original = f.state.members.at(-1)!
  const rooms = structuredClone(f.state.rooms)
  f.models.mockResolvedValue({
    models: [{ id: original.model!, label: 'Codex', efforts: ['high', 'xhigh'] }],
  })
  const update = { action: 'update_role', memberId, expectedVersion: 1, effort: 'xhigh' }
  await expect(f.call('manage_member', update)).resolves.toMatchObject({
    memberId, effort: 'xhigh', version: 2, approval: 'auto_review',
  })
  expect(f.state.members.at(-1)).toEqual({
    ...original, persona: { ...original.persona, version: 2, effort: 'xhigh' },
  })
  expect(f.state.rooms).toEqual(rooms)
  await expect(f.call('manage_member', update)).rejects.toThrow(ToolInputError)
  await f.call('manage_member', { ...update, expectedVersion: 2, effort: '' })
  expect(f.state.members.at(-1)?.persona?.effort).toBeUndefined()
  expect(f.models).toHaveBeenCalledOnce()
})

test('助理可以维护用户手建的角色，不能修改占用中或涉及未授权项目的角色', async () => {
  const f = setup({}, assistant)
  const member = {
    ...members[1]!,
    id: 'custom',
    name: '工程师',
    model: undefined,
    persona: { version: 1, originalName: '工程师', instructions: '工程' },
  }
  f.state.members = [...members, member]
  const change = { action: 'update_role', memberId: 'custom', expectedVersion: 1, effort: 'high' }
  f.state.entries.push({ ...f.state.entries[0]!, id: 'other', memberId: member.id })
  await expect(f.call('manage_member', change)).rejects.toThrow(/未完成|执行中|空闲/)
  f.state.entries.pop()
  f.state.rooms[1] = { ...f.state.rooms[1]!, dmMemberId: member.id }
  await expect(f.call('manage_member', change)).rejects.toThrow(/项目/)
  expect(f.models).not.toHaveBeenCalled()
  f.state.rooms[0] = { ...assistant, coordinated: ['other'] }
  f.models.mockResolvedValue(catalog)
  await expect(f.call('manage_member', change)).resolves.toMatchObject({ effort: 'high' })
  expect(f.state.members.at(-1)?.model).toBeUndefined()
})

test('助理调整角色审批只在扩大权限时确认，拒绝后保留原角色', async () => {
  const ask = vi.fn(async (_description: string) => true).mockResolvedValueOnce(false)
  const f = setup({}, assistant, ask)
  f.models.mockResolvedValue(catalog)
  const { memberId } = await f.call('manage_member', role)
  const update = { action: 'update_role', memberId, expectedVersion: 1, approval: 'full_access' }
  const before = f.state.members.at(-1)
  await expect(f.call('manage_member', update)).rejects.toThrow(/未获用户授权/)
  expect(f.state.members.at(-1)).toEqual(before)
  expect(ask.mock.calls[0]?.[0]).toContain('审阅')
  expect(ask.mock.calls[0]?.[0]).not.toMatch(/新角色|undefined/)
  await expect(f.call('manage_member', update)).resolves.toMatchObject({ approval: 'full_access' })
  await expect(f.call('manage_member', { ...update, expectedVersion: 2, approval: 'user' }))
    .resolves.toMatchObject({ approval: 'user', version: 3 })
  expect(ask).toHaveBeenCalledTimes(2)
})

test('助理能维护自己的置顶笔记，不改用户红线或未授权项目的笔记', async () => {
  const note = { body: '旧任务', locked: '禁止发布', version: 1, updatedAt: 0, updatedBy: 'user' }
  const f = setup({}, { ...assistant, note })
  const update = { body: '新任务', baseVersion: 1 }
  await expect(f.call('update_note', { ...update, chatId: 'other' })).rejects.toThrow(ToolInputError)
  await expect(f.call('update_note', { ...update, locked: '' })).rejects.toThrow(ToolInputError)
  await expect(f.call('update_note', update)).resolves.toEqual({ version: 2 })
  expect(f.state.rooms[0]?.note).toMatchObject({ body: '新任务', locked: '禁止发布' })
  expect(f.state.rooms[1]?.note).toBeUndefined()
})

test('等待调整审批期间角色或授权变化，旧同意不生效', async () => {
  for (const changed of ['role', 'permission']) {
    const f = setup({}, { ...assistant }, async () => {
      if (changed === 'role') f.state.members.at(-1)!.persona!.version++
      else f.state.rooms[0]!.authoritySeq++
      return true
    })
    f.models.mockResolvedValue(catalog)
    const { memberId } = await f.call('manage_member', role)
    await expect(f.call('manage_member', {
      action: 'update_role', memberId, expectedVersion: 1, approval: 'full_access',
    })).rejects.toThrow(ToolInputError)
    expect(f.state.members.at(-1)?.persona?.approval).toBe('auto_review')
  }
})

test('助理按供应商区分使用相同 ACP 协议的不同账号', async () => {
  const f = setup({}, assistant)
  f.state.members = [
    members[0]!,
    { ...members[1]!, driver: 'acp', name: '个人', description: 'OpenCode' },
    { ...members[2]!, driver: 'acp', name: '工作', description: 'DeepSeek Harness' },
  ]
  const { baseConnections } = await f.call('list_members', {})
  expect(baseConnections).toMatchObject([
    { provider: 'codex' },
    { memberId: 'two', provider: 'opencode', name: '个人' },
    { memberId: 'three', provider: 'dsh', name: '工作' },
  ])
  expect(f.models).not.toHaveBeenCalled()
})

test('助理按连接查询公开选项，按指定账号创建 AGY 角色', async () => {
  const f = setup({}, assistant)
  const connection = {
    driver: 'acp' as const,
    executable: '/private/agy',
    args: ['acp'],
    model: undefined,
  }
  f.state.members = members.map((m) => ({ ...m, ...connection, home: '/private/' + m.id }))
  const agy = {
    ...catalog,
    approvals: [
      { id: 'default', label: 'Request Review' },
      { id: 'turbo', label: 'Turbo' },
    ],
  }
  f.models.mockResolvedValue(agy)
  const list = await f.call('list_members', {})
  expect(list.baseConnections[1]).toMatchObject({ memberId: 'two', provider: 'agy', approval: 'auto' })
  expect(f.models).not.toHaveBeenCalled()
  const result = await f.call('manage_member', options)
  expect(result).toMatchObject({ provider: 'agy', ...agy })
  expect(result.approvals).toMatchObject([
    { id: 'default', requiresConfirmation: false },
    { id: 'turbo', requiresConfirmation: true },
  ])
  expect(JSON.stringify([result, list])).not.toContain('/private/')
  expect(f.adapter).toHaveBeenCalledWith('two')
  expect(f.state.members).toHaveLength(3)
  const create = { ...role, baseMemberId: 'two' }
  await expect(f.call('manage_member', create)).resolves.toMatchObject({ model: 'chosen' })
  const choice = { model: 'first', effort: 'low', approval: 'default' }
  const created = await f.call('manage_member', { ...create, ...choice, name: '二审' })
  expect(created).toMatchObject(choice)
  expect(f.state.members.at(-1)).toMatchObject({
    ...connection,
    home: '/private/two',
    model: 'first',
    persona: { approval: 'default', effort: 'low', createdBy: 'one' },
  })
})

test('无具体当前模型时不猜测，目录外的思考强度和审批方式均拒绝', async () => {
  const ask = vi.fn(async () => true)
  const f = setup({}, room, ask)
  f.state.members = members.map((m) => ({ ...m, model: undefined }))
  f.models.mockResolvedValueOnce({ models: [], current: 'missing', efforts: ['high'] })
  await expect(f.call('manage_member', role)).rejects.toThrow(ToolInputError)
  for (const current of [undefined, 'missing', 'auto', 'gpt-6-luna', '-flag']) {
    const models = [...catalog.models]
    if (current && current !== 'missing') models.push({ id: current, label: current, efforts: [] })
    f.models.mockResolvedValueOnce({ current, models })
    await expect(f.call('manage_member', role)).rejects.toThrow(ToolInputError)
  }
  f.state.members = members.map((m) => ({ ...m, model: 'first' }))
  f.models.mockResolvedValue(catalog)
  for (const choice of [{ effort: 'high' }, { approval: 'auto_review' }, { approval: 'turbo' }])
    await expect(f.call('manage_member', { ...role, ...choice })).rejects.toThrow(ToolInputError)
  expect(ask).not.toHaveBeenCalled()
  expect(f.state.members).toHaveLength(3)
  await expect(f.call('manage_member', { ...role, effort: 'low' })).resolves.toMatchObject({
    model: 'first',
    effort: 'low',
  })
})

test('高权限创建需逐次确认，克隆已确认的角色不继承高权限', async () => {
  const ask = vi.fn(async (_description: string) => true).mockResolvedValueOnce(false)
  const f = setup({}, assistant, ask)
  f.models.mockResolvedValue(catalog)
  const high = { ...role, baseMemberId: 'two', model: 'chosen', effort: 'high', approval: 'full_access' }
  await expect(f.call('manage_member', high)).rejects.toThrow(ToolInputError)
  expect(f.state.members).toHaveLength(3)
  for (const text of ['审阅', 'two', 'chosen', 'high', '完全访问', '后续任务', '其他成员'])
    expect(ask.mock.calls[0]?.[0]).toContain(text)
  await expect(f.call('manage_member', high)).resolves.toMatchObject({ approval: 'full_access' })
  expect(ask).toHaveBeenCalledTimes(2)
  const memberId = f.state.members.at(-1)!.id
  const inherited = await f.call('manage_member', { ...role, baseMemberId: memberId, name: '继承' })
  expect(inherited).toMatchObject({ model: 'chosen', approval: 'user' })
  expect(f.models).toHaveBeenCalledTimes(2)
})

const updatedBase = {
  ...members[1]!,
  persona: { version: 1, originalName: 'two', instructions: '更新' },
}
test.each(['角色版本', '助理授权'])('等待用户确认时%s变更，旧审批不能创建角色', async (change) => {
  const ask = vi.fn(async () => {
    if (change === '助理授权') f.state.rooms[0]!.authoritySeq++
    else f.state.members = members.map((m) => m.id === 'two' ? updatedBase : m)
    return true
  })
  const f = setup({}, { ...assistant }, ask)
  f.models.mockResolvedValue(catalog)
  const request = { ...role, baseMemberId: 'two', approval: 'full_access' }
  await expect(f.call('manage_member', request)).rejects.toThrow(ToolInputError)
  expect(ask).toHaveBeenCalledOnce()
  expect(f.state.members).toHaveLength(3)
})

test('查询模型期间角色更新时，不能返回旧目录或发起授权', async () => {
  const ask = vi.fn(async () => true)
  for (const request of [options, { ...role, baseMemberId: 'two', approval: 'full_access' }]) {
    const f = setup({}, room, ask)
    f.models.mockResolvedValue(catalog)
    const pending = f.call('manage_member', request)
    f.state.members = members.map((m) => m.id === 'two' ? updatedBase : m)
    await expect(pending).rejects.toThrow(ToolInputError)
    expect(f.state.members).toHaveLength(3)
  }
  expect(ask).not.toHaveBeenCalled()
})

test('目录只展示可用选项，连接失败或不允许高权限时不提示、不保存', async () => {
  const ask = vi.fn(async () => true)
  const f = setup({}, assistant, ask)
  const alias = { id: 'auto', label: 'Auto', efforts: [] }
  const restricted = {
    current: 'auto',
    models: [alias, ...catalog.models],
    approvals: [{ id: 'user', label: '请求批准', home: '/private/role' }],
    executable: '/private/codex',
  }
  f.models.mockResolvedValue(restricted)
  const choices = await f.call('manage_member', options)
  expect(choices.models).toEqual(catalog.models)
  expect(choices.current).toBeUndefined()
  expect(JSON.stringify(choices)).not.toContain('/private/')
  const high = { ...role, approval: 'full_access' }
  await expect(f.call('manage_member', high)).rejects.toThrow(ToolInputError)
  f.models.mockRejectedValue(Error('/private/codex failed'))
  await expect(f.call('manage_member', high)).rejects.toThrow(ToolInputError)
  await expect(f.call('manage_member', options)).rejects.not.toThrow('/private/')
  expect(ask).not.toHaveBeenCalled()
  expect(f.state.members).toHaveLength(3)
})

test('协作工具不再提供用户提问，程序可以用原生工具或正文提问', async () => {
  const f = setup()
  await expect(f.call('ask_user', { question: '哪个方案？' })).rejects.toThrow(ToolInputError)
  expect(f.state.entries).toHaveLength(1)
  const prompt = buildPrompt(f.state, f.state.entries[0]!, false, false)
  expect(prompt).not.toContain('ask_user')
  expect(prompt).toContain('正文提问')
})

test('7 个静态工具，同一轮创建角色、加入项目、创建群聊和盲审等待', async () => {
  const f = setup()
  expect(definitions.map((t) => t.name).sort()).toEqual([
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
    await expect(f.call('manage_member', options)).rejects.toThrow(ToolInputError)
    expect(f.models).not.toHaveBeenCalled()
    await expect(
      f.call('send_message', { chatId: 'other', to: ['three'], text: 'x' }),
    ).rejects.toThrow()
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
  await expect(f.call('manage_member', { ...update, approval: 'user' })).rejects.toThrow(ToolInputError)
  await f.call('manage_member', update)
  await expect(f.call('manage_member', update)).rejects.toThrow()
  expect(f.state.members.at(-1)?.persona).toMatchObject({ createdBy: 'one', version: 2 })
})
test('更新旧角色不能自动改用目录中的当前模型', async () => {
  const f = setup()
  f.state.members = [...members, {
    ...members[0]!, id: 'empty', name: '旧角色', model: undefined,
    persona: { createdBy: 'one', version: 1, originalName: '旧角色', instructions: '' },
  }]
  f.models.mockResolvedValue(catalog)
  const update = { action: 'update_role', memberId: 'empty', expectedVersion: 1, name: '改名' }
  await expect(f.call('manage_member', update)).resolves.toMatchObject({ name: '改名' })
  expect(f.state.members.at(-1)?.model).toBeUndefined()
  expect(f.models).not.toHaveBeenCalled()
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

test('负责人不能通过向单聊或未入群成员投递来授予聊天历史读取权', async () => {
  const f = setup()
  const send = (chatId: string, to: string) =>
    f.call('send_message', { chatId, to: [to], text: '讨论' })
  await expect(send('other', 'three')).rejects.toThrow(ToolInputError)
  await send('other', 'two')
  const { chatId } = await f.call('manage_chat', {
    action: 'create',
    memberIds: ['one', 'two'],
    title: '专组',
  })
  await expect(send(chatId, 'three')).rejects.toThrow(ToolInputError)
  await f.call('manage_chat', {
    action: 'update',
    chatId,
    expectedVersion: 1,
    memberIds: ['one', 'two', 'three'],
  })
  await send(chatId, 'three')
})
test('移出项目同步撤销群内成员资格，保留单聊历史，但不再允许自动派发', async () => {
  const f = setup()
  await f.call('manage_member', { action: 'remove_from_project', memberId: 'two' })
  expect(f.state.rooms[0]).toMatchObject({
    participants: ['one', 'three'],
    chatVersion: 2,
    authoritySeq: 1,
  })
  expect(f.state.rooms[1]).toMatchObject({ kind: 'dm', dmMemberId: 'two' })
  const origin = f.state.rooms[0]!
  const member = setup({ memberId: 'three', authoritySeq: origin.authoritySeq }, origin)
  await expect(member.call('send_message', { to: ['two'], text: '已移出' })).rejects.toThrow()
})
test('单个项目负责人不能改写另一项目或跨项目共享的角色', async () => {
  const f = setup()
  const { memberId } = await f.call('manage_member', role)
  const update = {
    action: 'update_role',
    memberId,
    expectedVersion: 1,
    instructions: '改写共享职责',
    model: 'new',
  }
  const other = { ...room, id: 'else', projectKey: 'else', team: [{ memberId }], leadId: memberId }
  f.state.rooms.push(other)
  await expect(f.call('manage_member', update)).rejects.toThrow(ToolInputError)
  await f.call('manage_member', { action: 'add_to_project', memberId })
  await expect(f.call('manage_member', update)).rejects.toThrow(ToolInputError)
  expect(f.models).not.toHaveBeenCalled()
  expect(f.state.members.at(-1)?.persona?.version).toBe(1)
})
test('助理撤销项目授权后，跨房间排队的委托不可再以项目负责人身份启动', async () => {
  const f = setup(
    {},
    {
      id: 'custom',
      kind: 'assistant',
      name: '助理',
      createdAt: 1,
      authoritySeq: 0,
      leadId: 'one',
      chatVersion: 1,
      coordinated: ['other'],
    },
  )
  const target = f.state.rooms[1]!
  target.kind = 'chat'
  target.dmMemberId = undefined
  await f.call('send_message', { chatId: 'other', to: ['one'], text: '分析', waitForReply: true })
  const delivery = f.state.entries.at(-1)!
  expect(validActor(f.state, delivery)).toBe(true)
  const removed = apply(f.state, { type: 'setScope', roomId: 'custom', projects: [] }, 'remove', 2)
  expect(validActor(removed, delivery)).toBe(false)
  const restored = apply(
    removed,
    { type: 'setScope', roomId: 'custom', projects: ['other'] },
    'restore',
    3,
  )
  expect(validActor(restored, delivery)).toBe(false)
})
test('群聊不能缩减成其他人的单聊，已有私密笔记也不能原地公开', () => {
  const f = setup()
  const command = {
    type: 'setChat' as const,
    roomId: room.id,
    memberId: 'two',
    participants: ['two'],
    version: 1,
  }
  expect(() => apply(f.state, command, 'one', 2)).toThrow()
  const dm = f.state.rooms[1]!
  const updated = apply(
    f.state,
    { type: 'updateNote', roomId: dm.id, body: '私密内容', baseVersion: 0 },
    'note',
    2,
  )
  expect(() =>
    apply(
      updated,
      { ...command, roomId: dm.id, memberId: 'one', participants: ['one', 'two'] },
      'two',
      3,
    ),
  ).toThrow()
})

test('手机受限重试不能通过汇总提示词读到未共享单聊的答复', () => {
  const f = setup()
  const caller = { ...f.state.entries[0]!, status: 'done' as const }
  const reply = {
    ...caller,
    id: 'secret',
    roomId: 'other',
    parentId: caller.id,
    batchId: caller.id,
    result: '未共享的答复',
  }
  const wake = { ...caller, id: 'retry', resumesEntryId: caller.id, paired: 'main' as const }
  const state = { ...f.state, entries: [caller, reply, wake] }
  expect(buildPrompt(state, wake, false, true)).not.toContain('未共享的答复')
  expect(buildPrompt(state, { ...wake, paired: 'all' }, false, true)).toContain('未共享的答复')
})

test('模型目录确认以角色版本为准，同版本重载可创建，变更后拒绝', async () => {
  for (const changed of [false, true]) {
    const f = setup()
    const request = f.call('manage_member', { ...role, baseMemberId: 'two', model: 'new' })
    const base = f.state.members[1]!
    f.state.members = [...f.state.members]
    f.state.members[1] = {
      ...base,
      persona: changed ? { version: 1, instructions: '更新', originalName: 'two' } : base.persona,
    }
    if (changed) await expect(request).rejects.toThrow(ToolInputError)
    else await expect(request).resolves.toMatchObject({ model: 'new' })
  }
})
test('选择新模型不能继承其不支持的思考强度', async () => {
  const f = setup()
  f.state.members = f.state.members.map((m) =>
    m.id === 'two'
      ? { ...m, persona: { version: 1, instructions: '分析', effort: 'max', originalName: 'two' } }
      : m,
  )
  const role = { action: 'create_role', baseMemberId: 'two', name: '新角色', instructions: '复核' }
  await expect(f.call('manage_member', { ...role, model: 'new' })).rejects.toThrow(ToolInputError)
  expect(f.state.members).toHaveLength(3)
  await expect(
    f.call('manage_member', { ...role, model: 'new', effort: 'high' }),
  ).resolves.toMatchObject({ model: 'new', effort: 'high' })
})
test('置顶更新同步目录时间', async () => {
  const f = setup()
  await f.call('update_note', { baseVersion: 0, body: '目标' })
  const updated = f.state.rooms[0]!.note!
  expect((await f.call('list_chats', {})).chats[0]).toMatchObject({
    updatedAt: updated.updatedAt,
    noteVersion: 1,
  })
})
test('按 UTF-8 限制整段注入，超限保留原笔记且不截断红线', async () => {
  const f = setup()
  await f.call('update_note', { baseVersion: 0, body: '目标' })
  const updated = f.state.rooms[0]!.note!
  const change = {
    type: 'updateNote' as const,
    roomId: room.id,
    baseVersion: 1,
    locked: 'a'.repeat(4000),
  }
  expect(() => apply(f.state, { ...change, body: 'b'.repeat(8000) }, 'ok', 2)).not.toThrow()
  expect(() => apply(f.state, { ...change, body: '文'.repeat(3000) }, 'oversize', 2)).toThrow(
    /12 ?KB/,
  )
  await expect(f.call('update_note', { baseVersion: 1, body: '文'.repeat(5000) })).rejects.toThrow(
    ToolInputError,
  )
  expect(f.state.rooms[0]?.note).toEqual(updated)
})

test('重建续接会话时保留原问题的引用，原生会话仍可用时不重复注入', () => {
  const f = setup()
  const parent = {
    ...f.state.entries[0]!,
    text: '请按这段内容处理',
    status: 'done' as const,
    quote: { entryId: 'source', version: 1, part: 'result' as const, text: '必须保留的前提' },
  }
  const resume = {
    ...parent,
    quote: undefined,
    id: 'wake',
    resumesEntryId: parent.id,
    text: '汇总答复',
  }
  const state = { ...f.state, entries: [parent, resume] }
  expect(buildPrompt(state, resume, false, true)).toContain('必须保留的前提')
  expect(buildPrompt(state, resume, true, true)).not.toContain('必须保留的前提')
})
test('盲审重试期间目录和正文均不泄露任一槽位，结算后按最新尝试解封', async () => {
  const f = setup()
  const row = { ...f.state.entries[0]!, roomId: 'other', blindBatchId: 'batch', fresh: true }
  const first = {
    ...row,
    id: 'first',
    slotId: 'first',
    text: '独立方案',
    status: 'done' as const,
    result: '甲的回复',
  }
  const failed = { ...row, id: 'second', slotId: 'second', status: 'failed' as const }
  const retry = { ...failed, id: 'retry', status: 'running' as const }
  f.state.entries.push(first, failed, retry)
  expect(JSON.stringify(await f.call('list_chats', {}))).not.toContain('独立方案')
  await expect(f.call('read_chat', { chatId: 'other', entryId: 'first' })).rejects.toThrow(
    ToolInputError,
  )
  expect((await f.call('read_chat', { chatId: 'other', query: '甲' })).entries).toHaveLength(0)
  f.state.entries[f.state.entries.length - 1] = { ...retry, status: 'done', result: '乙的回复' }
  expect((await f.call('read_chat', { chatId: 'other', entryId: 'first' })).text).toContain(
    '甲的回复',
  )
})

test('撤权后删除助理不能使已失效的独立委托重新获得执行资格', async () => {
  const owner: Room = {
    id: 'custom',
    kind: 'assistant',
    name: '助理',
    createdAt: 1,
    authoritySeq: 0,
    leadId: 'one',
    chatVersion: 1,
    coordinated: ['other'],
  }
  const f = setup({}, owner)
  await f.call('send_message', { chatId: 'other', to: ['two'], text: '分析', waitForReply: false })
  const [parent, delegated] = f.state.entries
  const completed = { ...f.state, entries: [{ ...parent!, status: 'done' as const }, delegated!] }
  expect(validActor(completed, delegated!)).toBe(true)
  const revoked = apply(
    completed,
    { type: 'setScope', roomId: owner.id, projects: [] },
    'revoke',
    3,
  )
  expect(validActor(revoked, delegated!)).toBe(false)
  const removed = apply(
    revoked,
    { type: 'deleteCoordinator', roomId: owner.id, name: owner.name },
    'remove',
    4,
  )
  expect(validActor(removed, delegated!)).toBe(false)
})

test('按发言人查询原生问答，提问属于成员，答复属于用户', async () => {
  const f = setup({ inputs: [{ question: '哪天发版？', answer: '周五' }] })
  const read = (from: string) => f.call('read_chat', { entryId: 'start', from }).then(row => row.text)
  expect(await read('one')).toBe('哪天发版？')
  expect(await read('user')).toBe('hi\n\n周五')
  expect(await read('two')).toBe('')
})
