import { afterEach, expect, test, vi } from 'vitest'
import { LiveSessions } from '../src/host/live-sessions.ts'
import type { LiveSession } from '../src/app/ports.ts'

function idle(sessionId: string) {
  let available = true
  return {
    sessionId,
    get available() {
      return available
    },
    append: vi.fn(async () => sessionId),
    close: vi.fn(() => {
      available = false
    }),
  } satisfies LiveSession
}
afterEach(() => {
  vi.useRealTimers()
})

test('收回闲置最久的空闲连接，取出后等待超时不影响正在工作的进程', () => {
  vi.useFakeTimers()
  const pool = new LiveSessions(2, 3000)
  const a = idle('a'),
    b = idle('b'),
    c = idle('c')
  pool.park('a', 'one', a)
  pool.park('b', 'two', b)
  pool.park('c', 'three', c)
  expect(a.close).toHaveBeenCalledOnce()
  expect(pool.take('b')?.session).toBe(b)
  expect(pool.take('b')).toBeUndefined()
  vi.advanceTimersByTime(3001)
  expect(c.close).toHaveBeenCalledOnce()
  expect(b.close).not.toHaveBeenCalled()
})

test('电脑唤醒时即使计时器还没执行，也不会继续使用超时或已断开的会话', () => {
  vi.useFakeTimers()
  const pool = new LiveSessions(2, 3000)
  const a = idle('a'),
    b = idle('b')
  pool.park('a', 'one', a)
  pool.park('b', 'two', b)
  b.close()
  expect(pool.take('b')).toBeUndefined()
  vi.setSystemTime(Date.now() + 60_000)
  expect(pool.ready('a')).toBeFalsy()
  expect(pool.take('a')).toBeUndefined()
  expect(a.close).toHaveBeenCalledOnce()
})

test('同一会话每轮只保留一个新连接，旧连接计时器不得提前清掉它', () => {
  vi.useFakeTimers()
  const pool = new LiveSessions(1, 3000)
  const a = idle('a'),
    b = idle('b')
  pool.park('same', 'one', a)
  vi.advanceTimersByTime(2000)
  pool.park('same', 'two', b)
  vi.advanceTimersByTime(1000)
  expect(a.close).toHaveBeenCalledOnce()
  expect(pool.ready('same')).toBeTruthy()
  pool.retain((source) => source === 'one')
  expect(b.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
