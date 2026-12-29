import { test, expect, vi } from 'vitest'
import { discussionWatch } from '../src/host/discussion-watch.ts'
test('无进展三分钟提醒，十分钟取消；重复活动也重置，等待授权不计时', () => {
  vi.useFakeTimers()
  try {
    const warn = vi.fn(),
      abort = vi.fn()
    const timer = discussionWatch(warn, abort)
    vi.advanceTimersByTime(179000)
    timer.touch()
    vi.advanceTimersByTime(179000)
    expect(warn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(warn).toHaveBeenCalledOnce()
    timer.pause()
    timer.touch()
    vi.advanceTimersByTime(800000)
    expect(abort).not.toHaveBeenCalled()
    timer.resume()
    vi.advanceTimersByTime(599999)
    expect(abort).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(abort).toHaveBeenCalledOnce()
    timer.close()
  } finally {
    vi.useRealTimers()
  }
})
