import { test, expect } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { nativeReadOnly, nextReady, queuedBlockers } from '../src/core/scheduling.ts'
import { messageEntry } from '../src/core/chat.ts'

// This simulated host has no process-level protection for ACP.
const limited = ['codex'] as const

test.each(['opinion', 'respond'] as const)('%s 只读能力来自适配器，同一目录四种角色无需 Codex 也能并发', (role) => {
  const { members, rooms } = testRoom()
  const room = rooms[0]!
  room.project = { kind: 'folder', root: '/example' }
  const drivers = ['acp', 'claude', 'copilot', 'pi'] as const
  const team = [...drivers, 'acp' as const].map((driver, i) => ({
    ...members[0]!, driver, id: 'reader-' + i,
  }))
  const panel = {
    rootId: 'question', ownerId: 'owner', ownerVersion: 0,
    invited: team.map((m) => ({ memberId: m.id, version: 0 })),
  }
  const post = { id: panel.rootId, group: true, panel }
  const queue = team.map((member, i) => ({
    ...messageEntry(room, member, 'review-' + i, '', 1, { post }),
    role,
  }))
  queue[0]!.status = 'running'
  expect(nextReady([queue[0]!,queue[4]!], team, drivers)).toBe(queue[4])
  expect(queuedBlockers(queue, team, drivers).size).toBe(0)
  expect(nextReady(queue, team, [])).toBeUndefined()
  for (const entry of queue.slice(1, 4)) {
    expect(nextReady(queue, team, drivers)).toBe(entry)
    entry.status = 'running'
  }
  expect(nextReady(queue, team, drivers)).toBeUndefined()
  queue[1]!.status = 'done'
  expect(nextReady(queue, team, drivers)).toBe(queue[4])
  const writing = { ...queue[4]!, role: 'individual' as const }
  expect(nextReady([queue[0]!, writing], team, drivers)).toBeUndefined()
  expect(nextReady([{ ...queue[0]!, status: 'stopping' }, queue[4]!], team, drivers)).toBeUndefined()
  const different = team.map(m => m.id === 'reader-4' ? { ...m, home: '/other' } : m)
  expect(nextReady([queue[0]!,queue[4]!], different, drivers)).toBeUndefined()
})

test.each(['opinion', 'respond'] as const)(
  '%s 同一条讨论的 Antigravity 与只读 Codex 共享目录，不受点名顺序影响',
  (role) => {
    const { members, rooms } = testRoom()
    const room = rooms[0]!
    room.project = { kind: 'folder', root: '/example' }
    const panel = {
      rootId: 'question', ownerId: 'planner', ownerVersion: 0,
      invited: members.map((m) => ({ memberId: m.id, version: 0 })),
    }
    const post = { id: role === 'opinion' ? 'question' : 'followup', group: true, panel }
    const a = messageEntry(room, members[0]!, 'a', '', 1, { post })
    const b = messageEntry(room, members[1]!, 'b', '', 1, { post })
    a.role = b.role = role
    expect(nativeReadOnly(a, members[0], limited)).toBe(false)
    expect(nativeReadOnly(b, members[1], limited)).toBe(true)
    for (const [first, second] of [[a,b], [b,a]] as const) {
      const active = { ...first, status: 'running' as const }
      const entries = [active, second]
      expect(nextReady(entries, members, limited)).toBe(second)
      expect(queuedBlockers(entries, members, limited).has(second.id)).toBe(false)
      for (const status of ['unknown', 'stopping'] as const)
        expect(nextReady([{ ...active, status }, second], members, limited)).toBeUndefined()
      for (const blocked of [
        { ...second, post: { ...post, id: 'unrelated' } },
        { ...second, roomId: 'other' },
        { ...second, role: 'individual' as const },
        { ...second, memberId: active.memberId },
      ]) {
        expect(nextReady([active, blocked], members, limited)).toBeUndefined()
        expect(queuedBlockers([active, blocked], members, limited).get(second.id)).toBe(active)
      }
    }
    const other = { ...members[0]!, id: 'another-acp' }
    const busy = { ...a, status: 'running' as const }
    const third = { ...b, memberId: other.id }
    expect(nextReady([busy, third], [...members, other], limited)).toBeUndefined()
    // A read-only participant never releases the lock for ordinary writers.
    const writing = { ...third, post: undefined, role: undefined }
    expect(nextReady([busy, { ...b, status: 'running' }, writing], [...members, other], limited)).toBeUndefined()
  },
)

test('同轮四人可同时查项目，排队等待目录的第二位可写成员不挡住只读成员', () => {
  const { members, rooms } = testRoom()
  const room = rooms[0]!
  room.project = { kind: 'folder', root: '/example' }
  const team = [
    members[0]!,
    { ...members[0]!, id: 'another-acp' },
    ...Array.from({ length: 4 }, (_, i) => ({ ...members[1]!, id: 'reader-' + i })),
  ]
  const panel = {
    rootId: 'question', ownerId: 'owner', ownerVersion: 0,
    invited: team.map((m) => ({ memberId: m.id, version: 0 })),
  }
  const post = { id: panel.rootId, group: true, panel }
  const queue = team.map((member, i) => ({
    ...messageEntry(room, member, 'review-' + i, '', 1, { post }),
    role: 'opinion' as const,
  }))
  const take = () => {
    const next = nextReady(queue, team, limited)
    if (next) next.status = 'running'
    return next?.memberId
  }
  expect(take()).toBe('planner')
  const waits = queuedBlockers(queue, team, limited)
  expect(waits.get(queue[1]!.id)).toBe(queue[0])
  expect(waits.has(queue[2]!.id)).toBe(false)
  expect([take(), take(), take()]).toEqual(['reader-0', 'reader-1', 'reader-2'])
  expect(take()).toBeUndefined()
  queue[0]!.status = 'done'
  expect(take()).toBe('another-acp')
  queue[2]!.status = 'done'
  expect(take()).toBe('reader-3')
})

test('不同轮只有原生只读讨论能共用项目目录，沿用原权限的成员和写入仍排队', () => {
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
  expect(nextReady([a, b], members, limited)).toBe(b)
  for (const status of ['unknown', 'stopping'] as const)
    expect(nextReady([{ ...a, status }, b], members, limited)).toBeUndefined()
  expect(nextReady([a, { ...b, role: 'individual' }], members, limited)).toBeUndefined()
  expect(nextReady([a, { ...b, memberId: 'planner' }], members, limited)).toBeUndefined()
})
