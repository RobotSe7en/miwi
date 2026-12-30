import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import type { LeadTools } from '../src/app/ports.ts'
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
  const first: LeadTools = {
    roster: 'A',
    delegate: vi.fn(),
    read: vi.fn(),
    ask: vi.fn(async () => 'first'),
  }
  const next: LeadTools = { ...first, ask: vi.fn(async () => 'second') }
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
    expect(first.ask).toHaveBeenCalledOnce()
    expect(bridge.attach({ ...next, roster: 'B' })).toBe(false)
    expect(bridge.attach(next)).toBe(true)
    expect(bridge.attach(first)).toBe(false)
    expect((await query(3)).result.content[0].text).toContain('second')
    expect(first.ask).toHaveBeenCalledOnce()
    expect(next.ask).toHaveBeenCalledOnce()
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
  const bridge = await toolBridge(root, {
    roster: 'A',
    delegate: vi.fn(),
    read: vi.fn(),
    ask: vi.fn(),
  })
  try {
    expect(bridge?.suspend()).toBe(false)
  } finally {
    await bridge?.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('MCP 标注查阅聊天、交付、同伴消息与任务为本机只读，不扩大委托权限', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-read-'))
  const bridge = await toolBridge(
    root,
    {
      roster: 'A',
      delegate: vi.fn(),
      ask: vi.fn(),
      read: vi.fn(),
    },
    { scope: '当前项目', list: vi.fn(), search: vi.fn(), read: vi.fn() },
    {
      scope: 'peer',
      handlers: { read_task: vi.fn(), read_peer_messages: vi.fn(), ask_peer: vi.fn() },
    },
  )
  if (!bridge) throw Error('Node 不可用')
  try {
    const [list] = await rpc(bridge.config.args[1]!, [{ id: 1, method: 'tools/list' }])
    const tools = list.result.tools
    expect(tools[0].annotations).toBeUndefined()
    const readonly = tools.filter((t: { annotations?: unknown }) => t.annotations)
    expect(readonly.map((t: { name: string }) => t.name)).toEqual([
      'read_delivery',
      'read_task',
      'read_peer_messages',
      'list_project_chats',
      'search_project_messages',
      'read_project_chat',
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

test('MCP 管道按交接编号读取执行进展，拒绝扩展工具和跨会话请求', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-bridge-'))
  let seq = 0
  const delegate = vi.fn(async () => 'work-' + ++seq)
  const ask = vi.fn(async () => 'question-1')
  let status = '执行中'
  const lead: LeadTools = { roster: '角色或成员 A', delegate, ask, read: (id) => id + ' ' + status }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  const address = bridge.config.args[1]!
  const first = { text: '分析导出逻辑', memberId: 'A' }
  const second = { text: '检查中文表头', memberId: 'A', criteria: '不得写入' }
  try {
    const replies = await rpc(address, [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      call(3, 'send_to_agent', first),
      call(4, 'send_to_agent', second),
      call(5, 'ask_user', { question: '保留表头吗？' }),
      call(6, 'read_delivery', { taskId: 'work-1' }),
      call(7, 'other_tool', { taskId: 'work-1' }),
      call(8, 'send_to_agent', { ...first, allow: true }),
      call(9, 'read_delivery', { roomId: 'other' }),
      call(10, 'send_to_agent', { text: '原始内容不应回显', recipient: 'A' }),
    ])
    expect(replies[0].result.serverInfo.name).toBe('wim')
    expect(replies[1].result.tools.map((t: { name: string }) => t.name)).toEqual([
      'send_to_agent',
      'ask_user',
      'read_delivery',
    ])
    expect(replies[1].result.tools[0].description).toContain(lead.roster)
    expect(replies.slice(2, 6).map((r) => r.result.content[0].text)).toEqual([
      'work-1',
      'work-2',
      'question-1',
      'work-1 执行中',
    ])
    expect(delegate.mock.calls).toEqual([[first], [second]])
    expect(ask).toHaveBeenCalledWith('保留表头吗？')
    for (const reply of replies.slice(6)) expect(reply.error || reply.result?.isError).toBeTruthy()
    const hint = replies.at(-1).result.content[0].text
    expect(hint).toContain('memberId')
    expect(hint).toContain(lead.roster)
    expect(hint).not.toContain('原始内容不应回显')
    status = '已交付'
    const [last] = await rpc(address, [call(1, 'read_delivery', { taskId: 'work-2' })])
    expect(last.result.content[0].text).toBe('work-2 已交付')
  } finally {
    await bridge.close()
    expect(await readdir(root)).toEqual([])
    await rm(root, { recursive: true, force: true })
  }
})

test('找不到本机 Node 时允许手动交接，不创建服务', async () => {
  vi.stubEnv('PATH', '')
  expect(await toolBridge(tmpdir(), {} as LeadTools)).toBeUndefined()
})

test('同一项目负责人回合允许多个 MCP 连接，关闭时收回仍在等待的管道', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wim-bridge-'))
  const lead: LeadTools = {
    roster: 'A',
    delegate: vi.fn(),
    ask: vi.fn(),
    read: (id) => id || 'all',
  }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  const child = spawn(process.execPath, [resolve('src/host/tools.ts'), bridge.config.args[1]!], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  try {
    const closed = once(child, 'close')
    const ready = once(child.stdout, 'data')
    child.stdin.write(JSON.stringify(call(1, 'read_delivery', { taskId: 'alpha' })) + '\n')
    expect(JSON.parse((await ready)[0].toString()).result.content[0].text).toBe('alpha')
    const [second] = await rpc(bridge.config.args[1]!, [
      call(2, 'read_delivery', { taskId: 'beta' }),
    ])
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
  const lead: LeadTools = { roster: 'A', delegate: vi.fn(), ask: vi.fn(), read: (id) => id! }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  try {
    const endpoint = bridge.config.args[1]!
    const frames = Array.from({ length: 32 }, (_, i) =>
      call(i + 1, 'read_delivery', { taskId: '任务' + i }),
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
  const lead: LeadTools = { roster: 'A', delegate: vi.fn(), ask: vi.fn(), read: vi.fn() }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  try {
    const path = join(bridge.config.args[1]!, 'endpoint')
    const port = Number((await readFile(path, 'utf8')).split('\n')[0])
    const socket = createConnection(port, '127.0.0.1')
    const closed = once(socket, 'close')
    socket.end('wrong-turn\n' + JSON.stringify(call(1, 'ask_user', { question: '未授权' })) + '\n')
    await closed
    expect(lead.ask).not.toHaveBeenCalled()
  } finally {
    await bridge.close()
    await rm(root, { recursive: true, force: true })
  }
})
