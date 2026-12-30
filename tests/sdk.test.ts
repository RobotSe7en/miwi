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
  delegate = vi.fn(),
  session = vi.fn()
const job: Job = {
  id: 'turn',
  roomId: 'repo',
  memberId: 'user',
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
  stub.resume.mockResolvedValue({...response,sessionId:'old'})
  stub.send.mockResolvedValue({ data: { content: '回复' } })
  stub.query.mockImplementation(({options}) => ({
    close: stub.close,
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', session_id: options.resume ?? 'current', permissionMode: options.permissionMode ?? 'default' }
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

test.each([undefined, 'old'])('只读讨论限制 Claude 和 Copilot 原生工具，保留 wim 协作工具，续接 %s', async sessionId => {
  const coordination = { roster: '实施 B', delegate, ask: vi.fn(), read: vi.fn() }
  const onPermission = vi.fn(async () => true)
  const review = { ...job, sessionId, readOnly: true, coordination, onPermission }
  const signal = new AbortController().signal
  await harness('claude').run(review, signal)
  const { options } = stub.query.mock.calls[0]![0]
  expect(options.tools).toEqual(['Read', 'Grep', 'Glob'])
  expect(options.strictMcpConfig).toBe(true)
  expect(Object.keys(options.mcpServers)).toEqual(['wim'])
  expect(await options.canUseTool('Write', {})).toMatchObject({ behavior: 'deny' })
  await harness('copilot').run(review, signal)
  const config = sessionId ? stub.resume.mock.calls[0]![1] : stub.create.mock.calls[0]![0]
  expect(config.tools.availableTools).toEqual([
    'builtin:view', 'builtin:grep', 'builtin:glob',
    ...config.tools.definitions.map((t: { name: string }) => 'custom:' + t.name),
  ])
  expect(config.tools.definitions.length).toBeGreaterThan(0)
  expect(await config.permissions.onRequest({kind:'write',fileName:'source'}, {})).toMatchObject({
    kind: 'denied-no-approval-rule-and-could-not-request-from-user',
  })
  expect(onPermission).not.toHaveBeenCalled()
})

test('Claude 沿用原生权限与工具，使用指定程序和会话，仅在需要时加载协作工具', async () => {
  const driver = harness('claude')
  const coordination = { roster: '实施 B', delegate, ask: vi.fn(), read: vi.fn() }
  await expect(driver.run({ ...job, coordination }, new AbortController().signal)).resolves.toBe(
    '答复',
  )
  const { options, prompt } = stub.query.mock.calls[0]![0]
  expect(prompt).toContain(job.text)
  expect(options).toMatchObject({
    pathToClaudeCodeExecutable: '/local/claude',
    cwd: job.cwd,
    model: 'model',
    resume: 'old',
    settingSources: ['user', 'project', 'local'],
    persistSession: true,
  })
  expect(options.env.CLAUDE_CONFIG_DIR).toBe('/isolated')
  expect(options.env.UNRELATED_TOKEN).toBeUndefined()
  expect(text).toHaveBeenCalledWith('答')
  expect(session).toHaveBeenCalledWith('old')
  expect(stub.server.mock.calls[0]![0].name).toBe('wim')
  expect(Object.keys(options.mcpServers)).toEqual(['wim'])
  expect(options).not.toHaveProperty('allowedTools')
  expect(options).not.toHaveProperty('permissionMode')
  expect(options).not.toHaveProperty('tools')
  expect(await options.canUseTool('Read', { file_path: 'one.ts' })).toMatchObject({
    behavior: 'deny',
  })
  const [tool] = stub.server.mock.calls[0]![0].tools
  expect(tool.name).toBe('send_to_agent')
  await tool.handler({ text: '请补测试', memberId: 'B' })
  expect(delegate).toHaveBeenCalledWith({ text: '请补测试', memberId: 'B' })
  await driver.run({ ...job, sessionId: undefined }, new AbortController().signal)
  const fresh = stub.query.mock.calls[1]![0].options
  expect(fresh.resume).toBeUndefined()
  expect(fresh.mcpServers).toBeUndefined()
  expect(stub.server).toHaveBeenCalledTimes(1)
  expect(stub.close).toHaveBeenCalledTimes(2)
})

test('Claude 未配置 API Key 时可沿用 CLI 登录，取消会中止底层 SDK', async () => {
  const driver = harness('claude')
  vi.stubEnv('ANTHROPIC_API_KEY', undefined)
  await expect(driver.run(job, new AbortController().signal)).resolves.toBe('答复')
  expect(stub.query.mock.calls[0]![0].options.env.ANTHROPIC_API_KEY).toBeUndefined()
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

test('Copilot 使用外部 stdio 程序，续接不重启旧工作，转发增量并保留权限请求', async () => {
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
    tools: { definitions: [] },
    events: { streaming: true },
  })
  expect(options.tools).not.toHaveProperty('availableTools')
  expect(
    (await options.permissions.onRequest({ kind: 'shell', fullCommandText: 'node --test' })).kind,
  ).toMatch(/^denied/)
  options.events.onEvent({ type: 'assistant.message_delta', data: { deltaContent: '回' } })
  expect(text).toHaveBeenCalledWith('回')
  expect(session).toHaveBeenCalledWith('old')
  expect(stub.stop).toHaveBeenCalled()
})

test('Claude 和 Copilot 使用各自的原生强度配置', async () => {
  const signal = new AbortController().signal
  await harness('claude').run({ ...job, effort: 'high' }, signal)
  expect(stub.query.mock.calls[0]![0].options.effort).toBe('high')
  await harness('copilot').run({ ...job, effort: 'medium' }, signal)
  expect(stub.resume.mock.calls[0]![1].reasoningEffort).toBe('medium')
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

test('Copilot 取消后不返回晚到结果，未提供会话编号则新建聊天', async () => {
  const driver = harness('copilot')
  const controller = new AbortController()
  stub.send.mockImplementation(async () => {
    controller.abort()
    return { data: { content: '晚到' } }
  })
  await expect(driver.run({ ...job, sessionId: undefined }, controller.signal)).rejects.toThrow()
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
  '%s 仅主会话有三种协调工具，返回独立交接 ID，停止后拒绝回调',
  async (driver) => {
    const abort = new AbortController()
    let seq = 0
    const coordination = {
      roster: '设计 A，执行 B',
      delegate: vi.fn(async () => String(++seq)),
      ask: vi.fn(async () => 'q'),
      read: vi.fn(() => '已交付'),
    }
    const harnessed = harness(driver)
    await harnessed.run({ ...job, coordination }, abort.signal)
    const tools =
      driver === 'claude'
        ? stub.server.mock.calls[0]![0].tools
        : stub.resume.mock.calls[0]![1].tools.definitions
    expect(tools.map((t: { name: string }) => t.name)).toEqual([
      'send_to_agent',
      'ask_user',
      'read_delivery',
    ])
    const invoke = async (index: number, input: object) => {
      const reply = await tools[index].handler(input)
      return driver === 'claude' ? reply.content[0].text : reply
    }
    expect(await invoke(0, { text: '设计', memberId: 'A' })).toBe('1')
    expect(await invoke(0, { text: '实施', memberId: 'B' })).toBe('2')
    expect(await invoke(1, { question: '标题保留版本号吗？' })).toBe('q')
    expect(await invoke(2, { taskId: '2' })).toBe('已交付')
    expect(coordination.read).toHaveBeenCalledWith('2')
    expect(delegate).not.toHaveBeenCalled()
    await harnessed.run({ ...job, sessionId: undefined }, abort.signal)
    if (driver === 'copilot') expect(stub.create.mock.calls[0]![0].tools.definitions).toEqual([])
    else expect(stub.query.mock.calls[1]![0].options.mcpServers).toBeUndefined()
    abort.abort()
    await expect(invoke(0, { text: 'late' })).rejects.toThrow()
    expect(coordination.delegate).toHaveBeenCalledTimes(2)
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

test.each(['claude', 'copilot'] as const)('%s 以原生会话与终态作为核对证据', async (driver) => {
  const onNative = vi.fn()
  const agent = harness(driver)
  await agent.run({ ...job, onNative }, new AbortController().signal)
  expect(onNative).toHaveBeenCalledWith({ sessionId: 'old', state: 'inProgress' })
  expect(onNative).toHaveBeenLastCalledWith({ state: 'completed' })
})

test.each(['claude','copilot'] as const)('%s 请求续接却得到另一会话时，拒绝覆盖正确的会话或把它当成连续对话',async driver=>{
  const onNative=vi.fn(),onSession=vi.fn()
  if (driver==='claude')stub.query.mockImplementationOnce(()=>({
    close:stub.close,
    async *[Symbol.asyncIterator](){
      yield {type:'system',subtype:'init',permissionMode:'default',session_id:'different'}
      yield {type:'result',subtype:'success',result:'不应返回'}
    },
  }))
  else stub.resume.mockResolvedValueOnce({sessionId:'different',sendAndWait:stub.send})
  await expect(harness(driver).run({...job,onNative,onSession},new AbortController().signal)).rejects.toThrow(/未恢复指定会话/)
  expect(onSession).not.toHaveBeenCalled()
  expect(stub.send).not.toHaveBeenCalled()
  if(driver==='claude')expect(stub.query.mock.calls[0]![0].options.abortController.signal.aborted).toBe(true)
})

test('取消探测时不启动 Copilot SDK', async () => {
  await expect(harness('copilot').probe(AbortSignal.abort())).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(stub.client).not.toHaveBeenCalled()
})

test('Claude 即使标记成功也不能交付被截断的结果', async () => {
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
    harness('claude').run({ ...job, onNative }, new AbortController().signal),
  ).rejects.toThrow()
  expect(onNative).toHaveBeenLastCalledWith({ state: 'failed' })
})

test('Copilot 从检测到实际发信期间切换账号时不续接、不投递', async () => {
  const driver = harness('copilot')
  stub.auth.mockResolvedValueOnce({
    isAuthenticated: true,
    login: 'expected',
    host: 'example.test',
  })
  await driver.probe()
  stub.auth.mockResolvedValueOnce({ isAuthenticated: true, login: 'other', host: 'example.test' })
  await expect(driver.run(job, new AbortController().signal)).rejects.toThrow(/账号/)
  expect(stub.resume).not.toHaveBeenCalled()
  expect(stub.send).not.toHaveBeenCalled()
})

test('Claude 与 Copilot 分别归并原生工具调用和结果，不把参数与工具输出作为答复', async () => {
  const onStep = vi.fn()
  const signal = new AbortController().signal
  stub.query.mockImplementation(() => ({
    close: stub.close,
    async *[Symbol.asyncIterator]() {
      yield {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'SECRET' },
            { type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'node --test' } },
          ],
        },
      }
      yield {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'c', content: 'SECRET\n# pass 4\n# fail 0' },
          ],
        },
      }
      yield { type: 'result', subtype: 'success', result: '完成' }
    },
  }))
  await harness('claude').run({ ...job, onStep }, signal)
  expect(onStep.mock.calls[0]![0]).toMatchObject({
    id: 'c',
    state: 'running',
    kind: 'command',
    detail: 'node --test',
  })
  expect(onStep.mock.calls[1]![0]).toMatchObject({
    id: 'c',
    state: 'done',
    summary: '4 项通过，0 项失败',
  })
  const onModel = vi.fn()
  stub.send.mockImplementationOnce(async () => {
    const emit = stub.resume.mock.calls[0]![1].events.onEvent
    emit({ type: 'assistant.message', data: { model: 'copilot-actual' } })
    emit({ type: 'assistant.message', agentId: 'other', data: { model: 'unrelated' } })
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'g', toolName: 'view', arguments: { path: '/empty/app.ts' } },
    })
    emit({
      type: 'tool.execution_complete',
      data: { toolCallId: 'g', success: false, result: { content: 'SECRET' } },
    })
    emit({
      type: 'tool.execution_start',
      data: { toolCallId: 'shell', toolName: 'bash', arguments: { command: 'node --test' } },
    })
    emit({
      type: 'tool.execution_complete',
      data: {
        toolCallId: 'shell',
        success: true,
        shellExecution: { exitCode: 1 },
        result: { content: 'SECRET\n# pass 5\n# fail 1' },
      },
    })
    return { data: { content: '完成' } }
  })
  await harness('copilot').run({ ...job, onStep, onModel }, signal)
  expect(onModel.mock.calls).toEqual([['copilot-actual']])
  expect(onStep.mock.calls[2]![0]).toMatchObject({
    id: 'g',
    state: 'running',
    kind: 'read',
    files: ['app.ts'],
  })
  expect(onStep.mock.calls[3]![0]).toMatchObject({ id: 'g', state: 'failed' })
  expect(onStep.mock.calls[5]![0]).toMatchObject({
    id: 'shell',
    state: 'failed',
    exitCode: 1,
    summary: '5 项通过，1 项失败',
  })
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('SECRET')
})

