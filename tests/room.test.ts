import { afterEach, describe, expect, it } from 'vitest'
import type { Command, Entry } from '../src/app/public.ts'
import type { Harness, Job } from '../src/app/ports.ts'
import { changes } from '../src/app/updates.ts'
import { receive } from '../src/ui/state.ts'
import { RoomEngine } from '../src/app/engine.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

class Controlled implements Harness {
  deliveries: {
    job: Job
    signal: AbortSignal
    done: (result: string) => void
    fail: (e: Error) => void
  }[] = []
  run(job: Job, signal: AbortSignal) {
    return new Promise<string>((done, fail) => this.deliveries.push({ job, signal, done, fail }))
  }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
const ref = (entry: Entry) => ({ roomId: entry.roomId, entryId: entry.id, version: entry.version })
const draft = { type: 'draft', memberId: 'forge', roomId: 'demo', text: '保留中文表头' } as const
const chat = { type: 'chat', memberId: 'sage', roomId: 'demo', text: '@Forge 只讨论' } as const
const stores: SQLiteStore[] = []
function setup() {
  const harness = new Controlled()
  const store = new SQLiteStore(':memory:')
  stores.push(store)
  const engine = new RoomEngine(
    store,
    () => harness,
    () => {},
  )
  engine.start()
  const send = (command: Command, requestId = crypto.randomUUID() as string) =>
    engine.dispatch({ requestId, command })
  const entries = () => store.load().entries
  function approve() {
    const entry = send(draft).entries.at(-1)!
    send({ type: 'approve', ...ref(entry) })
    return entries().at(-1)!
  }
  return { engine, store, harness, send, entries, approve }
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

describe('从讨论到验收', () => {
  it('在批准前可以修改，拒绝旧版本，双击和请求重放只派发一次', () => {
    const { send, harness } = setup()
    const old = send(draft).entries[0]!
    const next = send({ type: 'edit', ...ref(old), memberId: 'forge', text: '空数据也保留表头' })
      .entries[0]!
    expect(harness.deliveries).toHaveLength(0)
    expect(() => send({ type: 'approve', ...ref(old) })).toThrow()
    const id = crypto.randomUUID()
    const approve = { type: 'approve', ...ref(next) } as const
    send(approve, id)
    send(approve, id)
    expect(() => send(approve)).toThrow()
    expect(harness.deliveries.map((d) => d.job.text)).toEqual(['空数据也保留表头'])
  })
  it('忙时排队，其他成员继续讨论，正文中的 @ 没有派发权', async () => {
    const { send, entries, harness, approve } = setup()
    approve()
    send({ ...chat, memberId: 'forge' })
    send(chat)
    expect(entries().map((e) => e.status)).toEqual(['running', 'queued', 'running'])
    expect(harness.deliveries.map((d) => d.job.memberId)).toEqual(['forge', 'sage'])
    harness.deliveries[0]!.done('检查完成')
    await tick()
    expect(entries().map((e) => e.status)).toEqual(['review', 'running', 'running'])
    send({ type: 'accept', ...ref(entries()[0]!) })
    expect(entries()[0]!.status).toBe('accepted')
  })
  it('停止后隔离晚到结果，重试生成新草稿，队列中的消息可以撤回', async () => {
    const { send, entries, harness, approve } = setup()
    const task = approve()
    send({ ...chat, memberId: 'forge' })
    send({ type: 'stop', ...ref(entries()[1]!) })
    send({ type: 'stop', ...ref(task) })
    expect(harness.deliveries[0]!.signal.aborted).toBe(true)
    expect(entries()[0]!.status).toBe('stopping')
    harness.deliveries[0]!.done('迟到的成功')
    await tick()
    expect(entries()[0]).toMatchObject({ status: 'stopped', result: '' })
    send({ type: 'retry', ...ref(entries()[0]!) })
    expect(entries().at(-1)).toMatchObject({ status: 'draft', originId: task.id })
    expect(harness.deliveries).toHaveLength(1)
  })
  it('不能给只读成员派写任务，换主控不会改老消息，拒绝跨项目操作', () => {
    const { send, entries } = setup()
    expect(() => send({ ...draft, memberId: 'sage' })).toThrow()
    send(chat)
    send({ type: 'setLead', roomId: 'demo', memberId: 'forge' })
    const other = send({ type: 'createRoom', name: '另一个项目' }).rooms.at(-1)!
    expect(entries()[0]!.memberId).toBe('sage')
    expect(() => send({ type: 'stop', ...ref(entries()[0]!), roomId: other.id })).toThrow()
  })
  it('程序重启后把在途写入标为待核对，不自动重发，不放行下一笔写入', () => {
    const { approve, store, entries } = setup()
    approve()
    approve()
    const fresh = new Controlled()
    const engine = new RoomEngine(
      store,
      () => fresh,
      () => {},
    )
    engine.start()
    expect(entries().map((e) => e.status)).toEqual(['unknown', 'queued'])
    expect(fresh.deliveries).toHaveLength(0)
    engine.dispatch({
      requestId: crypto.randomUUID(),
      command: { type: 'resolve', ...ref(entries()[0]!) },
    })
    expect(fresh.deliveries).toHaveLength(1)
    expect(fresh.deliveries[0]!.job.id).toBe(entries()[1]!.id)
  })
  it('只传变化的记录，旧消息不再随任务更新发送', () => {
    const { send, store } = setup()
    const first = send(chat)
    const pending = send(draft)
    const delta = changes(first, pending)
    expect(delta.rooms).toHaveLength(0)
    expect(delta.entries).toEqual([pending.entries[1]])
    expect(receive(first, delta)).toEqual(pending)
    const current = send({
      type: 'edit',
      ...ref(pending.entries[1]!),
      memberId: 'forge',
      text: '新要求',
    })
    const updated = receive(pending, changes(pending, current))
    expect(updated).toEqual(store.load())
    expect(updated!.entries[0]).toBe(first.entries[0])
  })
  it('执行器失败可见且不阻塞后续对话', async () => {
    const { send, entries, harness } = setup()
    send(chat)
    send(chat)
    harness.deliveries[0]!.fail(new Error('模拟断连'))
    await tick()
    expect(entries()[0]).toMatchObject({ status: 'failed', error: '模拟断连' })
    expect(harness.deliveries).toHaveLength(2)
  })
})
