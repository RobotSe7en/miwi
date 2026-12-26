import { test, expect } from 'vitest'
import { initialSnapshot } from '../src/app/ports.ts'
import { apply } from '../src/app/commands.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { changes } from '../src/app/updates.ts'

const info = { root: '/work', head: 'abc', branch: 'main', dirty: false }
const base = initialSnapshot()
const member = {
  type: 'addMember' as const,
  name: '独立成员',
  driver: 'local' as const,
  model: 'custom',
  canWrite: true,
}
const state = () => apply(base, member, 'user', 1)
const draft = { type: 'draft' as const, memberId: 'user', roomId: 'demo', text: '增加筛选' }
test('成员配置返回成员列表，绑定角色不修改之前的消息', () => {
  const first = state()
  expect('members' in changes(base, first)).toBe(true)
  const next = apply(
    first,
    { type: 'roles', roomId: 'demo', leadId: 'user', executorId: 'user' },
    'set',
    2,
  )
  expect(next.rooms[0]).toMatchObject({ leadId: 'user', executorId: 'user' })
  expect(() => apply(next, { type: 'archive', memberId: 'user' }, 'archive', 3)).toThrow()
  expect(() => apply(first, draft, 'task', 2)).toThrow(/Git/)
})
test('归档成员保留历史且不能再接收消息，按账号与成员区分', () => {
  const first = apply(
    state(),
    { type: 'chat', roomId: 'demo', memberId: 'user', text: '独立讨论', direct: true },
    'case',
    2,
  )
  const last = apply(
    { ...first, entries: first.entries.map((e) => ({ ...e, status: 'done' })) },
    { type: 'archive', memberId: 'user' },
    'archive',
    3,
  )
  expect(last.entries[0]?.direct).toBe(true)
  expect(() =>
    apply(last, { type: 'chat', roomId: 'demo', memberId: 'user', text: 'test' }, 'new', 4),
  ).toThrow()
})
test('一个实际 Git 仓库只允许一个写者，即使不同项目名称或成员', () => {
  const prepared = apply(state(), draft, 'test', 2, info)
  const task = prepared.entries[0]!
  expect(task.project?.head).toBe('abc')
  expect(
    nextReady([
      { ...task, status: 'running' },
      { ...task, id: 'other', roomId: 'second', memberId: 'forge', status: 'queued' },
    ]),
  ).toBeUndefined()
})
test('SQLite persists profiles, project, reply target and changes', () => {
  const db = new SQLiteStore(':memory:')
  const prepared = apply(state(), { ...draft, reportTo: 'sage' }, 'task', 2, info)
  const ready = {
    ...prepared,
    revision: 1,
    entries: prepared.entries.map((e) => ({
      ...e,
      changes: { diff: 'test', files: ['中文.ts'] },
      worktree: '/path',
    })),
  }
  expect(db.transact('a', () => ready)).toEqual(ready)
  db.close()
})

test('成员更新和删除项目只发送必要数据，不重传其他项目的消息和补丁', async () => {
  const { receive } = await import('../src/ui/state.ts')
  const chat = apply(
    base,
    { type: 'chat', roomId: 'demo', memberId: 'sage', text: '保留的历史消息' },
    'msg',
    1,
  )
  const current = apply(chat, { type: 'createRoom', name: '另一个项目' }, 'other', 2)
  const added = apply(current, member, 'new', 3)
  const delta = changes(current, added)
  expect(delta.entries).toEqual([])
  expect(receive(current, delta)).toEqual(added)
  const deleted = apply(added, { type: 'deleteRoom', roomId: 'other' }, 'delete', 4)
  const removed = changes(added, deleted)
  expect(removed.entries).toEqual([])
  expect(receive(added, removed)).toEqual(deleted)
})
