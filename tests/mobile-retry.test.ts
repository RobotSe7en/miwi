import { SQLiteStore } from '../src/storage/sqlite.ts'
import { testRoom } from '../fixtures/agents.ts'
import { expect, test, vi } from 'vitest'
import { mobileDispatch } from '../src/ui/mobile-dispatch.ts'
import { RoomEngine } from '../src/app/engine.ts'
import type { Request } from '../src/app/public.ts'

const chat = { type: 'chat', roomId: 'home', memberId: 'planner', text: '再确认一下方案' } as const

test('手机回执丢失后，切换收件人或处理其他消息也不会重复投递刚才的私信', async () => {
  const db = new SQLiteStore(':memory:')
  db.transact('init', () => ({ ...testRoom(), revision: 1 }))
  const engine = new RoomEngine(db, vi.fn(), { run: async () => ({ result: '收到' }) })
  const ids: string[] = []
  const send = mobileDispatch(async (request) => {
    ids.push(request.requestId)
    engine.dispatch(request)
    if (ids.length === 1) throw new TypeError('Failed to fetch')
  })
  const direct = { ...chat, contact: true as const }
  try {
    await expect(send(direct)).rejects.toThrow()
    await send({ ...direct, memberId: 'coder', direct: true })
    await send({ ...direct })
    expect.soft(ids[0]).toBe(ids[2])
    expect.soft(db.load().entries.map((e) => e.memberId)).toEqual(['planner', 'coder'])
    await send(direct)
    expect(ids[3]).not.toBe(ids[0])
  } finally {
    db.close()
  }
})

test('已发送却没收到回执时保留请求号并说明送达状态，其他操作不覆盖它', async () => {
  const ids: string[] = []
  const send = mobileDispatch(async (request) => {
    ids.push(request.requestId)
    if (ids.length === 1) throw new SyntaxError('bad JSON')
  })
  await expect(send(chat)).rejects.toThrow(/未确认送达/)
  await send({ type: 'stop', entryId: 'other', roomId: 'home', version: 1 })
  await send({ ...chat })
  expect(ids[2]).toBe(ids[0])
})

test('手机上群负责人变更后，不能沿用一次不同范围的投递编号', async () => {
  const ids: string[] = []
  const send = mobileDispatch(async (request) => {
    ids.push(request.requestId)
    throw new TypeError('offline')
  })
  const mentions = ['planner', 'coder'].map((memberId) => ({ memberId, version: 0 }))
  for (const groupVersion of [1, 1, 2])
    await expect(send({ ...chat, mentions, groupVersion })).rejects.toThrow()
  expect(ids[0]).toBe(ids[1])
  expect(ids[2]).not.toBe(ids[1])
})

test('重试群消息按点名名单和所选原文识别，新选的片段不能误用旧请求', async () => {
  const ids: string[] = []
  const send = mobileDispatch(async (request) => {
    ids.push(request.requestId)
    throw new TypeError('offline')
  })
  const quote = { entryId: 'source', version: 1, text: '甲', part: 'text' as const }
  for (const q of [
    quote,
    { ...quote, text: '乙' },
    { ...quote, text: '乙', part: 'result' as const },
  ])
    await expect(send({ ...chat, quote: q })).rejects.toThrow()
  for (const version of [1, 1, 2])
    await expect(send({ ...chat, mentions: [{ memberId: 'coder', version }] })).rejects.toThrow()
  expect(ids[3]).toBe(ids[4])
  expect(new Set(ids).size).toBe(5)
})

test('电脑已接收但手机断线，手动重试相同消息只投递一次，正常重复发送仍有效', async () => {
  const db = new SQLiteStore(':memory:')
  db.transact('init', () => ({ ...testRoom(), revision: 1 }))
  const run = vi.fn(async () => ({ result: '好的' }))
  const engine = new RoomEngine(db, vi.fn(), { run })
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
    { ...chat, memberId: 'coder' },
    { ...chat, text: '换话题' },
    { ...chat, direct: true },
  ])
    await expect(send(command)).rejects.toThrow()
  expect(new Set(post.mock.calls.map(([r]) => r.requestId)).size).toBe(4)
})

test('手机重试同一引用沿用请求编号，修改来源版本即为新消息', async () => {
  const post = vi.fn(async (_request: Request) => {
    throw new TypeError('offline')
  })
  const send = mobileDispatch(post)
  for (const version of [1, 1, 2])
    await expect(
      send({ ...chat, quote: { entryId: 'q', version, part: 'text', text: '片段' } }),
    ).rejects.toThrow()
  const ids = post.mock.calls.map(([r]) => r.requestId)
  expect(ids[0]).toBe(ids[1])
  expect(ids[1]).not.toBe(ids[2])
})

test('配对事件先于 HTTP 回执到达时直接确认成功，下一条相同消息仍可以发出', async () => {
  const requests: Request[] = []
  const send = mobileDispatch((req) => {
    requests.push(req)
    return new Promise(() => {})
  })
  const first = send(chat)
  const id = requests[0]!.requestId
  send.observe([{ id, roomId: 'elsewhere' }])
  const done = vi.fn()
  void first.then(done)
  await Promise.resolve()
  expect(done).not.toHaveBeenCalled()
  send.observe([{ id, roomId: chat.roomId }])
  expect(await first).toBe(id)
  const second = send(chat)
  expect(requests[1]!.requestId).not.toBe(id)
  send.observe([{ id: requests[1]!.requestId, roomId: chat.roomId }])
  await second
})

test('建群时回执先丢失，重连的投递记录包含新的群版本，重试仅确认。再次改群或编辑不复用', async () => {
  for (const change of ['same', 'owner', 'edit']) {
    const post = vi.fn(async (_request: Request) => {
      throw new TypeError('lost')
    })
    const send = mobileDispatch(post)
    const cmd = {
      ...chat,
      groupVersion: 0,
      mentions: ['planner', 'coder'].map((memberId) => ({ memberId, version: 0 })),
    }
    await expect(send(cmd)).rejects.toThrow(/未确认/)
    const id = post.mock.calls[0]![0].requestId
    send.observe([{ id, roomId: chat.roomId, post: { id, group: true, groupVersion: 1 } }])
    const retried = send({
      ...cmd,
      groupVersion: change === 'owner' ? 2 : 1,
      text: change === 'edit' ? '改了内容' : chat.text,
    })
    if (change === 'same') {
      expect(await retried).toBe(id)
      expect(post).toHaveBeenCalledOnce()
    } else {
      await expect(retried).rejects.toThrow()
      expect(post.mock.calls[1]![0].requestId).not.toBe(id)
    }
  }
})
