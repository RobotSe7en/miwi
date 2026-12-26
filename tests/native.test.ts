import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { NativeHarness } from '../src/harnesses/native/index.ts'
import type { Job } from '../src/app/ports.ts'
import type { Member } from '../src/app/public.ts'

const fixture = fileURLToPath(new URL('../fixtures/native/protocol.mjs', import.meta.url))
const base: Job = {
  id: 'one',
  roomId: 'room',
  memberId: 'test',
  kind: 'chat',
  text: '你好',
  cwd: tmpdir(),
}
function harness(driver: Member['driver'], mode = 'normal') {
  return new NativeHarness({
    id: 'test',
    name: 'test',
    description: '',
    driver,
    canWrite: true,
    executable: process.execPath,
    args: [fixture, driver!, mode],
    model: 'local/model',
  })
}
const run = (adapter: NativeHarness, job: Partial<Job> = {}) =>
  adapter.run({ ...base, ...job }, new AbortController().signal)

describe.each(['codex', 'acp', 'pi'] as const)('%s stdio', (driver) => {
  it('探测不发送任务，回答等到协议最终完成，逐段返回并支持续接', async () => {
    const adapter = harness(driver)
    expect(await adapter.probe()).toBeTruthy()
    const onText = vi.fn()
    const onSession = vi.fn()
    expect(await run(adapter, { onSession, onText })).toBe('第一行\u2028第二行')
    expect(onText.mock.calls.flat().join('')).toBe('第一行\u2028第二行')
    const sessionId = onSession.mock.calls[0]?.[0]
    expect(sessionId).toBeTruthy()
    expect(await run(harness(driver, 'resume'), { sessionId })).toBe('第一行\u2028第二行')
  })
  it('中断发出协议取消，迟到内容不会标记为成功', async () => {
    const cancel = new AbortController()
    const onText = vi.fn(() => cancel.abort())
    await expect(harness(driver, 'wait').run({ ...base, onText }, cancel.signal)).rejects.toThrow()
    expect(onText).toHaveBeenCalledTimes(1)
  })
  it('对端未返回终态就退出时，部分文字不能作为答案', async () => {
    await expect(run(harness(driver, 'drop'))).rejects.toThrow()
  })
})
it('Codex 写入仅限工作副本，审批逐次处理', async () => {
  const onPermission = vi.fn(async (_message: string) => true)
  expect(await run(harness('codex', 'write'), { kind: 'task', onPermission })).toBe('第一行\u2028第二行')
  expect(onPermission).toHaveBeenCalledOnce()
  expect(onPermission.mock.calls[0]?.at(0)).toContain('export.mjs')
})
it('ACP 注入本轮主控工具，拒绝未获授权的写入', async () => {
  await expect(run(harness('acp', 'mcp'), { mcp: { command: '/tool', args: ['lead'] } })).resolves.toBe(
    '第一行\u2028第二行',
  )
})
it('Pi 的 handled 没有启动运行，不能无限等待 settled', async () => {
  await expect(run(harness('pi', 'handled'))).rejects.toThrow()
})

it('探测已取消时不启动外部 CLI', async () => {
  await expect(harness('acp').probe(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})
