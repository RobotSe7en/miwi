import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { commandSchema } from '../src/app/requests.ts'
import { chatReaders } from '../src/core/project-history.ts'
import { initialSnapshot } from '../src/app/ports.ts'
const project = { kind: 'folder' as const, root: '/one' }
const team = [{ memberId: 'planner' }, { memberId: 'coder' }]
const set = { type: 'setTeam' as const, roomId: 'home', team, leadId: 'planner' }
test('同一目录每个聊天共用一个项目负责人，设置不会隐式扩大单个聊天的权限', () => {
  const base = testRoom()
  base.rooms[0]!.project = project
  const a = apply(base, { type: 'createRoom', name: 'same', leadId: 'coder' }, 'same', 1, project)
  expect(a.rooms[1]?.leadId).toBe('planner')
  const b = apply(a, set, 'team', 2)
  expect(b.rooms.every((r) => r.authoritySeq === 0)).toBe(true)
  expect(commandSchema.safeParse({ ...set, scope: 'thread' }).success).toBe(false)
  const c = apply(b, { ...set, leadId: 'coder' }, 'owner', 3)
  expect(c.rooms.map((r) => r.leadId)).toEqual(['coder', 'coder'])
  expect(c.rooms.every((r) => r.authoritySeq === 1)).toBe(true)
  expect(() =>
    apply(
      c,
      { type: 'chat', roomId: 'home', memberId: 'planner', chatVersion: 0, text: 'old' },
      'old',
      4,
    ),
  ).toThrow()
})
test('只有减少助理范围才使旧调用者失效，查阅范围按项目归属和内置编号决定', () => {
  let s = apply(testRoom(), { type: 'createRoom', name: 'other' }, 'other', 1)
  s = apply(
    { ...s, rooms: [...s.rooms, ...initialSnapshot().rooms] },
    { type: 'setScope', roomId: 'coordinator', leadId: 'planner', name: '默认', projects: [] },
    'a',
    2,
  )
  s = apply(
    s,
    { type: 'createCoordinator', name: '小维', leadId: 'coder', projects: ['home'] },
    'custom',
    3,
  )
  expect(chatReaders(s, s.rooms[0]!)).toEqual(['Antigravity', '默认', '小维'])
  expect(chatReaders(s, s.rooms[1]!)).toEqual(['Antigravity', '默认'])
  const scope = { type: 'setScope', roomId: 'custom', projects: ['home', 'other'] } as const
  const added = apply(s, { ...scope, projects: [...scope.projects] }, 'plus', 4)
  expect(added.rooms.at(-1)?.authoritySeq).toBe(0)
  expect(
    apply(added, { ...scope, projects: ['other'] }, 'minus', 5).rooms.at(-1)?.authoritySeq,
  ).toBe(1)
})
test('单聊内容不能通过调整收件人或加群直接共享', () => {
  const dm = apply(
    testRoom(),
    { type: 'createRoom', name: 'private', fromRoomId: 'home', memberId: 'coder', dm: true },
    'private',
    1,
  )
  const s = apply(
    dm,
    { type: 'chat', roomId: 'private', memberId: 'coder', text: '私信' },
    'one',
    2,
  )
  expect(() =>
    apply(
      s,
      {
        type: 'setChat',
        roomId: 'private',
        memberId: 'planner',
        version: 1,
        participants: ['planner', 'coder'],
      },
      'leak',
      3,
    ),
  ).toThrow()
  const group = apply(
    s,
    {
      type: 'setChat',
      roomId: 'private',
      memberId: 'planner',
      version: 1,
      participants: ['planner', 'coder'],
      newChatId: 'group',
    },
    'ok',
    4,
  )
  expect(group.rooms.map((r) => r.kind)).toEqual(['chat', 'dm', 'group'])
  expect(group.entries[0]?.roomId).toBe('private')
})
