import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { NativeHarness } from '../src/harnesses/native/index.ts'
import type { Job, LiveSession } from '../src/app/ports.ts'
import type { Member } from '../src/app/public.ts'

const fixture = fileURLToPath(new URL('../fixtures/native/protocol.mjs', import.meta.url))
const base: Job = {
  id: 'one',
  roomId: 'room',
  memberId: 'test',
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
    args: [fixture, driver, mode],
    model: 'local/model',
  })
}
const run = (adapter: NativeHarness, job: Partial<Job> = {}) =>
  adapter.run({ ...base, ...job }, new AbortController().signal)

it('Pi 讨论仅启用读和检索工具', async () => {
  expect(await run(harness('pi', 'review-pi'), { readOnly: true })).toContain('第二行')
})

it('ACP 在受保护的真实项目路径中可读，进程和子进程均不能写入', async ({ skip }) => {
  if (process.platform === 'linux' && !NativeHarness.readOnlyDrivers.includes('acp')) skip()
  const cwd = await mkdtemp(join(tmpdir(), 'wim review "项目" '))
  try {
    await writeFile(join(cwd, 'source.txt'), 'project')
    expect(await run(harness('acp', 'review-project'), { readOnly: true, cwd })).toContain('第二行')
    expect(await readFile(join(cwd, 'source.txt'), 'utf8')).toBe('project')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('空闲连接不妨碍宿主正常退出，活跃的追加仍要等到收到结果', async () => {
  const script = `
    import { NativeHarness } from './src/harnesses/native/index.ts'
    const adapter=new NativeHarness({id:'test',name:'test',description:'',driver:'acp',canWrite:true,
      model:'local/model', executable:process.execPath,args:[${JSON.stringify(fixture)},'acp','live']})
    let live
    const job={...${JSON.stringify(base)},text:'首问',onIdle(s){live=s}}
    await adapter.run(job,new AbortController().signal)
    console.log(await live.append({...job,id:'two',text:'追加',sessionId:live.sessionId},new AbortController().signal))
  `
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--experimental-transform-types', '--input-type=module', '-e', script],
    { timeout: 2200 },
  )
  expect(stdout.trim()).toBe('续答')
})

describe.each(['codex', 'acp', 'pi'] as const)('%s stdio', (driver) => {
  it('探测不发送提示，回答等到协议最终完成，逐段返回并可继续上次聊天', async () => {
    const adapter = harness(driver)
    expect(await adapter.probe()).toBeTruthy()
    const onText = vi.fn()
    const onSession = vi.fn()
    expect(await run(adapter, { onSession, onText })).toBe('第一行\u2028第二行')
    expect(onText.mock.calls.flat().join('')).toBe('第一行\u2028第二行')
    const sessionId = onSession.mock.calls[0]?.[0]
    expect(sessionId).toBeTruthy()
    // Forwarding a prior answer through a line-based client must keep it in one frame.
    expect(await run(harness(driver, 'resume'), {
      sessionId, text: '第一行\u2028第二行\u2029请按这段继续',
    })).toBe('第一行\u2028第二行')
  })
  if (driver !== 'pi') {
    it('活跃会话只初始化一次，在同一进程直接追加新一轮，隔离旧事件与两轮取消信号', async () => {
      const first = new AbortController()
      const pids: number[] = []
      const onNative: NonNullable<Job['onNative']> = (f) => {
        if (f.pid) pids.push(f.pid)
      }
      const onText = vi.fn()
      let live: LiveSession | undefined
      const agent = harness(driver, 'live')
      try {
        await agent.run(
          {
            ...base,
            text: '首问',
            onNative,
            onIdle: (s) => {
              live = s
            },
          },
          first.signal,
        )
        expect(live?.available).toBe(true)
        first.abort()
        const job = {
          ...base,
          id: 'second',
          text: '追加',
          sessionId: live!.sessionId,
          onNative,
          onText,
        }
        await expect(live!.append(job, new AbortController().signal)).resolves.toBe('续答')
        expect(onText.mock.calls.flat().join('')).toBe('续答')
        expect(pids).toHaveLength(2)
        expect(pids[0]).toBe(pids[1])
        expect(live!.available).toBe(false)
      } finally {
        live?.close()
      }
    })
    it('保活后的追问可单独停止，迟到输出不能成为下一条答复', async () => {
      let live: LiveSession | undefined
      const second = new AbortController()
      const onNative = vi.fn()
      const onText = vi.fn(() => second.abort())
      try {
        await run(harness(driver, 'live-stop'), {
          text: '首问',
          onIdle: (s) => {
            live = s
          },
        })
        expect(live?.available).toBe(true)
        await expect(
          live!.append(
            { ...base, id: 'two', sessionId: live!.sessionId, text: '追加', onNative, onText },
            second.signal,
          ),
        ).rejects.toThrow()
        expect(onNative).toHaveBeenLastCalledWith({ state: 'interrupted' })
        expect(onText).toHaveBeenCalledOnce()
        expect(live!.available).toBe(false)
      } finally {
        live?.close()
      }
    })
  }
  it('中断发出协议取消，迟到内容不会标记为成功', async () => {
    const cancel = new AbortController()
    const onNative = vi.fn()
    const onText = vi.fn(() => cancel.abort())
    await expect(
      harness(driver, 'wait').run({ ...base, onText, onNative }, cancel.signal),
    ).rejects.toThrow()
    expect(onText).toHaveBeenCalledTimes(1)
    expect(onNative).toHaveBeenLastCalledWith({ state: 'interrupted' })
  })
  it('未确认的取消不得伪造停止证据', async () => {
    const cancel = new AbortController()
    const onNative = vi.fn()
    const onText = () => cancel.abort()
    await expect(
      harness(driver, 'no-ack').run({ ...base, onText, onNative }, cancel.signal),
    ).rejects.toThrow()
    expect(onNative).not.toHaveBeenCalledWith({ state: 'interrupted' })
  })
  it('对端未返回终态就退出时，部分文字不能作为答案', async () => {
    await expect(run(harness(driver, 'drop'))).rejects.toThrow()
  })
})
it('不支持落盘恢复的 ACP 仍能在连接存活时续聊，不把临时编号写入持久存储', async () => {
  const onSession = vi.fn()
  let live: LiveSession | undefined
  try {
    await run(harness('acp', 'live-only'), {
      text: '首问',
      onSession,
      onIdle: (s) => {
        live = s
      },
    })
    expect(onSession).not.toHaveBeenCalled()
    expect(live?.available).toBe(true)
    await expect(
      live!.append(
        { ...base, text: '追加', sessionId: live!.sessionId },
        new AbortController().signal,
      ),
    ).resolves.toBe('续答')
  } finally {
    live?.close()
  }
})
it.each(['fast-resume', 'both'])('ACP 优先原位续接，避免回放历史 %s', async (mode) => {
  const onSession = vi.fn()
  const sessionId = 'ea14148d-59fb-4ce0-86d1-98bbc7b644ca'
  await expect(run(harness('acp', mode), { sessionId, onSession })).resolves.toBe(
    '第一行\u2028第二行',
  )
  expect(onSession).toHaveBeenCalledWith(sessionId)
})
it('ACP 不保存无法续接的句柄，拒绝恢复到其他会话', async () => {
  const onSession = vi.fn()
  await run(harness('acp', 'no-session'), { onSession })
  expect(onSession).not.toHaveBeenCalled()
  await expect(
    run(harness('acp', 'mismatch'), { sessionId: 'requested', onSession }),
  ).rejects.toThrow('未恢复指定会话')
  expect(onSession).not.toHaveBeenCalled()
})
it('Codex 仅请求本轮文件变更的单次授权，拒绝额外目录', async () => {
  const onPermission = vi.fn(async (_message: string) => true)
  expect(await run(harness('codex', 'write'), { onPermission })).toBe('第一行\u2028第二行')
  expect(onPermission).toHaveBeenCalledOnce()
  expect(onPermission.mock.calls[0]?.at(0)).toContain('export.mjs')
})
it.each(['codex', 'acp'] as const)('%s 以 wim 注册本轮项目负责人工具', async (driver) => {
  const mcp = { command: '/tool', args: ['lead'] }
  await expect(run(harness(driver, 'mcp'), { mcp })).resolves.toBe('第一行\u2028第二行')
})
it('Pi 的 handled 没有启动运行，不能无限等待 settled', async () => {
  await expect(run(harness('pi', 'handled'))).rejects.toThrow()
})

it('探测已取消时不启动外部 CLI', async () => {
  await expect(harness('acp').probe(AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  })
})

it.each(['acp', 'codex'] as const)(
  '%s 子进程从 tools/list 获取本轮项目编号后实际委托',
  async (driver) => {
    const { toolBridge } = await import('../src/host/bridge.ts')
    const projectId = 'p-' + crypto.randomUUID()
    const sendProject = vi.fn(async () => 'ok')
    const coordination = {
      projectIds: [projectId],
      roster: projectId + ' | 演示',
      sendProject,
      ask: vi.fn(),
      delegate: vi.fn(),
      read: vi.fn(),
    }
    const bridge = await toolBridge(tmpdir(), coordination)
    if (!bridge) throw Error('缺少 MCP 桥接')
    try {
      const mcp = {
        ...bridge.config,
        args: [
          fileURLToPath(new URL('../src/host/tools.ts', import.meta.url)),
          bridge.config.args[1]!,
        ],
      }
      await run(harness(driver, 'dispatch'), { coordination, mcp })
      expect(sendProject).toHaveBeenCalledWith({ projectId, text: '检查项目' })
    } finally {
      await bridge.close()
    }
  },
)

it('主持工具已安排追问后允许原生回合只完成调用，没有安排时仍拒绝空回复', async () => {
  const agent = harness('codex', 'tool-only')
  const group = {
    roster: 'peer | 同事', memberIds: ['peer'], followupFrom: 'discussion' as const,
    describeCall: vi.fn(), mention: vi.fn(),
  }
  await expect(run(agent, { group })).rejects.toThrow('没有收到可显示的回复')
  const scheduled = { ...group, followup: { kind: 'question' as const, memberId: 'peer', text: '还有什么？' } }
  await expect(run(agent, { group: scheduled })).resolves.toBe('')
})
