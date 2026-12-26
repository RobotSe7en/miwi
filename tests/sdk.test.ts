import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Job } from '../src/app/ports.ts'
import { SdkHarness } from '../src/harnesses/sdk/index.ts'

const stub = vi.hoisted(() => ({
  query: vi.fn(),
  server: vi.fn(),
  client: vi.fn(),
  auth: vi.fn(),
  create: vi.fn(),
  resume: vi.fn(),
  send: vi.fn(),
  abort: vi.fn(),
  close: vi.fn(),
  stop: vi.fn(),
}))

vi.mock('@anthropic-ai/claude-agent-sdk/core', async (importActual) => ({
  ...(await importActual<typeof import('@anthropic-ai/claude-agent-sdk/core')>()),
  query: stub.query,
  createSdkMcpServer: stub.server,
}))
vi.mock('@microsoft/copilot-sdk', async (importActual) => ({
  ...(await importActual<typeof import('@microsoft/copilot-sdk')>()),
  CopilotClient: class {
    constructor(options: unknown) {
      stub.client(options)
    }
    start = async () => {}
    stop = stub.stop
    getAuthStatus = stub.auth
    createSession = stub.create
    resumeSession = stub.resume
    forceStop = stub.stop
  },
}))

const text = vi.fn(),
  propose = vi.fn(),
  session = vi.fn()
const job: Job = {
  id: 'task',
  roomId: 'repo',
  memberId: 'user',
  kind: 'chat',
  text: '你好',
  cwd: '/empty',
  sessionId: 'old',
  onText: text,
  onSession: session,
}
function harness(driver: 'copilot' | 'claude') {
  return new SdkHarness({
    id: 'user',
    name: 'Test',
    description: '测试',
    canWrite: true,
    driver,
    executable: '/local/' + driver,
    model: 'model',
    home: '/isolated',
  })
}
beforeEach(() => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key')
  vi.stubEnv('UNRELATED_TOKEN', 'do-not-forward')
  stub.auth.mockResolvedValue({ isAuthenticated: true })
  stub.stop.mockResolvedValue([])
  stub.abort.mockResolvedValue(undefined)
  stub.close.mockResolvedValue(undefined)
  const response = {
    sessionId: 'current',
    sendAndWait: stub.send,
    abort: stub.abort,
    disconnect: stub.close,
  }
  stub.create.mockResolvedValue(response)
  stub.resume.mockResolvedValue(response)
  stub.send.mockResolvedValue({ data: { content: '回复' } })
  stub.query.mockImplementation(() => ({
    close: stub.close,
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', session_id: 'current' }
      yield {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '答' } },
      }
      yield { type: 'result', subtype: 'success', is_error: false, result: '答复' }
    },
  }))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

test('Claude 采用用户程序、拒绝内置工具，只有主对话可提案，任务无旧上下文', async () => {
  const driver = harness('claude')
  const coordination = { roster: '实施 B', propose, ask: vi.fn(), read: vi.fn() }
  await expect(driver.run({ ...job, coordination }, new AbortController().signal)).resolves.toBe('答复')
  const { options, prompt } = stub.query.mock.calls[0]![0]
  expect(prompt).toContain(job.text)
  expect(options).toMatchObject({
    pathToClaudeCodeExecutable: '/local/claude',
    cwd: job.cwd,
    model: 'model',
    resume: 'old',
    tools: [],
    strictMcpConfig: true,
    permissionMode: 'dontAsk',
    settingSources: [],
    skills: [],
  })
  expect(options.env.CLAUDE_CONFIG_DIR).toBe('/isolated')
  expect(options.env.UNRELATED_TOKEN).toBeUndefined()
  expect(text).toHaveBeenCalledWith('答')
  expect(session).toHaveBeenCalledWith('current')
  const [tool] = stub.server.mock.calls[0]![0].tools
  expect(tool.name).toBe('propose_task')
  await tool.handler({ text: '请补测试' })
  expect(propose).toHaveBeenCalledWith({ text: '请补测试' })
  await driver.run({ ...job, kind: 'task' }, new AbortController().signal)
  const task = stub.query.mock.calls[1]![0].options
  expect(task.resume).toBeUndefined()
  expect(task.allowedTools).toEqual([])
  expect(task.persistSession).toBe(false)
  expect(stub.server).toHaveBeenCalledTimes(1)
  expect(stub.close).toHaveBeenCalledTimes(2)
})

