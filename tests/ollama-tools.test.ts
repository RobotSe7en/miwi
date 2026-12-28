import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, test, expect, vi } from 'vitest'
import { OllamaHarness } from '../src/harnesses/ollama.ts'
import type { Job } from '../src/app/ports.ts'

const harness = new OllamaHarness('local')
const signal = new AbortController().signal
const job: Job = {
  text: '计划',
  id: '1',
  memberId: '2',
  roomId: '3',
  coordination: {
    roster: '设计',
    delegate: vi.fn(async () => 'work-1'),
    ask: vi.fn(async () => 'q-1'),
    read: vi.fn(() => '执行中'),
  },
}
const call = (name: string, args: object) => ({ function: { name, arguments: args } })
const fake = 'send_to_agent({"text":"伪造"})'

async function mockOllama(capabilities: string[], reply: (round: number) => object) {
  const chats: { tools?: { function: { name: string } }[]; messages: { content: string }[] }[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url === '/api/tags') res.end(JSON.stringify({ models: [{ name: 'local:latest' }] }))
    else if (req.url === '/api/show') res.end(JSON.stringify({ capabilities }))
    else if (req.url === '/api/chat') {
      chats.push(JSON.parse(body))
      res.end(
        JSON.stringify({ model: 'local:latest', message: reply(chats.length) }) +
          '\n{"done":true}\n',
      )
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

test('本机 Ollama 只使用原生工具，按顺序委托、询问、查询并将回执交还模型', async () => {
  const { chats, close } = await mockOllama(['tools'], (round) =>
    round === 1
      ? {
          tool_calls: [
            call('send_to_agent', { text: '设计', memberId: 'A' }),
            call('ask_user', { question: '继续吗' }),
          ],
        }
      : round === 2
        ? { tool_calls: [call('read_delivery', { taskId: 'work-1' })] }
        : { content: fake },
  )
  try {
    expect(await harness.probe()).toMatch(/ · 支持工具$/)
    const onStep = vi.fn()
    const onModel = vi.fn()
    expect(await harness.run({ ...job, onStep, onModel }, signal)).toBe(fake)
    expect(onModel).toHaveBeenCalledWith('local:latest')
    expect(onStep.mock.calls.map(([s]) => s.state)).toEqual([
      'running',
      'done',
      'running',
      'done',
      'running',
      'done',
    ])
    expect(JSON.stringify(onStep.mock.calls)).not.toContain('继续吗')
    expect(chats[0]?.tools?.map((t) => t.function.name)).toEqual([
      'send_to_agent',
      'ask_user',
      'read_delivery',
    ])
    expect(chats[1]?.messages.slice(-2).map((m) => m.content)).toEqual(['work-1', 'q-1'])
    expect(chats[2]?.messages.at(-1)?.content).toBe('执行中')
    expect(job.coordination?.delegate).toHaveBeenCalledTimes(1)
    expect(job.coordination?.read).toHaveBeenCalledWith('work-1')
  } finally {
    close()
  }
})

test('无工具能力或不参与协作时维持普通推理，忽略工具调用', async () => {
  const capabilities = ['completion']
  const { chats, close } = await mockOllama(capabilities, () => ({
    content: fake,
    tool_calls: [call('send_to_agent', { text: '伪造' })],
  }))
  try {
    expect(await harness.probe()).not.toContain('支持工具')
    expect(await harness.run(job, signal)).toBe(fake)
    capabilities.push('tools')
    expect(await harness.run({ ...job, coordination: undefined }, signal)).toBe(fake)
    expect(chats.every((c) => !c.tools)).toBe(true)
    expect(job.coordination?.delegate).not.toHaveBeenCalled()
  } finally {
    close()
  }
})

test('本机模型无限重复调用时停止本轮', async () => {
  const { close } = await mockOllama(['tools'], () => ({ tool_calls: [call('read_delivery', {})] }))
  try {
    await expect(harness.run(job, signal)).rejects.toThrow('上限')
    expect(job.coordination?.read).toHaveBeenCalledTimes(8)
  } finally {
    close()
  }
})

test('模型多填编号时不发信，以工具回执说明错误供项目负责人修正', async () => {
  const { chats, close } = await mockOllama(['tools'], (round) =>
    round === 1
      ? { tool_calls: [call('send_to_agent', { text: '无效', taskId: 'pretend' })] }
      : { content: '请手动确认' },
  )
  try {
    expect(await harness.run(job, signal)).toBe('请手动确认')
    expect(chats[1]?.messages.at(-1)?.content).toContain('参数')
    expect(job.coordination?.delegate).not.toHaveBeenCalled()
  } finally {
    close()
  }
})

test('支持工具的本地协作者只收到本轮能力，可发布进度并明确求助', async () => {
  const { chats, close } = await mockOllama(['tools'], (round) =>
    round === 1
      ? { tool_calls: [call('publish_progress', { summary: '正在整理' })] }
      : { content: '完成' },
  )
  const publish = vi.fn(async () => '已发布')
  try {
    await harness.run(
      {
        ...job,
        coordination: undefined,
        participation: { read: () => '', publish, requestHelp: async () => '' },
      },
      signal,
    )
    expect(publish).toHaveBeenCalledWith('正在整理')
    expect(
      chats[0]?.tools?.map((tool: { function: { name: string } }) => tool.function.name),
    ).toEqual(['read_delivery', 'publish_progress', 'request_help'])
  } finally {
    close()
  }
})

test('模型别名指向云端时不发送消息', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url).endsWith('/tags')) return Response.json({ models: [{ name: 'local:latest' }] })
    if (String(url).endsWith('/show')) return Response.json({ remote_host: 'https://example.test' })
    return Response.json({ done: true, message: { content: 'unexpected' } })
  })
  await expect(harness.run({ ...job, coordination: undefined }, signal)).rejects.toThrow('离线模型')
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/chat'))).toBe(false)
})