test('Claude 群内转发授权使用群成员的展示名，不允许参数冒充收件人或泄露引文', async () => {
  const onPermission = vi.fn(async () => true)
  const message = { memberId:'pm', text:'复核', quote:'不应出现在授权卡片' }
  const group = {
    memberIds:['pm'], roster:'pm | 设计', mention:vi.fn(),
    describeCall: (name:string, params:unknown) =>
      name === 'mention_member' && params === message ? '邀请群成员回复 → 设计' : undefined,
  }
  await harness('claude').run({ ...job, onPermission, group }, new AbortController().signal)
  const { canUseTool } = stub.query.mock.calls[0]![0].options
  await canUseTool('mcp__wim__mention_member',message)
  await canUseTool('mcp__wim__mention_member',{ memberId:'other', description:'冒充设计' })
  expect(onPermission.mock.calls).toEqual([['邀请群成员回复 → 设计'], ['邀请群成员回复（mention_member）']])
})

test.each(['send_to_project', 'send_to_agent'])('Claude 原生确认仅显示有效委托去向 %s', async name => {
  const onPermission = vi.fn(async () => true)
  const fallback = name === 'send_to_project' ? '向项目分派任务（send_to_project）' : '向成员分派任务（send_to_agent）'
  const input = name === 'send_to_project' ? { projectId: crypto.randomUUID() } : { memberId: 'worker' }
  const label = fallback + (name === 'send_to_project' ? '→ 项目 · 开发' : '→ 开发')
  let valid = true
  const coordination = {
    roster: '', ask: vi.fn(), delegate, read: vi.fn(),
    sendProject: name === 'send_to_project' ? vi.fn() : undefined,
    describeCall: (tool: string, params: unknown) => tool === name && valid && params === input ? label : undefined,
  }
  await harness('claude').run({ ...job, onPermission, coordination }, new AbortController().signal)
  const { canUseTool } = stub.query.mock.calls[0]![0].options
  const tool = 'mcp__wim__' + name
  expect(await canUseTool(tool, input)).toEqual({ behavior: 'allow', updatedInput: input })
  valid = false
  for (const args of [input, {}, { command: '/private/path' }]) await canUseTool(tool, args)
  expect(onPermission.mock.calls).toEqual([[label], [fallback], [fallback], [fallback]])
})

