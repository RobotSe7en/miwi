import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import type { Member } from '../src/app/public.ts'
import type { NativeFact } from '../src/app/ports.ts'
import { NativeHarness } from '../src/harnesses/native/index.ts'
import { evidence } from '../src/host/evidence.ts'
import { accountHint } from '../src/harnesses/native/inspection.ts'
const sample = fileURLToPath(new URL('./native-probe.mjs', import.meta.url))
const dirs: string[] = []
function newMember(mode = 'ok'): Member {
  const home = mkdtempSync(join(tmpdir(), 'wim-probe-'))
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
const inspect = (member: Member) => new NativeHarness(member).probe()
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
test('检测仅读取登录状态，不打开线程、不泄漏账号', async () => {
  const member = newMember()
  const status = await inspect(member)
  expect(status).toContain('已登录')
  expect(status).not.toContain('nobody@')
  expect(readFileSync(join(member.home!, 'methods'), 'utf8')).not.toMatch(/thread\/|turn\//)
  expect(await inspect(newMember('offline'))).toContain('未登录')
})
test('恢复仅检查对应任务的元数据，不续跑，不用其他回合推断', async () => {
  const member = newMember()
  const status = (turnId: string) => evidence(member, { sessionId: 'session', turnId })
  expect(await status('actual')).toMatchObject({ finished: true })
  expect(await status('bad')).toMatchObject({ finished: false })
  expect(await status('stopped')).toMatchObject({ finished: false })
  expect(await status('older')).toMatchObject({ active: true })
  expect((await status('not-recorded')).finished).not.toBe(true)
  expect(readFileSync(join(member.home!, 'methods'), 'utf8')).not.toMatch(
    /turn\/start|thread\/resume/,
  )
})
test('进程、线程、回合证据与命令明细分别记录，不留原始输出', async () => {
  const member = newMember()
  const fact: NativeFact = {}
  const text = await new NativeHarness(member).run(
    {
      id: 'turn',
      roomId: 'room',
      memberId: member.id,
      cwd: member.home,
      text: 'Go',
      onNative: (v) => Object.assign(fact, v),
    },
    AbortSignal.timeout(3000),
  )
  expect(text).toBe('ok')
  expect(fact).toMatchObject({ sessionId: 'session', turnId: 'actual', state: 'completed' })
  expect(fact.pid).toBeGreaterThan(0)
  expect(JSON.stringify(fact)).not.toMatch(/DO_NOT_FORWARD|node --test/)
})

test('每次手动检测 ACP 均核实登录并关闭空白会话，不发送提示', async () => {
  const member: Member = { ...newMember('acp'), driver: 'acp' }
  expect(await inspect(member)).toContain('ACP')
  expect(await inspect(member)).toContain('ACP')
  const methods = readFileSync(join(member.home!, 'methods'), 'utf8').split('\n')
  expect(methods.filter((m) => m === 'session/new')).toHaveLength(2)
  expect(methods).toContain('session/close')
  expect(methods).not.toContain('session/prompt')
  await expect(inspect({ ...newMember('acp-offline'), driver: 'acp' })).rejects.toThrow()
})

test.each(['new-account', 'new-model'])(
  '真正发送前，同一进程也要验证账号和模型 %s',
  async (mode) => {
    const member = newMember(mode)
    const previous = accountHint({ account: { type: 'chatgpt' }, userId: 'subject-a' })
    if (mode === 'new-account') writeFileSync(join(member.home!, 'subject'), 'another')
    const job = {
      id: 'direct',
      onIdentity: (account: string) => {
        if (account !== previous) throw Error('账号改变')
      },
      memberId: member.id,
      roomId: 'r',
      text: 'hello',
      cwd: member.home,
    }
    await expect(new NativeHarness(member).run(job, AbortSignal.timeout(3000))).rejects.toThrow(
      mode === 'new-account' ? /账号/ : /模型/,
    )
    expect(readFileSync(join(member.home!, 'methods'), 'utf8')).not.toContain('turn/start')
  },
)

test('原生投递时进程断开，保留待核对证据', async () => {
  const member = newMember('drop-before-ack')
  const fact: NativeFact = {}
  await expect(
    new NativeHarness(member).run(
      {
        id: 'direct',
        memberId: member.id,
        roomId: 'r',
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
