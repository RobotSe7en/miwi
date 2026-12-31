import { test, expect, vi } from 'vitest'
import { Interactions } from '../src/host/interactions.ts'
import type { LiveEvent } from '../src/app/public.ts'

test('重连保留创建高权限角色的确认，后续程序请求仍然只授权一次', async () => {
  const events: LiveEvent[] = []
  const requests = new Interactions((event) => events.push(event))
  const { signal } = new AbortController()
  const prompt = { action: 'create_role', description: '为架构师开启完全访问' } as const
  const creation = requests.ask('entry', prompt, signal)
  const command = requests.ask('entry', '查看目录', signal)
  requests.replay()
  const question = events.at(-1)!
  expect(question).toMatchObject({ type: 'permission', ...prompt })
  if (question.type !== 'permission') throw Error()
  requests.answer('entry', false, question.requestId)
  expect(await creation).toBe(false)
  expect(events.at(-1)).toMatchObject({ type: 'permission', description: '查看目录' })
  expect(events.at(-1)).not.toHaveProperty('action')
  requests.cancel('entry')
  expect(await command).toBe(false)
})

test('重连重放当前权限，两端只能作答一次，旧回复不能授权后一次请求', async () => {
  const events: LiveEvent[] = []
  const requests = new Interactions((event) => events.push(event))
  const abort = new AbortController()
  const first = requests.ask('entry', 'first', abort.signal)
  requests.replay()
  expect(events[0]).toEqual(events[1])
  const question = events[0]!
  if (question.type !== 'permission') throw Error()
  requests.answer('entry', true, question.requestId)
  expect(await first).toBe(true)
  const next = requests.ask('entry', 'next', abort.signal)
  expect(() => requests.answer('entry', true, question.requestId)).toThrow()
  abort.abort()
  expect(await next).toBe(false)
  expect(events.at(-1)?.type).toBe('answered')
})

test('同一程序并发的原生请求须逐次响应。等待期间均不替用户作答，第一项的重复点击无效', async () => {
  vi.useFakeTimers()
  const events: LiveEvent[] = []
  const permissions = new Interactions((e) => events.push(e))
  const signal = new AbortController().signal
  const current = () =>
    events
      .filter((e): e is Extract<LiveEvent, { type: 'permission' }> => e.type === 'permission')
      .at(-1)!
  try {
    const first = permissions.ask('one', '查看目录', signal)
    const second = permissions.ask('one', '运行测试', signal)
    expect(events).toHaveLength(1)
    const { requestId } = current()
    await vi.advanceTimersByTimeAsync(300_000)
    permissions.answer('one', true, requestId)
    expect(await first).toBe(true)
    expect(current().description).toBe('运行测试')
    expect(() => permissions.answer('one', true, requestId)).toThrow()
    await vi.advanceTimersByTimeAsync(300_000)
    const next = current()
    permissions.replay()
    expect(events.at(-1)).toEqual(next)
    permissions.answer('one', false, next.requestId)
    expect(await second).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
test('程序可以撤回正在展示或仍在排队的请求，不影响其余请求', async () => {
  const events: LiveEvent[] = []
  const permissions = new Interactions((e) => events.push(e))
  const session = new AbortController()
  const revoke = [new AbortController(), new AbortController()]
  const first = permissions.ask('entry', 'first', session.signal, revoke[0]!.signal)
  const old = events[0]!
  if (old.type !== 'permission') throw Error()
  const second = permissions.ask('entry', 'second', session.signal, revoke[1]!.signal)
  const third = permissions.ask('entry', 'third', session.signal)
  revoke[1]!.abort()
  expect(events).toHaveLength(1)
  revoke[0]!.abort()
  expect(events.at(-1)).toMatchObject({ type: 'permission', description: 'third' })
  expect(() => permissions.answer('entry', true, old.requestId)).toThrow('已结束')
  const question = events.at(-1)!
  if (question.type !== 'permission') throw Error()
  permissions.answer('entry', true, question.requestId)
  expect(await Promise.all([first, second, third])).toEqual([false, false, true])
  expect(events.at(-1)).toEqual({ type: 'answered', entryId: 'entry' })
  expect(await permissions.ask('entry', 'retired', session.signal, revoke[0]!.signal)).toBe(false)
  const count = events.length
  permissions.replay()
  expect(events).toHaveLength(count)
})

test('停止时取消整个回合的原生请求，不能在下一回合重放', async () => {
  const events: LiveEvent[] = []
  const permissions = new Interactions((e) => events.push(e))
  const controller = new AbortController()
  const both = [permissions.ask('one', 'a', controller.signal), permissions.ask('one', 'b', controller.signal)]
  controller.abort()
  expect(await Promise.all(both)).toEqual([false, false])
  permissions.replay()
  expect(events.map((e) => e.type)).toEqual(['permission', 'answered'])
})