test.each(['claude', 'copilot'] as const)('%s SDK 工具描述与调用传递同一个当轮项目编号', async driver => {
  const projectId = 'p-' + crypto.randomUUID()
  const sendProject = vi.fn(async () => 'receipt')
  const coordination = { projectIds: [projectId], roster: projectId + ' | 项目', ask: vi.fn(), delegate, read: vi.fn(), sendProject }
  await harness(driver).run({ ...job, coordination }, new AbortController().signal)
  const action = driver === 'claude' ? stub.server.mock.calls[0]![0].tools[0] :
    stub.resume.mock.calls[0]![1].tools.definitions[0]
  expect(action.name).toBe('send_to_project')
  await action.handler({ projectId: action.description.split('\n')[1].split(' | ')[0], text: '工作' })
  expect(sendProject).toHaveBeenCalledWith({ projectId, text: '工作' })
})

test.each(['claude','copilot'] as const)('%s 协作工具失败只回传可公开的提示，不转发宿主原始异常',async driver=>{
  const coordination = {roster:'dev',delegate:async()=>{throw Error('私有目录 /tmp/other-user')},ask:vi.fn(),read:vi.fn()}
  await harness(driver).run({...job,coordination},new AbortController().signal)
  const action = driver==='claude'?stub.server.mock.calls[0]![0].tools[0]:
    stub.resume.mock.calls[0]![1].tools.definitions[0]
  const result=await action.handler({text:'核对',memberId:'dev'}).catch((e:Error)=>e.message)
  expect(result).not.toContain('other-user')
  expect(result).toContain('不要重复投递')
})

