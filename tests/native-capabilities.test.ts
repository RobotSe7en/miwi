import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import type { Member } from '../src/app/public.ts'
import type { NativeFact } from '../src/app/ports.ts'
import { NativeHarness } from '../src/harnesses/native/index.ts'
import { inspectMember, inspectNative } from '../src/host/capabilities.ts'
const sample = fileURLToPath(new URL('./native-probe.mjs', import.meta.url))
const dirs: string[] = []
function newMember(mode = 'ok'): Member {
  const home = mkdtempSync(join(tmpdir(), 'rr-probe-'))
  dirs.push(home)
  writeFileSync(join(home, 'subject'), 'subject-a')
  return {
    id: home,
    name: 'test',
    description: 'test',
    driver: 'codex',
    canWrite: true,
    home,
    executable: process.execPath,
    args: [sample, mode],
    model: 'verified-model',
  }
}
const inspect = (member: Member) => inspectMember(member, new NativeHarness(member))
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
test('能力检查不发提示，身份或配置变化使探测结论失效，桌面工具只作提示', async () => {
  const member = newMember()
  const first = await inspect(member)
  expect(first).toMatchObject({ available: true, writable: true })
  expect(first.detail).toContain('Chrome')
  expect(JSON.stringify(first)).not.toMatch(/nobody@|no raw logs/)
  expect((await inspect(member)).identity).toBe(first.identity)
  writeFileSync(join(member.home!, 'subject'), 'subject-b')
  const second = await inspect(member)
  expect(second.identity).not.toBe(first.identity)
  writeFileSync(join(member.home!, 'config.toml'), '# test policy change')
  expect((await inspect(member)).identity).not.toBe(second.identity)
  const methods = readFileSync(join(member.home!, 'methods'), 'utf8').split('\n')
  expect(methods.filter((m) => m === 'thread/start')).toHaveLength(3)
  expect(methods).not.toContain('turn/start')
})
test('未登录与未确认沙箱不能写入', async () => {
  expect(await inspect(newMember('offline'))).toMatchObject({ available: false, writable: false })
  expect(await inspect(newMember('unbounded'))).toMatchObject({ writable: false })
})
test('恢复仅检查对应原生回合的元数据，不续跑，不用其他回合推断', async () => {
  const member = newMember()
  const status = (turnId: string) => inspectNative(member, { sessionId: 'session', turnId })
  expect(await status('actual')).toMatchObject({ finished: true, completed: true })
  expect(await status('bad')).toMatchObject({ finished: true, completed: false })
  expect(await status('stopped')).toMatchObject({ finished: true, completed: false })
  expect(await status('older')).toMatchObject({ active: true })
  expect((await status('not-recorded')).finished).not.toBe(true)
  expect(readFileSync(join(member.home!, 'methods'), 'utf8')).not.toMatch(/turn\/start|thread\/resume/)
})
test('进程、线程、回合和测试统计分离记录，无日志正文，不重复计数', async () => {
  const member = newMember()
  const fact: NativeFact = {}
  const text = await new NativeHarness(member).run(
    {
      id: 'task',
      roomId: 'room',
      memberId: member.id,
      kind: 'task',
      cwd: member.home,
      text: 'Go',
      onNative: (v) => Object.assign(fact, v),
    },
    AbortSignal.timeout(3000),
  )
  expect(text).toBe('ok')
  expect(fact).toMatchObject({ sessionId: 'session', turnId: 'actual', state: 'completed' })
  expect(fact.pid).toBeGreaterThan(0)
  expect(fact.tests).toContain('3')
  expect(JSON.stringify(fact)).not.toMatch(/DO_NOT_FORWARD|node --test/)
})

test('ACP 有登录流程时以空白会话验证一次，无提示，不读取其他会话', async () => {
  const member: Member = { ...newMember('acp'), driver: 'acp' }
  expect((await inspect(member)).available).toBe(true)
  expect((await inspect(member)).available).toBe(true)
  const methods = readFileSync(join(member.home!, 'methods'), 'utf8').split('\n')
  expect(methods.filter((m) => m === 'session/new')).toHaveLength(1)
  expect(methods).toContain('session/close')
  expect(methods).not.toContain('session/prompt')
  expect((await inspect({ ...newMember('acp-offline'), driver: 'acp' })).available).toBe(false)
})

test.each(['new-account', 'new-model'])('真正发送前，同一进程也要验证账号和模型 %s', async (mode) => {
  const member = newMember(mode)
  expect((await inspect(member)).available).toBe(true)
  if (mode === 'new-account') writeFileSync(join(member.home!, 'subject'), 'another')
  const job = {
    id: 'direct',
    memberId: member.id,
    roomId: 'r',
    kind: 'task' as const,
    text: 'hello',
    cwd: member.home,
  }
  await expect(new NativeHarness(member).run(job, AbortSignal.timeout(3000))).rejects.toThrow(
    mode === 'new-account' ? /账号/ : /模型/,
  )
  expect(readFileSync(join(member.home!, 'methods'), 'utf8')).not.toContain('turn/start')
})

test('原生投递时进程断开，保留待核对证据', async () => {
  const member = newMember('drop-before-ack')
  const fact: NativeFact = {}
  await expect(
    new NativeHarness(member).run(
      {
        id: 'direct',
        memberId: member.id,
        roomId: 'r',
        kind: 'task',
        text: 'hello',
        cwd: member.home,
        onNative: (v) => Object.assign(fact, v),
      },
      AbortSignal.timeout(3000),
    ),
  ).rejects.toThrow()
  expect(fact).toMatchObject({ state: 'inProgress', sessionId: 'session' })
  expect(fact.turnId).toBeUndefined()
})

test.each(['acp-agy', 'acp-agy-reverse', 'acp-pending', 'acp-ok', 'acp-ok-reverse'])(
  'ACP 工具顺序与子任务终态 %s',
  async (mode) => {
    const member: Member = { ...newMember(mode), driver: 'acp' }
    const fact: NativeFact = {}
    const run = new NativeHarness(member).run(
      {
        id: 'direct',
        memberId: member.id,
        roomId: 'r',
        kind: 'task',
        text: 'hello',
        cwd: member.home,
        onNative: (v) => Object.assign(fact, v),
      },
      AbortSignal.timeout(3000),
    )
    if (mode.startsWith('acp-ok')) await expect(run).resolves.toBe('done')
    else {
      await expect(run).rejects.toThrow(/最终状态/)
      expect(fact.state).toBe('unconfirmed')
    }
  },
)
