import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { chatRemoval } from '../src/core/chat-removal.ts'
import { changes } from '../src/app/updates.ts'
import { receive } from '../src/ui/state.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

function setup() {
  let s = apply(
    testRoom(),
    { type: 'createRoom', fromRoomId: 'home', memberId: 'coder', dm: true, name: 'dm' },
    'dm',
    1,
  )
  for (const [roomId, memberId] of [
    ['home', 'planner'],
    ['dm', 'coder'],
  ] as const) {
    s = apply(s, { type: 'chat', roomId, memberId, text: roomId }, roomId, 2)
  }
  return { ...s, entries: s.entries.map((e) => ({ ...e, status: 'done' as const })) }
}
test('单聊单独命名，删除后增量清理对应消息、步骤、进程和会话', () => {
  const seed = setup()
  const cmd = { type: 'renameChat', roomId: 'dm', from: '', title: '私聊' } as const
  const s = apply(seed, cmd, 'title', 4)
  expect(() => apply(s, cmd, 'stale', 5)).toThrow()
  expect(() => apply(s, chatRemoval(seed.rooms[1]!, seed.entries), 'del', 5)).toThrow()
  const store = new SQLiteStore(':memory:')
  try {
    const before = store.transact('init', () => ({ ...s, revision: 1 }))
    for (const e of before.entries) {
      store.remember(e.sessionKey, e.roomId)
      store.saveStep(e.id, { index: 0, kind: 'edit', at: 2, state: 'done' })
      store.observe(e.id, { pid: 123 })
    }
    const clear = chatRemoval(s.rooms[1]!, s.entries)
    const after = store.transact(
      'del',
      (s) => ({ ...apply(s, clear, 'del', 6), revision: 2 }),
      clear,
    )
    expect(receive(before, changes(before, after))).toEqual(after)
    expect(after.rooms).toEqual([seed.rooms[0]])
    expect(after.entries).toEqual([seed.entries[0]])
    expect(store.session(s.entries[1]!.sessionKey)).toBeUndefined()
    expect(store.session(s.entries[0]!.sessionKey)).toBe('home')
    expect(store.steps('dm')).toEqual([])
    expect(store.fact('dm')).toEqual({})
    expect(store.steps('home')).toHaveLength(1)
    expect(store.fact('home')).toMatchObject({ pid: 123 })
  } finally {
    store.close()
  }
})
test('删除确认保护成员、笔记、消息和进行中的工作，其他单聊不阻止删除', () => {
  const s = setup()
  const clear = chatRemoval(s.rooms[0]!, s.entries)
  for (const command of [
    { type: 'setChat', memberId: 'planner', participants: ['planner', 'coder'], version: 0 },
    { type: 'updateNote', body: '目标', baseVersion: 0 },
    { type: 'chat', memberId: 'planner', text: '新消息' },
  ] as const) {
    const changed = apply(
      s,
      command.type === 'setChat'
        ? { ...command, roomId: 'home', participants: [...command.participants] }
        : { ...command, roomId: 'home' },
      'new',
      3,
    )
    expect(() => apply(changed, clear, 'del', 4)).toThrow()
  }
  const busy = {
    ...s,
    entries: s.entries.map((e) => (e.roomId === 'dm' ? { ...e, status: 'unknown' as const } : e)),
  }
  expect(() => apply(busy, chatRemoval(s.rooms[1]!, s.entries), 'no', 4)).toThrow()
  const next = apply(busy, clear, 'ok', 4)
  expect(next.rooms).toHaveLength(1)
  expect(next.rooms[0]).toMatchObject({ kind: 'dm', dmMemberId: 'coder', projectKey: 'home' })
})
test('删除最后一个聊天保留项目。按版本删除项目清理全部单聊和协调范围', () => {
  const s = setup()
  const other = apply(s, { type: 'createRoom', name: s.rooms[0]!.name }, 'other', 3)
  const scoped = apply(
    other,
    { type: 'createCoordinator', name: '助理', leadId: 'planner', projects: ['home'] },
    'master',
    4,
  )
  const cmd = { type: 'deleteProject', roomId: 'dm', revision: s.revision } as const
  expect(() => apply(scoped, { ...cmd, revision: 999 }, 'stale', 5)).toThrow()
  const next = apply(scoped, cmd, 'delete', 6)
  expect(next.rooms.map((r) => r.id)).toEqual(['other', 'master'])
  expect(next.rooms[1]?.coordinated).toEqual([])
  expect(next.entries).toEqual([])
  const single = testRoom()
  expect(apply(single, chatRemoval(single.rooms[0]!, []), 'del', 5).rooms[0]).toMatchObject({
    id: 'home',
    kind: 'chat',
    leadId: 'planner',
  })
})

test('删除对话框打开后，较早的并行回复才落盘，必须重新确认删除', () => {
  const state = setup()
  const earlier = { ...state.entries[0]!, id: 'earlier', status: 'running' as const }
  const before = { ...state, entries: [earlier, ...state.entries] }
  const request = chatRemoval(before.rooms[0]!, before.entries)
  const finished = {
    ...earlier,
    status: 'done' as const,
    version: earlier.version + 1,
    result: '后返回的方案',
  }
  const after = { ...state, entries: [finished, ...state.entries] }
  expect(() => apply(after, request, 'delete', 6)).toThrow('重新确认')
  expect(() => apply(after, chatRemoval(after.rooms[0]!, after.entries), 'delete', 7)).not.toThrow()
})