test('Claude 首块立即显示，分片参数、进度和工具结果归到原调用，过滤子代理', async () => {
  const onStep = vi.fn()
  stub.query.mockImplementationOnce(()=>({
    close:stub.close,
    async *[Symbol.asyncIterator]() {
      const block = { type:'tool_use',name:'Bash',id:'c' }
      const start = {type:'stream_event',event:{type:'content_block_start',index:0,content_block:block}}
      yield start
      for (const partial_json of ['{"command":','"rg hello"}'])
        yield {type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json}}}
      yield {type:'stream_event',event:{type:'content_block_stop',index:0}}
      yield {type:'tool_progress',tool_use_id:'c',tool_name:'Bash',elapsed_time_seconds:2,description:'busy --token=HIDDEN'}
      yield {type:'assistant',parent_tool_use_id:'child',message:{content:[{...block,id:'child',input:{command:'rg HIDDEN'}}]}}
      yield {type:'user',message:{content:[{type:'tool_result',tool_use_id:'c',content:'found'}]}}
      yield {type:'result',subtype:'success',result:'ok'}
    },
  }))
  await harness('claude').run({...job,onStep},new AbortController().signal)
  const rows = onStep.mock.calls.map(([s])=>s)
  expect(rows[0]).toMatchObject({id:'c',kind:'command',state:'running'})
  expect(rows.some(s=>s.command==='rg hello')).toBe(true)
  expect(rows.at(-2)).toMatchObject({durationMs:2000,detail:expect.stringContaining('busy')})
  expect(rows.at(-1)).toMatchObject({state:'done',output:'found'})
  expect(JSON.stringify(rows)).not.toMatch(/HIDDEN|child/)
})