test('Claude 未配置 API Key 不启动推理，取消中止底层 SDK', async () => {
  const driver = harness('claude')
  vi.stubEnv('ANTHROPIC_API_KEY', undefined)
  await expect(driver.run(job, new AbortController().signal)).rejects.toThrow(/ANTHROPIC_API_KEY/)
  expect(stub.query).not.toHaveBeenCalled()
  vi.stubEnv('ANTHROPIC_API_KEY', 'test')
  const controller = new AbortController()
  stub.query.mockImplementation(({ options }) => ({
    close: stub.close,
    async *[Symbol.asyncIterator]() {
      controller.abort()
      options.abortController.signal.throwIfAborted()
      yield { type: 'result', subtype: 'success', is_error: false, result: '禁止晚到回复' }
    },
  }))
  await expect(driver.run(job, controller.signal)).rejects.toThrow()
  expect(stub.close).toHaveBeenCalled()
})

test('Copilot 使用外部 stdio 程序，续接不重启旧工作，禁止工具并转发增量', async () => {
  await expect(harness('copilot').run(job, new AbortController().signal)).resolves.toBe('回复')
  const runtime = stub.client.mock.calls[0]![0].runtime
  expect(runtime).toMatchObject({
    kind: 'spawned-stdio',
    path: '/local/copilot',
    baseDirectory: '/isolated',
  })
  expect(runtime.env.UNRELATED_TOKEN).toBeUndefined()
  expect(runtime.env.ANTHROPIC_API_KEY).toBeUndefined()
  const [id, options] = stub.resume.mock.calls[0]!
  expect(id).toBe('old')
  expect(options).toMatchObject({
    continuePendingWork: false,
    enableConfigDiscovery: false,
    tools: { availableTools: [] },
    events: { streaming: true },
  })
  expect((await options.permissions.onRequest()).kind).toMatch(/^denied/)
  options.events.onEvent({ type: 'assistant.message_delta', data: { deltaContent: '回' } })
  expect(text).toHaveBeenCalledWith('回')
  expect(session).toHaveBeenCalledWith('current')
  expect(stub.stop).toHaveBeenCalled()
})

test('Copilot 探测只查状态，未登录时不发送提示或创建会话', async () => {
  const driver = harness('copilot')
  await driver.probe()
  stub.auth.mockResolvedValue({ isAuthenticated: false })
  await expect(driver.run(job, new AbortController().signal)).rejects.toThrow(/登录/)
  expect(stub.send).not.toHaveBeenCalled()
  expect(stub.resume).not.toHaveBeenCalled()
  expect(stub.create).not.toHaveBeenCalled()
})

test('Copilot 取消后不返回晚到结果，实施任务新建会话', async () => {
  const driver = harness('copilot')
  const controller = new AbortController()
  stub.send.mockImplementation(async () => {
    controller.abort()
    return { data: { content: '晚到' } }
  })
  await expect(driver.run({ ...job, kind: 'task' }, controller.signal)).rejects.toThrow()
  expect(stub.abort).toHaveBeenCalled()
  expect(stub.create).toHaveBeenCalledTimes(1)
  expect(stub.resume).not.toHaveBeenCalled()
  expect(stub.stop).toHaveBeenCalled()
})

test('保留用户指定的 Claude 网关，SDK 诊断不会进入会话', async () => {
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://gateway.example.test')
  await harness('claude').run(job, new AbortController().signal)
  expect(stub.query.mock.calls[0]![0].options.env.ANTHROPIC_BASE_URL).toBe(
    'https://gateway.example.test',
  )
  stub.auth.mockRejectedValueOnce(new Error('stderr: private'))
  await expect(harness('copilot').probe()).rejects.toThrow(/^Copilot/)
})

