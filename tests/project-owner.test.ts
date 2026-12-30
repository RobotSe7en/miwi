import { expect, test } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { commandSchema } from '../src/app/requests.ts'
import { chatReaders, labelsFor, projectLeadId, threadTopic, type Room } from '../src/app/public.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { leadEpoch } from '../src/core/team.ts'
import { lane } from '../src/app/coordination.ts'
import { readingScope } from '../src/core/project-history.ts'

function another() {
  return apply(testRoom(), { type: 'createRoom', name: '新聊天', fromRoomId: 'home' }, 'second', 1)
}
test('仅接管一条聊天，不成为整个项目的负责人。新开聊天沿用显式分工范围，整项目改派后原权限失效', () => {
  let state = another()
  const scoped = {
    type: 'setTeam' as const,
    roomId: 'second',
    scope: 'thread' as const,
    leadId: 'coder',
    team: [{ memberId: 'coder' }],
  }
  state = apply(state, scoped, 'local', 2)
  expect(state.rooms.map(projectLeadId)).toEqual(['planner', 'planner'])
  expect(state.rooms.map((r) => r.leadId)).toEqual(['planner', 'coder'])
  expect(labelsFor(state.rooms[1]!, 'coder')).toContain('聊天负责人')
  expect(labelsFor(state.rooms[1]!, 'planner')).toContain('项目负责人')
  expect(chatReaders(state, state.rooms[1]!)).toEqual(['Antigravity'])
  const before = leadEpoch(state.rooms[1]!)
  state = apply(state, { type: 'createRoom', name: '另一条', fromRoomId: 'second' }, 'third', 3)
  expect(projectLeadId(state.rooms[2]!)).toBe('planner')
  state = apply(state, { ...scoped, scope: 'project' }, 'global', 4)
  expect(state.rooms.map(projectLeadId)).toEqual(['coder', 'coder', 'coder'])
  expect(leadEpoch(state.rooms[1]!)).toBeGreaterThan(before)
})

test('仅改名及仅改聊天分工不转移项目查阅权，即使只剩下单独配置的最后一条聊天', () => {
  const local = {
    type: 'setTeam' as const,
    roomId: 'second',
    scope: 'thread' as const,
    leadId: 'coder',
    team: [{ memberId: 'coder' }],
  }
  let state = apply(another(), local, 'local', 10)
  state = apply(state, { type: 'deleteRoom', roomId: 'home' }, 'remove', 11)
  const before = state.rooms[0]!.authority
  const rename = commandSchema.parse({
    type: 'renameProject',
    roomId: 'second',
    from: state.rooms[0]!.name,
    to: '新名字',
  })
  state = apply(state, rename, 'rename', 12)
  expect(state.rooms[0]!.authority).toBe(before)
  expect(state.rooms[0]!.name).toBe('新名字')
  expect(projectLeadId(state.rooms[0]!)).toBe('planner')
  expect(() => apply(state, rename, 'stale', 13)).toThrow(/项目名称已更新/)
  state = apply(state, { ...local, team: [{ memberId: 'coder', duty: '开发' }] }, 'duty', 14)
  expect(projectLeadId(state.rooms[0]!)).toBe('planner')
  expect(state.rooms[0]!.leadId).toBe('coder')
  state = apply(state, { ...local, scope: 'project' }, 'project', 15)
  expect(projectLeadId(state.rooms[0]!)).toBe('coder')
})

test('项目的查阅名单按项目关联，不遗漏其他接收聊天的助理，不含未指定人选或未分配的助理', () => {
  const s = another()
  s.rooms.push(
    ...['coordinator', 'assistant', 'other', 'empty'].map((id, i) => ({
      id,
      kind: 'coordinator' as const,
      name: ['小夏', '小白', '小维', '待选'][i]!,
      leadId: i === 3 ? '' : 'coder',
      coordinated: i === 1 || i === 3 ? ['second'] : [],
      createdAt: i,
    })),
  )
  expect(chatReaders(s, s.rooms[0]!)).toEqual(['Antigravity', '小夏', '小白'])
})

test('同目录独立打开指定负责人只影响该聊天，不自动获取全项目记录', () => {
  const project = { kind: 'folder' as const, root: '/workspace' }
  const base = testRoom()
  base.rooms[0]!.project = project
  const state = apply(
    base,
    { type: 'createRoom', name: '另开', leadId: 'coder' },
    'second',
    1,
    project,
  )
  expect(state.rooms[1]!.leadId).toBe('coder')
  expect(projectLeadId(state.rooms[1]!)).toBe('planner')
})