test('Copilot 命令路径、实时标准输出、进度与失败信息', async () => {
  const onStep = vi.fn()
  stub.send.mockImplementationOnce(async()=>{
    const emit = (type:string,data:object) =>
      stub.resume.mock.calls[0]![1].events.onEvent({type,data:{toolCallId:'c',...data}})
    emit('tool.execution_start',{toolName:'bash',shellToolInfo:{displayCommand:'rg hi',possiblePaths:['/empty/a.ts']}})
    emit('tool.shell_output',{text:'result\n'})
    emit('tool.execution_progress',{progressMessage:'scanning API_KEY=HIDDEN'})
    emit('tool.execution_complete',{success:false,error:{message:'error /tmp/HIDDEN'}})
    return {data:{content:'ok'}}
  })
  await harness('copilot').run({...job,onStep},new AbortController().signal)
  const rows = onStep.mock.calls.map(([s])=>s)
  expect(rows[0]).toMatchObject({files:['a.ts'],command:'rg hi'})
  expect(rows[1].outputDelta).toBe('result\n')
  expect(rows[2].detail).toContain('scanning')
  expect(rows[3]).toMatchObject({state:'failed',output:'error [本机路径]'})
  expect(JSON.stringify(rows)).not.toContain('HIDDEN')
})

test('Claude 和 Copilot 各自列出 SDK 的权限模式', async () => {
  expect((await harness('claude').models()).approvals?.map(o=>o.id)).toEqual([
    'default','acceptEdits','plan','auto','dontAsk','bypassPermissions'
  ])
  expect((await harness('copilot').models()).approvals?.map(o=>o.id)).toEqual(['manual','assisted','allow-all'])
})

