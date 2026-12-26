import { spawn } from 'node:child_process'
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

test('真实 MCP 管道将多份草稿立即交给宿主，以独立 ID 查询实时授权状态，拒绝擅自批准', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rr-bridge-'))
  let seq = 0
  const propose = vi.fn(async () => 'draft-' + ++seq)
  const ask = vi.fn(async () => 'question-1')
  let status = '草稿'
  const lead: LeadTools = { roster: '角色或成员 A', propose, ask, read: (id) => id + ' ' + status }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  const address = bridge.config.args[1]!
  const first = { text: '分析导出逻辑', role: 'design' }
  const second = { text: '检查中文表头', role: 'review', memberId: 'A', criteria: '不得写入' }
  try {
    const replies = await rpc(address, [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      call(3, 'propose_task', first),
      call(4, 'propose_task', second),
      call(5, 'ask_user', { question: '保留表头吗？' }),
      call(6, 'read_task', { taskId: 'draft-1' }),
      call(7, 'approve', { taskId: 'draft-1' }),
      call(8, 'propose_task', { ...first, allow: true }),
      call(9, 'read_task', { roomId: 'other' }),
    ])
    expect(replies[1].result.tools.map((t: { name: string }) => t.name)).toEqual([
      'propose_task',
      'ask_user',
      'read_task',
    ])
    expect(replies[1].result.tools[0].description).toContain(lead.roster)
    expect(replies.slice(2, 6).map((r) => r.result.content[0].text)).toEqual([
      'draft-1',
      'draft-2',
      'question-1',
      'draft-1 草稿',
    ])
    expect(propose.mock.calls).toEqual([[first], [second]])
    expect(ask).toHaveBeenCalledWith('保留表头吗？')
    for (const reply of replies.slice(6)) expect(reply.error || reply.result?.isError).toBeTruthy()
    status = '已验收'
    const [last] = await rpc(address, [call(1, 'read_task', { taskId: 'draft-2' })])
    expect(last.result.content[0].text).toBe('draft-2 已验收')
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

test('同一主控回合允许多个 MCP 连接，关闭时收回仍在等待的管道', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rr-bridge-'))
  const lead: LeadTools = { roster: 'A', propose: vi.fn(), ask: vi.fn(), read: (id) => id || 'all' }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  const child = spawn(process.execPath, [resolve('src/host/tools.ts'), bridge.config.args[1]!], {
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  try {
    const closed = once(child, 'close')
    const ready = once(child.stdout, 'data')
    child.stdin.write(JSON.stringify(call(1, 'read_task', { taskId: 'alpha' })) + '\n')
    expect(JSON.parse((await ready)[0].toString()).result.content[0].text).toBe('alpha')
    const [second] = await rpc(bridge.config.args[1]!, [call(2, 'read_task', { taskId: 'beta' })])
    expect(second.result.content[0].text).toBe('beta')
    await bridge.close()
    expect((await closed)[0]).toBe(0)
  } finally {
    child.kill()
    await rm(root, { recursive: true, force: true })
  }
})

test('主控回合使用持久管道，任何提案和答复均无需在磁盘上中转', async () => {
  const root = await mkdtemp(join(tmpdir(), 'miwi-bridge-'))
  const lead: LeadTools = { roster: 'A', propose: vi.fn(), ask: vi.fn(), read: (id) => id! }
  const bridge = await toolBridge(root, lead)
  if (!bridge) throw Error('Node 不可用')
  try {
    const endpoint = bridge.config.args[1]!
    const frames = Array.from({ length: 32 }, (_, i) =>
      call(i + 1, 'read_task', { taskId: '任务' + i }),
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

test('没有本轮连接凭据的本机客户端无法调用主控工具', async () => {
  const { createConnection } = await import('node:net')
  const { readFile } = await import('node:fs/promises')
  const root = await mkdtemp(join(tmpdir(), 'miwi-bridge-'))
  const lead: LeadTools = { roster: 'A', propose: vi.fn(), ask: vi.fn(), read: vi.fn() }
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