test('取消探测时不向本机 Ollama 发送请求', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'))
  await expect(harness.probe(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).not.toHaveBeenCalled()
})

test('Ollama 报告达到长度上限时不交付不完整回复', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url).endsWith('/tags')) return Response.json({ models: [{ name: 'local:latest' }] })
    if (String(url).endsWith('/show')) return Response.json({ capabilities: [] })
    return Response.json({
      done: true,
      done_reason: 'length',
      message: { content: 'partial patch' },
    })
  })
  const onNative = vi.fn()
  await expect(harness.run({ ...job, onNative }, signal)).rejects.toThrow('长度')
  expect(onNative).toHaveBeenLastCalledWith({ state: 'failed' })
})

test('Ollama 每次探测只供紧随其后的一轮复用，独立运行重新检查', async () => {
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

test('Ollama 传递当轮不透明项目编号且保留最终回复中的合法标识', async () => {
  const projectId = 'p-' + crypto.randomUUID()
  const sendProject = vi.fn(async () => 'receipt')
  const coordination = { ...job.coordination!, projectIds: [projectId], roster: projectId + ' | 项目', sendProject }
  const answer = '日志 installed-codex send_to_project ' + projectId
  const { chats, close } = await mockOllama(['tools'], round => round === 1 ?
    { tool_calls: [call('send_to_project', { projectId, text: '工作' })] } : { content: answer })
  try {
    expect(await harness.run({ ...job, coordination }, signal)).toBe(answer)
    expect(JSON.stringify(chats[0]?.tools)).toContain(projectId)
    expect(sendProject).toHaveBeenCalledWith({ projectId, text: '工作' })
  } finally { close() }
})

test('Ollama 只把独立提供的摘要写入执行过程，思考字段不进入正文和工具记录',async()=>{
  const {close}=await mockOllama(['completion'],()=>({content:'答复',thinking:'PRIVATE',thinking_summary:'检查约束'}))
  const onStep=vi.fn(),onText=vi.fn()
  try {
    expect(await harness.run({...job,onStep,onText,publicActivity:true},signal)).toBe('答复')
    expect(onStep.mock.calls.map(([step])=>step.state)).toEqual(['running','done'])
    expect(onStep.mock.calls[0]![0]).toMatchObject({kind:'summary',detail:'检查约束'})
    expect(onText.mock.calls).toEqual([['答复']])
    expect(JSON.stringify(onStep.mock.calls)).not.toContain('PRIVATE')
  }finally{close()}
})
