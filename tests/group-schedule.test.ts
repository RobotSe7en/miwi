import { test, expect } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { messageEntry } from '../src/core/chat.ts'
test('只有原生只读讨论能共用项目目录，沿用原权限的成员和写入仍排队', () => {
  const { members, rooms } = testRoom()
  const room = rooms[0]!
  room.project = { kind: 'folder', root: '/example' }
  const other = { ...members[1]!, id: 'second' }
  members.push(other)
  const a = messageEntry(room, members[1]!, 'a', '', 1)
  a.role = 'opinion'
  a.status = 'running'
  const b = messageEntry(room, other, 'b', '', 2)
  b.role = 'moderate'
  expect(nextReady([a, b], members)).toBe(b)
  for (const status of ['unknown', 'stopping'] as const)
    expect(nextReady([{ ...a, status }, b], members)).toBeUndefined()
  expect(nextReady([a, { ...b, role: 'individual' }], members)).toBeUndefined()
  expect(nextReady([a, { ...b, memberId: 'planner' }], members)).toBeUndefined()
})