test.each([false, true])(
  '手机重试的限制随投递写入数据库，重开后不会复用电脑的查阅身份，单聊 %s',
  (contact) => {
    const dir = mkdtempSync(join(tmpdir(), 'wim-paired-'))
    const path = join(dir, 'work')
    let db = new SQLiteStore(path)
    try {
      const base = testRoom()
      db.transact('seed', (s) => ({ ...base, rooms: [...s.rooms, ...base.rooms], revision: 1 }))
      const chat = commandSchema.parse({
        type: 'chat',
        roomId: 'home',
        memberId: 'planner',
        text: '查同项目的交流',
        ...(contact && { contact: true }),
      })
      db.transact('first', (s) => ({ ...apply(s, chat, 'first', 2), revision: 2 }), chat)
      db.transact('fail', (s) => ({
        ...s,
        entries: s.entries.map((e) => ({ ...e, status: 'failed' as const })),
        revision: 3,
      }))
      const retry = commandSchema.parse({
        type: 'retry',
        roomId: 'home',
        entryId: 'first',
        version: 1,
        paired: true,
      })
      db.transact('retry', (s) => ({ ...apply(s, retry, 'retry', 4), revision: 4 }), retry)
      db.close()
      db = new SQLiteStore(path)
      const state = db.load()
      const room = state.rooms.find((r) => r.id === 'home')!
      const [first, second] = state.entries
      expect(readingScope(room, first!)).toBe('当前项目')
      expect(readingScope(room, second!)).toBeUndefined()
      expect(lane(second!)).toBe(contact ? 'contact-paired' : 'paired')
      expect(second!.post).toEqual(first!.post)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test('项目聊天名可用于跨聊天查找，不与项目名混用，撤销重命名和删除后不留标题', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wim-topic-'))
  const path = join(dir, 'work')
  let db = new SQLiteStore(path)
  try {
    const state = another()
    db.transact('seed', (s) => ({ ...state, rooms: [...s.rooms, ...state.rooms], revision: 1 }))
    const command = commandSchema.parse({
      type: 'renameChat',
      roomId: 'second',
      from: '',
      title: '  产品评审  ',
    })
    const named = db.transact(
      'edit',
      (s) => ({ ...apply(s, command, 'edit', 2), revision: 2 }),
      command,
    )
    expect(named.rooms.find((r) => r.id === 'second')).toMatchObject({
      name: '我的工作区',
      title: '产品评审',
    })
    expect(named.rooms[0]!.title).toBeUndefined()
    db.close()
    db = new SQLiteStore(path)
    expect(db.load().rooms.find((r) => r.id === 'second')!.title).toBe('产品评审')
    expect(() => apply(db.load(), command, 'stale', 3)).toThrow(/名称已更新/)
    const reset = { type: 'renameChat' as const, roomId: 'second', from: '产品评审', title: '' }
    const cleared = db.transact(
      'reset',
      (s) => ({ ...apply(s, reset, 'reset', 4), revision: 3 }),
      reset,
    )
    expect(cleared.rooms.find((r) => r.id === 'second')!.title).toBeUndefined()
    db.transact('again', (s) => ({ ...apply(s, command, 'again', 5), revision: 4 }), command)
    db.transact('delete', (s) => ({
      ...apply(s, { type: 'deleteRoom', roomId: 'second' }, 'delete', 6),
      revision: 5,
    }))
    db.close()
    db = new SQLiteStore(path)
    expect(db.load().rooms.map((r: Room) => r.title)).toEqual([undefined, undefined])
    expect(commandSchema.safeParse({ ...reset, title: '长'.repeat(71) }).success).toBe(false)
    expect(commandSchema.safeParse({ ...reset, title: '两行\n名称' }).success).toBe(false)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('聊天目录和侧栏共用同一首句规则，跳过真实点名而保留正文中的邮件', () => {
  const entry = apply(
    testRoom(),
    {
      type: 'chat',
      memberId: 'planner',
      roomId: 'home',
      text: '@Codex 核对 a@b.cn。再聊',
      mentions: [{ memberId: 'coder', version: 0, start: 0 }],
    },
    'first',
    1,
  ).entries[0]!
  expect(threadTopic(entry)).toBe('核对 a@b.cn')
})

test('同项目的每个群强制使用项目负责人，线程单独分工不改群主，项目改派同步所有群', () => {
  let s = another()
  s.members.push({ ...s.members[1]!, id: 'design', name: '设计' })
  const group = {
    type: 'setChat' as const,
    roomId: 'home',
    memberId: 'planner',
    participants: ['planner', 'coder'],
    version: 0,
  }
  expect(() => apply(s, { ...group, memberId: 'coder' }, 'bad', 1)).toThrow(/项目负责人/)
  expect(() => apply(s, { ...group, participants: ['coder', 'design'] }, 'bad', 1)).toThrow(
    /项目负责人/,
  )
  s = apply(s, group, 'first', 2)
  s = apply(
    s,
    {
      type: 'setTeam',
      roomId: 'second',
      scope: 'thread',
      leadId: 'coder',
      team: [{ memberId: 'coder' }],
    },
    'local',
    3,
  )
  s = apply(
    s,
    {
      type: 'chat',
      roomId: 'second',
      memberId: 'coder',
      text: '请设计看一下',
      mentions: [{ memberId: 'design', version: 0 }],
    },
    'question',
    4,
  )
  expect(s.entries.at(-1)?.memberId).toBe('planner')
  expect(s.entries.at(-1)?.post?.panel?.invited.map((m) => m.memberId)).toEqual(['design'])
  expect(s.rooms[1]?.chat?.participants).toContain('planner')
  s = apply(s, { ...group, roomId: 'second', newChatId: 'third', version: 1 }, 'new', 5)
  expect(s.rooms.map((r) => r.chat?.memberId)).toEqual(['planner', 'planner', 'planner'])
  const update = {
    type: 'setTeam' as const,
    roomId: 'home',
    scope: 'project' as const,
    team: s.members.map((m) => ({ memberId: m.id })),
    leadId: 'design',
  }
  expect(() => apply(s, { ...update, leadId: '' }, 'missing', 5)).toThrow(/项目负责人/)
  const changed = apply(s, update, 'change', 6)
  for (const room of changed.rooms) {
    expect(room.chat?.memberId).toBe(projectLeadId(room))
    expect(room.chat?.memberId).toBe('design')
    expect(room.chat?.participants).toContain('design')
    expect(room.chat?.version).toBe(s.rooms.find((r) => r.id === room.id)!.chat!.version + 1)
    const next = apply(
      changed,
      { type: 'chat', roomId: room.id, memberId: 'coder', text: '进度' },
      'check',
      7,
    )
    expect(next.entries.at(-1)?.memberId).toBe('design')
  }
  expect(changed.entries[0]?.status).toBe('stopped')
  expect(() => apply(changed, { ...group, version: 2 }, 'bad', 8)).toThrow(/项目负责人/)
})

test('未指定负责人仍可单聊，建群和点名转群须先指定项目负责人', () => {
  const s = testRoom()
  s.rooms[0]!.leadId = ''
  const chat = { type: 'chat' as const, roomId: 'home', memberId: 'coder', text: '请看' }
  expect(apply(s, chat, 'one', 1).entries[0]?.memberId).toBe('coder')
  expect(() =>
    apply(s, { ...chat, mentions: [{ memberId: 'planner', version: 0 }] }, 'two', 2),
  ).toThrow(/项目负责人/)
  expect(() =>
    apply(
      s,
      {
        type: 'setChat',
        roomId: 'home',
        memberId: 'planner',
        participants: ['planner', 'coder'],
        version: 0,
      },
      'three',
      3,
    ),
  ).toThrow(/项目负责人/)
})

test('旧版自定义群负责人在重新打开数据库时统一到项目负责人，保留记录和单聊，重复启动不再改变版本', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wim-owner-')),
    file = join(dir, 'db')
  let db = new SQLiteStore(file)
  try {
    let s = another()
    s.members.push({ ...s.members[1]!, id: 'design' })
    s.rooms[0]!.chat = { memberId: 'coder', version: 4, participants: ['coder', 'design'] }
    s.rooms[1]!.chat!.memberId = 'coder'
    s.entries = [
      {
        id: 'old',
        memberId: 'coder',
        roomId: 'home',
        version: 1,
        createdAt: 1,
        updatedAt: 2,
        status: 'done',
        text: '旧提问',
        result: '旧记录',
        error: '',
        post: { id: 'old', group: true, groupVersion: 4 },
      },
    ]
    db.transact('old', () => ({ ...s, revision: 1 }))
    for (let i = 0; i < 2; i++) {
      db.close()
      db = new SQLiteStore(file)
      const loaded = db.load()
      expect(loaded.rooms.find((r) => r.id === 'home')?.chat).toMatchObject({
        memberId: 'planner',
        version: 5,
        joined: { planner: 5, coder: 5, design: 5 },
      })
      expect(loaded.rooms.find((r) => r.id === 'second')?.chat?.memberId).toBe('coder')
      expect(loaded.entries[0]?.result).toBe('旧记录')
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