test.each(['claude', 'copilot'] as const)(
  '%s 仅主会话有三种协调工具，返回独立任务 ID，停止后拒绝回调',
  async (driver) => {
    const abort = new AbortController()
    let seq = 0
    const coordination = {
      roster: '设计 A，执行 B',
      propose: vi.fn(async () => String(++seq)),
      ask: vi.fn(async () => 'q'),
      read: vi.fn(() => '已授权'),
    }
    const harnessed = harness(driver)
    await harnessed.run({ ...job, coordination }, abort.signal)
    const tools =
      driver === 'claude'
        ? stub.server.mock.calls[0]![0].tools
        : stub.resume.mock.calls[0]![1].tools.definitions
    expect(tools.map((t: { name: string }) => t.name)).toEqual(['propose_task', 'ask_user', 'read_task'])
    const invoke = async (index: number, input: object) => {
      const reply = await tools[index].handler(input)
      return driver === 'claude' ? reply.content[0].text : reply
    }
    expect(await invoke(0, { text: '设计', role: 'design' })).toBe('1')
    expect(await invoke(0, { text: '实施', role: 'execute', memberId: 'B' })).toBe('2')
    expect(await invoke(1, { question: '兼容旧版吗？' })).toBe('q')
    expect(await invoke(2, { taskId: '2' })).toBe('已授权')
    expect(coordination.read).toHaveBeenCalledWith('2')
    expect(propose).not.toHaveBeenCalled()
    await harnessed.run({ ...job, coordination, kind: 'task' }, abort.signal)
    if (driver === 'copilot') expect(stub.create.mock.calls[0]![0].tools.availableTools).toEqual([])
    else expect(stub.query.mock.calls[1]![0].options.allowedTools).toEqual([])
    abort.abort()
    await expect(invoke(0, { text: 'late' })).rejects.toThrow()
    expect(coordination.propose).toHaveBeenCalledTimes(2)
  },
)

test('Copilot 探测返回稳定的身份提示，隐藏用户名及企业地址', async () => {
  const member = harness('copilot')
  const auth = { isAuthenticated: true, login: 'example-user', host: 'example.test' }
  stub.auth.mockResolvedValue(auth)
  const first = await member.probe()
  expect(first).toMatch(/账号 [a-f0-9]{16}$/)
  expect(first).not.toContain('example')
  expect(await member.probe()).toBe(first)
  stub.auth.mockResolvedValue({ ...auth, login: 'second-user' })
  expect(await member.probe()).not.toBe(first)
})

test.each(['claude', 'copilot'] as const)('%s 以原生会话与终态作为任务核对证据', async (driver) => {
  const onNative = vi.fn()
  const agent = harness(driver)
  await agent.run({ ...job, kind: 'task', onNative }, new AbortController().signal)
  expect(onNative).toHaveBeenCalledWith({ sessionId: 'current', state: 'inProgress' })
  expect(onNative).toHaveBeenLastCalledWith({ state: 'completed' })
})

test('取消探测时不启动 Copilot SDK', async () => {
  await expect(harness('copilot').probe(AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(stub.client).not.toHaveBeenCalled()
})

test('Claude 即使标记成功也不能把超出长度的补丁交付实施', async () => {
  const onNative = vi.fn()
  stub.query.mockImplementation(() => ({
    close: stub.close,
    async *[Symbol.asyncIterator]() {
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        stop_reason: 'max_tokens',
        result: 'partial',
      }
    },
  }))
  await expect(
    harness('claude').run({ ...job, kind: 'task', onNative }, new AbortController().signal),
  ).rejects.toThrow()
  expect(onNative).toHaveBeenLastCalledWith({ state: 'failed' })
})

test('Copilot 从检测到实际发信期间切换账号时不续接、不投递', async () => {
  const driver = harness('copilot')
  stub.auth.mockResolvedValueOnce({ isAuthenticated: true, login: 'expected', host: 'example.test' })
  await driver.probe()
  stub.auth.mockResolvedValueOnce({ isAuthenticated: true, login: 'other', host: 'example.test' })
  await expect(driver.run(job, new AbortController().signal)).rejects.toThrow(/账号/)
  expect(stub.resume).not.toHaveBeenCalled()
  expect(stub.send).not.toHaveBeenCalled()
})