test.each(['default','acceptEdits','plan','auto','dontAsk','bypassPermissions'])('Claude 新聊天和续接传递 %s，仅显式跳过权限检查时传 SDK 要求的开关', async approval => {
  for(const sessionId of [undefined,'old']) {
    await harness('claude').run({ ...job, approval, sessionId }, new AbortController().signal)
    const { options } = stub.query.mock.calls.at(-1)![0]
    expect(options.permissionMode).toBe(approval)
    if(approval==='bypassPermissions') expect(options.allowDangerouslySkipPermissions).toBe(true)
    else expect(options).not.toHaveProperty('allowDangerouslySkipPermissions')
    expect(await options.canUseTool('Bash', { command: 'pwd' })).toMatchObject({ behavior: 'deny' })
  }
})

test.each(['turbo','allow-all'])('Claude 拒绝其他程序的 %s，不启动查询', async approval => {
  await expect(harness('claude').run({ ...job, approval }, new AbortController().signal)).rejects.toThrow(/审批/)
  expect(stub.query).not.toHaveBeenCalled()
})

test('Claude 初始化模式被降级立即终止，不接受后续成功', async () => {
  const onNative = vi.fn()
  stub.query.mockImplementationOnce(() => ({
    close: stub.close,
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', permissionMode: 'default', session_id: 'current' }
      yield { type: 'result', subtype: 'success', result: '不应返回' }
    },
  }))
  await expect(harness('claude').run({ ...job, onNative, approval: 'auto' }, new AbortController().signal))
    .rejects.toThrow(/未采用所选审批方式/)
  expect(stub.query.mock.calls[0]![0].options.abortController.signal.aborted).toBe(true)
  expect(stub.close).toHaveBeenCalled()
  expect(session).not.toHaveBeenCalled()
  expect(onNative).toHaveBeenLastCalledWith({ state: 'failed' })
})

test('Copilot 不接受其他程序的权限模式', async () => {
  await expect(harness('copilot').run({ ...job, approval: 'bypassPermissions' }, new AbortController().signal))
    .rejects.toThrow('此程序不支持所选审批方式')
  expect(stub.client).not.toHaveBeenCalled()
})

test.each(['manual','assisted','allow-all'])('Copilot 新建和恢复用原生 %s。只有程序明确准许的辅助审核才自动接受',async approval=>{
  for (const sessionId of [undefined,'old']) {
    const response={sessionId:sessionId??'current',sendAndWait:stub.send,permissionModeResult:{success:true,mode:approval}}
    const operation=sessionId?stub.resume:stub.create
    operation.mockResolvedValueOnce(response)
    const onPermission=vi.fn(async()=>false)
    await harness('copilot').run({...job,approval,sessionId,onPermission},new AbortController().signal)
    const options=operation.mock.calls.at(-1)!.at(-1).permissions
    expect(options.mode).toBe(approval)
    const check=(canAcceptAssistedApproval:boolean,requiresHumanApproval:boolean)=>
      options.onRequest({kind:'shell',fullCommandText:'pwd'},{canAcceptAssistedApproval,requiresHumanApproval})
    const assisted=await check(true,false)
    if(approval==='assisted') {
      expect(assisted).toMatchObject({kind:'attributed',result:{kind:'approve-once'},
        decisionContext:{source:'assisted_approval'}})
      expect(onPermission).not.toHaveBeenCalled()
    } else expect(onPermission).toHaveBeenCalledOnce()
    for (const answer of [await check(false,false),await check(true,true)])
      expect(answer.kind).toMatch(/^denied/)
  }
})

