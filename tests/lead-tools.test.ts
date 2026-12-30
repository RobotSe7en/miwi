import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import type { WimTools } from '../src/app/ports.ts'
import { definitions } from '../src/app/tools.ts'
import { toolBridge } from '../src/host/bridge.ts'

const call = (id: number, name: string, args: unknown = {}) => ({
  id,
  method: 'tools/call',
  params: { name, arguments: args },
})
const rpc = async (path: string, frames: object[]) => {
  const child = spawn(process.execPath, [resolve('src/host/tools.ts'), path], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const output = child.stdout.setEncoding('utf8')
  const finished = once(child, 'close')
  child.stdin.end(
    frames.map((frame) => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n').join(''),
  )
  let raw = ''
  for await (const part of output) raw += part
  expect((await finished)[0]).toBe(0)
  return raw
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}

afterEach(() => vi.unstubAllEnvs())

test('负责人复用进程时，空闲期收回工具，下一轮委托和提问只绑定新消息', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-agency-'))
  const first = { definitions, call: vi.fn(async () => 'first') }
  const next = { definitions, call: vi.fn(async () => 'second') }
  const bridge = await toolBridge(root, first)
  if (!bridge) throw Error('Node 不可用')
  const child = spawn(process.execPath, [resolve('src/host/tools.ts'), bridge.config.args[1]!])
  const finished = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  async function query(id: number) {
    child.stdin.write(JSON.stringify(call(id, 'ask_user', { question: '下周发布？' })) + '\n')
    return JSON.parse((await lines.next()).value!)
  }
  try {
    expect((await query(1)).result.content[0].text).toContain('first')
    expect(bridge.suspend()).toBe(true)
    expect((await query(2)).result?.isError).toBe(true)
    expect(first.call).toHaveBeenCalledOnce()
    expect(bridge.attach(next)).toBe(true)
    expect(bridge.attach(first)).toBe(false)
    expect((await query(3)).result.content[0].text).toContain('second')
    expect(first.call).toHaveBeenCalledOnce()
    expect(next.call).toHaveBeenCalledOnce()
    expect(bridge.suspend()).toBe(true)
    await vi.waitFor(async () => expect(await readdir(root)).toHaveLength(0))
    child.stdin.end()
    await finished
    expect(bridge.attach(next)).toBe(false)
  } finally {
    child.stdin.end()
    await bridge.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('没有仍在连接的客户端时不能保留旧工具入口', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-idle-'))
  const bridge = await toolBridge(root, { definitions, call: vi.fn() })
  try {
    expect(bridge?.suspend()).toBe(false)
  } finally {
    await bridge?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('只有 3 个静态只读工具，成员编号不出现在定义中', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-read-'))
  const bridge = await toolBridge(root, { definitions, call: vi.fn() })
  if (!bridge) throw Error('Node 不可用')
  try {
    const [list] = await rpc(bridge.config.args[1]!, [{ id: 1, method: 'tools/list' }])
    const tools = list.result.tools
    expect(tools).toHaveLength(8)
    expect(
      tools.find((t: { name: string }) => t.name === 'send_message').inputSchema.properties.to.items
        .enum,
    ).toBeUndefined()
    const readonly = tools.filter((t: { annotations?: unknown }) => t.annotations)
    expect(readonly.map((t: { name: string }) => t.name)).toEqual([
      'list_chats',
      'read_chat',
      'list_members',
    ])
    for (const t of readonly)
      expect(t.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      })
  } finally {
    await bridge.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('MCP 拒绝未知工具，不回显宿主异常', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-bridge-'))
  const bridge = await toolBridge(root, {
    definitions,
    call: async () => {
      throw Error('SECRET')
    },
  })
  if (!bridge) throw Error('Node 不可用')
  try {
    const replies = await rpc(bridge.config.args[1]!, [
      { id: 1, method: 'initialize' },
      call(2, 'bad'),
      call(3, 'list_chats'),
    ])
    expect(replies[0].result.serverInfo.name).toBe('wim')
    expect(replies[1].error.code).toBe(-32602)
    expect(replies[2].result.isError).toBe(true)
    expect(JSON.stringify(replies)).not.toContain('SECRET')
  } finally {
    await bridge.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('找不到本机 Node 时允许手动交接，不创建服务', async () => {
  vi.stubEnv('PATH', '')
  expect(await toolBridge(tmpdir(), {} as WimTools)).toBeUndefined()
})

test('同一项目负责人回合允许多个 MCP 连接，关闭时收回仍在等待的管道', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-bridge-'))
  const lead = {
    definitions,
    call: vi.fn(async (_: string, a: unknown) => (a as { entryId: string }).entryId),
  }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  const child = spawn(process.execPath, [resolve('src/host/tools.ts'), bridge.config.args[1]!], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  try {
    const closed = once(child, 'close')
    const ready = once(child.stdout, 'data')
    child.stdin.write(JSON.stringify(call(1, 'read_chat', { entryId: 'alpha' })) + '\n')
    expect(JSON.parse((await ready)[0].toString()).result.content[0].text).toBe('alpha')
    const [second] = await rpc(bridge.config.args[1]!, [call(2, 'read_chat', { entryId: 'beta' })])
    expect(second.result.content[0].text).toBe('beta')
    await bridge.close()
    expect((await closed)[0]).toBe(0)
  } finally {
    child.kill()
    await rm(root, { recursive: true, force: true })
  }
})

test('项目负责人回合使用持久管道，任何委托和答复均无需在磁盘上中转', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-bridge-'))
  const lead = {
    definitions,
    call: vi.fn(async (_: string, a: unknown) => (a as { entryId: string }).entryId),
  }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  try {
    const endpoint = bridge.config.args[1]!
    const frames = Array.from({ length: 32 }, (_, i) =>
      call(i + 1, 'read_chat', { entryId: '任务' + i }),
    )
    const requests = await rpc(endpoint, frames)
    expect(requests.map((r) => r.result.content[0].text)).toEqual(frames.map((_, i) => '任务' + i))
    // Only the private connection bootstrap should exist. No per-message files.
    expect(await readdir(endpoint)).toEqual(['endpoint'])
  } finally {
    await bridge.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('没有本轮连接凭据的本机客户端无法调用项目负责人工具', async () => {
  const { createConnection } = await import('node:net')
  const { readFile } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'wim-bridge-'))
  const lead = {
    definitions,
    call: vi.fn(async (_: string, a: unknown) => (a as { entryId: string }).entryId),
  }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  try {
    const path = join(bridge.config.args[1]!, 'endpoint')
    const port = Number((await readFile(path, 'utf8')).split('\n')[0])
    const socket = createConnection(port, '127.0.0.1')
    const closed = once(socket, 'close')
    socket.end('wrong-turn\n' + JSON.stringify(call(1, 'ask_user', { question: '未授权' })) + '\n')
    await closed
    expect(lead.call).not.toHaveBeenCalled()
  } finally {
    await bridge.close()
    await rm(root, { recursive: true, force: true })
  }
})
