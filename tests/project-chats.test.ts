import { expect, test, vi } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import { createTools } from '../src/app/tools.ts'
import { messageEntry } from '../src/core/chat.ts'
import type { Room, Snapshot } from '../src/core/model.ts'
function setup(id: string, member = 'planner') {
  const s = testRoom()
  const home = s.rooms[0]!
  home.team = s.members.map((m) => ({ memberId: m.id }))
  const chief = { ...initialSnapshot().rooms[0]!, leadId: 'planner', name: '内置' }
  const dm: Room = { ...home, id: 'private', projectKey: 'home', kind: 'dm', dmMemberId: 'coder' }
  const rooms = [
    home,
    dm,
    { ...home, id: 'other' },
    chief,
    { ...chief, id: 'custom', name: '小维', coordinated: ['home'] },
  ]
  const caller = messageEntry(
    rooms.find((r) => r.id === id)!,
    s.members.find((m) => m.id === member)!,
    'caller',
    'hi',
    5,
    [],
  )
  caller.status = 'running'
  let state: Snapshot = { ...s, rooms, entries: [caller] }
  const tools = createTools(
    caller.id,
    () => state,
    (change) => {
      state = change(state)
    },
    vi.fn(),
  )
  return {
    state,
    call: async (name: string, args: unknown = {}) => JSON.parse(await tools.call(name, args)),
  }
}
test.each([
  ['coordinator', ['home', 'private', 'other', 'coordinator']],
  ['custom', ['home', 'private', 'custom']],
  ['home', ['home', 'private']],
] as const)('助理与负责人仅能访问授权目录 %s', async (id, expected) => {
  const f = setup(id)
  expect((await f.call('list_chats')).chats.map((r: { chatId: string }) => r.chatId)).toEqual(
    expected,
  )
  await expect(
    f.call('read_chat', { chatId: id === 'custom' ? 'coordinator' : 'custom' }),
  ).rejects.toThrow()
  if (id !== 'home')
    await expect(
      f.call('send_message', { chatId: 'other', to: ['coder'], text: '不能发送' }),
    ).rejects.toThrow()
})
test('协作工具每次重新核对撤权、停止和恢复，不能从工具指定目录或访问日志', async () => {
  const f = setup('custom')
  const send = () => f.call('send_message', { chatId: 'private', to: ['coder'], text: 'hello' })
  await expect(
    f.call('manage_chat', {
      action: 'create',
      projectChatId: 'home',
      memberIds: ['coder'],
      title: 'new',
      path: '/tmp',
    }),
  ).rejects.toThrow()
  await expect(
    f.call('manage_chat', { action: 'create', memberIds: ['coder'], title: 'new' }),
  ).rejects.toThrow()
  const assistant = f.state.rooms.at(-1)!
  assistant.authoritySeq++
  await expect(send()).rejects.toThrow()
  f.state.entries[0]!.status = 'stopping'
  await expect(f.call('list_members')).rejects.toThrow()
})
test('按发言人、关键词、游标与原文偏移查阅，过滤被封存的独立回复，包含笔记版本', async () => {
  const f = setup('home')
  const room = f.state.rooms[1]!
  room.note = { locked: '仅本地', body: '目标', version: 2, updatedAt: 5, updatedBy: 'user' }
  const result = '前'.repeat(7999) + '😀' + '关键字'
  for (let i = 0; i < 23; i++) {
    const e = messageEntry(room, f.state.members[1]!, 'e' + i, '问题' + i, i, [])
    f.state.entries.push({ ...e, status: 'done', result: i === 22 ? result : '回复' + i })
  }
  const query = (a: object) => f.call('read_chat', { chatId: room.id, ...a })
  const first = await query({ limit: 2, from: 'coder' })
  expect(first.note.version).toBe(2)
  expect(first.entries).toHaveLength(2)
  expect(first.nextCursor).toBe(2)
  expect(first.entries[1].text.length).toBeLessThanOrEqual(2000)
  expect(
    (await query({ from: 'coder', cursor: first.nextCursor, limit: 2 })).entries[1].entryId,
  ).toBe('e20')
  expect((await query({ from: 'user', query: '关键字' })).entries).toHaveLength(0)
  expect((await query({ from: 'coder', query: '关键字' })).entries).toHaveLength(1)
  const a = await query({ entryId: 'e22', offset: 0 })
  const b = await query({ entryId: 'e22', offset: a.nextOffset })
  expect(a.text + b.text).toContain(result)
  await expect(query({ limit: 21 })).rejects.toThrow()
  f.state.entries.at(-1)!.blindBatchId = 'b'
  f.state.entries.at(-1)!.status = 'failed'
  await expect(query({ entryId: 'e22' })).rejects.toThrow()
})
