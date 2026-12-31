import { test } from 'vitest'
import assert from 'node:assert/strict'
import { assistantActivity } from '../src/ui/assistant-activity.ts'

test('同一角色负责两个助理时，授权和提醒只显示在发起委托的助理旁', () => {
  const threads = [
    { room: { id: 'first' }, active: 'running' as const },
    { room: { id: 'second' }, active: undefined },
    { room: { id: 'quiet' }, active: undefined },
  ]
  const deliveries = [
    { masterRoomId: 'first', status: 'userInput' },
    { masterRoomId: 'second', status: 'permission' },
    { masterRoomId: 'first', status: 'running' },
    { masterRoomId: 'quiet', status: 'done' },
    { masterRoomId: 'removed', status: 'queued' },
  ]
  const result = assistantActivity(threads, deliveries.values(), new Set<string>())
  assert.equal(result.get('first'), '待回复')
  assert.equal(result.get('second'), '待授权')
  assert.ok(!result.has('quiet') && !result.has('removed'))
  assert.deepEqual(assistantActivity(threads, deliveries.reverse(), new Set(['second'])), result)
})

test('助理自己的状态和跨项目交接合并，权限、答复、核对优先于普通进度', () => {
  const rows = [
    { room: { id: '1' }, active: 'running' as const, needsReply: 'job' },
    { room: { id: '2' }, active: undefined, needsCheck: true },
    { room: { id: '3' }, active: undefined },
    { room: { id: '4' }, active: undefined },
    { room: { id: '5' }, active: 'running' as const },
  ]
  const result = assistantActivity(
    rows,
    [
      { masterRoomId: '2', status: 'stopping' },
      { masterRoomId: '3', status: 'queued' },
      { masterRoomId: '4', status: 'unknown' },
    ],
    new Set(['1']),
  )
  assert.deepEqual(Object.fromEntries(result), {
    '1': '待授权',
    '2': '待核对',
    '3': '排队中',
    '4': '待核对',
    '5': '运行中',
  })
})

test('助理区分排队、执行和停止，多个任务按状态汇总且不受遍历顺序影响', () => {
  const threads = [
    { room: { id: 'waiting' }, active: 'queued' },
    { room: { id: 'stopping' }, active: 'stopping' },
    { room: { id: 'mixed' }, active: 'running' },
    { room: { id: 'project' } },
  ] as const
  const jobs = [
    { masterRoomId: 'mixed', status: 'queued' },
    { masterRoomId: 'project', status: 'stopping' },
    { masterRoomId: 'project', status: 'queued' },
  ]
  for (const rows of [jobs, [...jobs].reverse()]) {
    assert.deepEqual(Object.fromEntries(assistantActivity(threads, rows, new Set())), {
      waiting: '排队中',
      stopping: '正在停止',
      mixed: '运行中',
      project: '正在停止',
    })
  }
})