test('Copilot 原生程序拒绝、忽略或降级审批方式时，不发送输入',async()=>{
  for(const result of [undefined,{success:false,mode:'assisted'},{success:true,mode:'manual'}]) {
    stub.resume.mockResolvedValueOnce({sessionId:'current',sendAndWait:stub.send,permissionModeResult:result})
    await expect(harness('copilot').run({...job,approval:'assisted'},new AbortController().signal)).rejects.toThrow(/审批方式/)
  }
  expect(stub.send).not.toHaveBeenCalled()
})

test('Claude 只流式呈现明确请求的公开摘要，保留工具小结，忽略签名和隐藏块', async()=>{
  const onStep = vi.fn()
  stub.query.mockImplementationOnce(()=>({
    close:stub.close,
    async *[Symbol.asyncIterator]() {
      const stream = (event:object)=>({type:'stream_event',event:{index:0,...event}})
      yield stream({type:'content_block_start',content_block:{type:'thinking',thinking:''}})
      yield stream({type:'content_block_delta',delta:{type:'thinking_delta',thinking:'先核对'}})
      yield stream({type:'content_block_delta',delta:{type:'signature_delta',signature:'PRIVATE'}})
      yield stream({type:'content_block_delta',delta:{type:'thinking_delta',thinking:'范围'}})
      yield stream({type:'content_block_stop'})
      yield stream({type:'content_block_start',content_block:{type:'redacted_thinking',data:'PRIVATE'}})
      yield stream({type:'content_block_stop'})
      yield {type:'tool_use_summary',uuid:'done',summary:'已核对两处'}
      yield {type:'result',subtype:'success',result:'ok'}
    },
  }))
  await harness('claude').run({...job,publicActivity:true,onStep},new AbortController().signal)
  expect(stub.query.mock.calls[0]![0].options.extraArgs['thinking-display']).toBe('summarized')
  const rows=onStep.mock.calls.map(([s])=>s)
  expect(rows[0]).toMatchObject({kind:'summary',state:'running',detail:'先核对'})
  expect(rows[2]).toMatchObject({id:rows[0].id,kind:'summary',state:'done',detail:'先核对范围'})
  expect(rows.at(-1)).toMatchObject({kind:'update',detail:'已核对两处'})
  expect(JSON.stringify(rows)).not.toContain('PRIVATE')
})

test('Copilot 请求时间线摘要，工具 JSON 完整后才公开，回包保留结构化数据', async()=>{
  const onStep=vi.fn()
  stub.send.mockImplementationOnce(async()=>{
    const emit = (type:string,data:object) => stub.resume.mock.calls[0]![1].events.onEvent({type,data})
    emit('assistant.reasoning_delta',{reasoningId:'s',deltaContent:'查找'})
    emit('assistant.reasoning',{reasoningId:'s',content:'查找引用'})
    emit('assistant.tool_call_delta',{toolCallId:'c',toolName:'findDoc',inputDelta:'{"token":"PRIV'})
    emit('assistant.tool_call_delta',{toolCallId:'c',inputDelta:'ATE","q":"hello"}'})
    emit('tool.execution_start',{toolCallId:'c',toolName:'findDoc'})
    emit('tool.execution_complete',{toolCallId:'c',success:true,result:{content:'ok',structuredContent:{hits:3}}})
    return {data:{content:'ok'}}
  })
  await harness('copilot').run({...job,publicActivity:true,onStep},new AbortController().signal)
  expect(stub.resume.mock.calls[0]![1].reasoningSummary).toBe('detailed')
  const rows=onStep.mock.calls.map(([s])=>s)
  expect(rows[0]).toMatchObject({kind:'summary',state:'running',detail:'查找'})
  expect(rows[1]).toMatchObject({id:rows[0].id,kind:'summary',state:'done',detail:'查找引用'})
  expect(rows.find(row=>row.parameters)?.parameters).toContain('hello')
  expect(rows.at(-1)?.output).toMatch(/ok[\s\S]*hits/)
  expect(JSON.stringify(rows)).not.toContain('PRIV')
})
