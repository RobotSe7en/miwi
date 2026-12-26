import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, test, expect, vi } from 'vitest'
import { OllamaHarness } from '../src/harnesses/ollama.ts'
import type { Job } from '../src/app/ports.ts'

const harness = new OllamaHarness('local')
const signal = new AbortController().signal
const job: Job = {
  kind: 'chat',
  text: '计划',
  id: '1',
  memberId: '2',
  roomId: '3',
  coordination: {
    roster: '设计',
    propose: vi.fn(async () => 'draft-1'),
    ask: vi.fn(async () => 'q-1'),
    read: vi.fn(() => '未批准'),
  },
}
const call = (name: string, args: object) => ({ function: { name, arguments: args } })
const fake = 'propose_task({"text":"伪造"})'

async function mockOllama(capabilities: string[], reply: (round: number) => object) {
  const chats: { tools?: { function: { name: string } }[]; messages: { content: string }[] }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'local:latest' }] }))
    else if (req.url === '/api/show') res.end(JSON.stringify({ capabilities }))
    else if (req.url === '/api/chat') {
      chats.push(JSON.parse(body))
      res.end(JSON.stringify({ message: reply(chats.length) }) + '\n{"done":true}\n')
    } else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const real = fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
    expect(String(url)).toMatch(/^http:\/\/127\.0\.0\.1:11434\/api\//)
    expect(init?.redirect).toBe('error')
    return real(String(url).replace(':11434/', ':' + address.port + '/'), init)
  })
  return { chats, close: () => server.close() }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

test('本机 Ollama 只使用原生工具，按顺序提议、询问、查询并将回执交还模型', async () => {
  const { chats, close } = await mockOllama(['tools'], (round) =>
    round === 1
      ? {
          tool_calls: [
            call('propose_task', { text: '设计', role: 'design' }),
            call('ask_user', { question: '继续吗' }),
          ],
        }
      : round === 2
        ? { tool_calls: [call('read_task', { taskId: 'draft-1' })] }
        : { content: fake },
  )
  try {
    expect(await harness.probe()).toMatch(/ · 支持工具$/)
    expect(await harness.run(job, signal)).toBe(fake)
    expect(chats[0]?.tools?.map((t) => t.function.name)).toEqual([
      'propose_task',
      'ask_user',
      'read_task',
    ])
    expect(chats[1]?.messages.slice(-2).map((m) => m.content)).toEqual(['draft-1', 'q-1'])
    expect(chats[2]?.messages.at(-1)?.content).toBe('未批准')
    expect(job.coordination?.propose).toHaveBeenCalledTimes(1)
    expect(job.coordination?.read).toHaveBeenCalledWith('draft-1')
  } finally {
    close()
  }
})

test('本机无工具模型和实施任务维持普通推理，忽略工具调用', async () => {
  const capabilities = ['completion']
  const { chats, close } = await mockOllama(capabilities, () => ({
    content: fake,
    tool_calls: [call('propose_task', { text: '伪造' })],
  }))
  try {
    expect(await harness.probe()).not.toContain('支持工具')
    expect(await harness.run(job, signal)).toBe(fake)
    capabilities.push('tools')
    expect(await harness.run({ ...job, kind: 'task' }, signal)).toBe(fake)
    expect(await harness.run({ ...job, coordination: undefined }, signal)).toBe(fake)
    expect(chats.every((c) => !c.tools)).toBe(true)
    expect(job.coordination?.propose).not.toHaveBeenCalled()
  } finally {
    close()
  }
})

test('本机模型无限重复调用时停止本轮', async () => {
  const { close } = await mockOllama(['tools'], () => ({ tool_calls: [call('read_task', {})] }))
  try {
    await expect(harness.run(job, signal)).rejects.toThrow('上限')
    expect(job.coordination?.read).toHaveBeenCalledTimes(8)
  } finally {
    close()
  }
})

test('模型多填编号时不创建草稿，以工具回执说明错误供主控修正', async () => {
  const { chats, close } = await mockOllama(['tools'], (round) =>
    round === 1
      ? { tool_calls: [call('propose_task', { text: '无效', taskId: 'pretend' })] }
      : { content: '请手动确认' },
  )
  try {
    expect(await harness.run(job, signal)).toBe('请手动确认')
    expect(chats[1]?.messages.at(-1)?.content).toContain('参数')
    expect(job.coordination?.propose).not.toHaveBeenCalled()
  } finally {
    close()
  }
})

test.each(['chat', 'task'] as const)('普通 %s 也要核实本机模型别名未指向云端', async (kind) => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url).endsWith('/tags')) return Response.json({ models: [{ name: 'local:latest' }] })
    if (String(url).endsWith('/show')) return Response.json({ remote_host: 'https://example.test' })
    return Response.json({ done: true, message: { content: 'unexpected' } })
  })
  await expect(harness.run({ ...job, kind, coordination: undefined }, signal)).rejects.toThrow('离线模型')
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/chat'))).toBe(false)
})

test('取消探测时不向本机 Ollama 发送请求', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'))
  await expect(harness.probe(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).not.toHaveBeenCalled()
})

test('Ollama 报告达到长度上限时不交付部分补丁', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url).endsWith('/tags')) return Response.json({ models: [{ name: 'local:latest' }] })
    if (String(url).endsWith('/show')) return Response.json({ capabilities: [] })
    return Response.json({ done: true, done_reason: 'length', message: { content: 'partial patch' } })
  })
  const onNative = vi.fn()
  await expect(harness.run({ ...job, kind: 'task', onNative }, signal)).rejects.toThrow('长度')
  expect(onNative).toHaveBeenLastCalledWith({ state: 'failed' })
})

test('Ollama 每次探测只供紧随其后的一轮复用，独立运行重新核对', async () => {
  const { close } = await mockOllama(['tools'], () => ({ content: 'ok' }))
  try {
    const agent = new OllamaHarness('local')
    const requests = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url).split('/').at(-1))
    await agent.probe()
    await agent.run(job, signal)
    expect(requests()).toEqual(['tags', 'show', 'chat'])
    await agent.run(job, signal)
    expect(requests().slice(3)).toEqual(['tags', 'show', 'chat'])
  } finally {
    close()
  }
})
