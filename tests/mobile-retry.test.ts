import { expect, test, vi } from 'vitest'
import { mobileDispatch } from '../src/ui/mobile-dispatch.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { RoomEngine } from '../src/app/engine.ts'
import type { Request } from '../src/app/public.ts'

const chat = { type: 'chat', roomId: 'demo', memberId: 'sage', text: '再确认一下方案' } as const

test('电脑已接收但手机断线，手动重试相同消息只投递一次，正常重复发送仍有效', async () => {
  const db = new SQLiteStore(':memory:')
  const run = vi.fn(async () => '好的')
  const engine = new RoomEngine(
    db,
    () => ({ run }),
    () => {},
  )
  const post = vi.fn(async (request: Request) => {
    engine.dispatch(request)
    if (post.mock.calls.length === 1) throw new TypeError('connection lost')
  })
  const send = mobileDispatch(post)
  try {
    await expect(send(chat)).rejects.toThrow()
    expect(post).toHaveBeenCalledOnce()
    await send({ ...chat })
    expect(run).toHaveBeenCalledOnce()
    await send(chat)
    expect(run).toHaveBeenCalledTimes(2)
  } finally {
    db.close()
  }
})

test('重试改变收件人、正文或授权时必须分配新请求编号', async () => {
  const post = vi.fn(async (_request: Request) => {
    throw new TypeError('offline')
  })
  const send = mobileDispatch(post)
  for (const command of [
    chat,
    { ...chat, memberId: 'forge' },
    { ...chat, text: '换话题' },
    { ...chat, direct: true },
  ])
    await expect(send(command)).rejects.toThrow()
  expect(new Set(post.mock.calls.map(([r]) => r.requestId)).size).toBe(4)
})
