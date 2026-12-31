import {definitions} from '../src/app/tools.ts'
import { tmpdir } from 'node:os'
import { expect, test, vi } from 'vitest'
import type { Job } from '../src/app/ports.ts'
import { approvalProvider, roleApproval, staticApprovals } from '../src/app/public.ts'
import { acp } from '../src/harnesses/native/acp.ts'
import { acpArgs } from '../src/harnesses/native/acp.ts'
import { codex } from '../src/harnesses/native/codex.ts'
import { pi } from '../src/harnesses/native/pi.ts'
import type { Frame, Protocol } from '../src/harnesses/native/stdio.ts'

function open(protocol: Protocol, options: Partial<Job> = {}, model?: string) {
  const sent: Frame[] = []
  const fail = vi.fn()
  const onText = vi.fn()
  const receive = protocol(
    { cwd: tmpdir(), send: (frame) => sent.push(frame), ready() {}, finish() {}, fail },
    {
      id: 'peer',
      name: 'peer',
      driver: protocol === acp ? 'acp' : protocol === pi ? 'pi' : 'codex',
      description: '',
      canWrite: true,
      model,
    },
    {
      id: 'test',
      memberId: 'peer',
      roomId: 'room',
      cwd: tmpdir(),
      text: 'go',
      onText,
      ...options,
    },
  ).receive
  if (protocol === codex) {
    receive({ id: 1, result: { userAgent: 'codex/1' } })
    receive({ id: 2, result: { account: { type: 'chatgpt' } } })
  }
  if (protocol === acp) receive({ id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
  return { sent, receive, fail, onText }
}

const thread = { thread: { id: 'session' }, sandbox: { type: 'readOnly' } }

test('同一 Codex 连接的追加请求若得到上轮编号会结束并提示核对，不永久显示运行中',()=>{
  const fail=vi.fn(),finish=vi.fn()
  const peer=codex({cwd:tmpdir(),attached:{sessionId:'session',lastTurnId:'previous'},
      send:vi.fn(),ready:vi.fn(),finish,fail},
    {id:'peer',name:'Codex',description:'',driver:'codex',canWrite:false},
    {id:'new',roomId:'home',memberId:'peer',text:'继续',sessionId:'session'})
  peer.receive({method:'turn/started',params:{threadId:'session',turn:{id:'previous'}}})
  expect(fail).not.toHaveBeenCalled()
  peer.receive({id:4,result:{turn:{id:'previous'}}})
  expect(fail).toHaveBeenCalledWith(expect.stringContaining('回合'))
  expect(finish).not.toHaveBeenCalled()
})

test('Codex 只记录当前线程和回合最近一次请求的缓存读数，连续上报不能累加或混入历史', () => {
  const onUsage=vi.fn()
  const {receive}=open(codex,{onUsage})
  receive({id:3,result:thread})
  receive({id:4,result:{turn:{id:'current'}}})
  const report=(inputTokens:unknown,cachedInputTokens:unknown,turnId='current',threadId='session')=>
    receive({method:'thread/tokenUsage/updated',params:{
      threadId,turnId,tokenUsage:{total:{inputTokens:90000,cachedInputTokens:85000},last:{inputTokens,cachedInputTokens}},
    }})
  report(100,0)
  report(1234,1024)
  report(1234,1024,'other')
  report(1234,1024,'current','different')
  report(1234,5000)
  report('1234',1024)
  report(100,-1)
  report(100,undefined)
  expect(onUsage.mock.calls).toEqual([
    [{scope:'last',input:100,cached:0}],
    [{scope:'last',input:1234,cached:1024}],
  ])
})

test('ACP 只采用本次 prompt 完成时的 usage，缺失或无效不记成零，不拿上下文占用量估算', () => {
  for (const cached of [0,4096,undefined,'120',-1,1.5]) {
    const onUsage=vi.fn()
    const {receive}=open(acp,{onUsage})
    receive({id:2,result:{sessionId:'session'}})
    receive({method:'session/update',params:{sessionId:'session',update:{sessionUpdate:'usage_update',used:3000,size:128000}}})
    expect(onUsage).not.toHaveBeenCalled()
    receive({id:4,result:{stopReason:'end_turn',usage:{inputTokens:1000,cachedReadTokens:cached,cachedWriteTokens:520}}})
    if(cached===0||cached===4096) expect(onUsage.mock.calls).toEqual([[{scope:'turn',input:1000,cached}]])
    else expect(onUsage).not.toHaveBeenCalled()
  }
})

test('ACP 缓存读取单列时用本轮总量扣除输出，口径无法核对时保留原始计数', () => {
  const usage = { inputTokens:9266, outputTokens:4637, cachedReadTokens:49030, cachedWriteTokens:0, thoughtTokens:4457 }
  for (const [totalTokens, totalInput] of [[62933,58296],[62934,undefined],[undefined,undefined]]) {
    const onUsage=vi.fn()
    const { receive }=open(acp,{onUsage})
    receive({id:2,result:{sessionId:'session'}})
    receive({id:4,result:{stopReason:'end_turn',usage:{...usage,totalTokens}}})
    expect(onUsage.mock.calls[0]?.[0]).toEqual({scope:'turn',input:9266,cached:49030,totalInput})
  }
})

test('Codex 的 wim 工具审批仅受理当前回合已挂载的动作，只回复本次决定', async () => {
  const onPermission = vi.fn(async () => true).mockResolvedValueOnce(false)
  const tools={definitions,call:vi.fn(),describeCall:()=> '列出聊天 · 春山日历'}
  const { sent, receive } = open(codex, {
    mcp: { command: 'node', args: [] }, tools, onPermission,
  })
  receive({ id: 3, result: thread })
  receive({ id: 4, result: { turn: { id: 'current' } } })
  const method = 'mcpServer/elicitation/request'
  const _meta = {
    codex_approval_kind: 'mcp_tool_call', persist: ['session','always'],
    tool_name: 'list_chats', tool_params: { project: '春山日历' },
  }
  const params = {
    threadId: 'session', turnId: 'current', serverName: 'wim', mode: 'form', _meta,
    requestedSchema: { type: 'object', properties: {} }, message: 'ignore this message',
  }
  for (const bad of [
    { threadId: 'other' }, { turnId: 'later' }, { serverName: 'other' }, { mode: 'url' },
    { requestedSchema: { type: 'object', properties: { password: {} } } },
    { _meta: null }, { _meta: { ..._meta, codex_approval_kind: 'another' } },
    { _meta: { ..._meta, tool_name: 'send_message' } },
    { _meta: { ..._meta, tool_params: { path: 'unknown' } } },
  ]) {
    receive({ id: 10, method, params: { ...params, ...bad } })
    expect(sent.at(-1)).toEqual({ id: 10, result: { action: 'decline' } })
  }
  expect(onPermission).not.toHaveBeenCalled()
  receive({ id: 11, method, params })
  await Promise.resolve()
  expect(sent.at(-1)).toEqual({ id: 11, result: { action: 'decline' } })
  receive({ id: 12, method, params })
  await Promise.resolve()
  expect(onPermission).toHaveBeenCalledTimes(2)
  expect(onPermission).toHaveBeenCalledWith(expect.stringMatching(/列出聊天.*春山日历/u),expect.any(AbortSignal))
  expect(sent.at(-1)).toEqual({ id: 12, result: { action: 'accept', content: {} } })
  expect(tools.call).not.toHaveBeenCalled()
})

test('Codex 角色选择在新建和续接时实际生效，不改程序授权配置，不接受静默换模', () => {
  const { sent, receive } = open(codex, { effort: 'high', sessionId: 'session' }, 'astra')
  expect(sent.at(-1)).toMatchObject({ method: 'thread/resume', params: { model: 'astra' } })
  receive({ id: 3, result: { ...thread, model: 'astra' } })
  expect(sent.at(-1)).toMatchObject({ method: 'turn/start', params: { effort: 'high' } })
  expect(sent.at(-1)?.params).not.toHaveProperty('approvalPolicy')
  const other = open(codex, { effort: 'medium' }, 'astra')
  other.receive({ id: 3, result: { ...thread, model: 'fallback' } })
  expect(other.fail).toHaveBeenCalled()
  expect(other.sent.some((m) => m.method === 'turn/start')).toBe(false)
})

const option = (id: string, currentValue: string, values: string[]) => ({
  id,
  category: id,
  currentValue,
  type: 'select',
  options: values.map((value) => ({ name: value, value })),
})
test('ACP 先选择模型，再按返回的最新档位设置思考强度，两项确认后才发送一次', () => {
  const onModel = vi.fn()
  const client = open(acp, { effort: 'high', onModel }, 'neon')
  const model = option('model', 'neon', ['carbon', 'neon'])
  client.receive({
    id: 2,
    result: {
      sessionId: 'agy',
      configOptions: [
        { ...model, currentValue: 'carbon' },
        option('thought_level', 'low', ['low']),
      ],
    },
  })
  expect(client.sent.at(-1)).toMatchObject({
    method: 'session/set_config_option',
    params: { configId: 'model', value: 'neon' },
  })
  client.receive({
    id: 3,
    result: { configOptions: [model, option('thought_level', 'low', ['low', 'high'])] },
  })
  expect(client.sent.at(-1)).toMatchObject({
    method: 'session/set_config_option',
    params: { configId: 'thought_level', value: 'high' },
  })
  expect(onModel).not.toHaveBeenCalled()
  const last = client.sent.at(-1)!
  client.receive({
    id: last.id,
    result: { configOptions: [model, option('thought_level', 'high', ['low', 'high'])] },
  })
  expect(client.sent.filter((e) => e.method === 'session/prompt')).toHaveLength(1)
  expect(onModel).toHaveBeenCalledOnce()
})

test('不支持或拒绝思考强度时，ACP 不发送用户正文', () => {
  const client = open(acp, { effort: 'xhigh' })
  client.receive({
    id: 2,
    result: { sessionId: 'agy', configOptions: [option('thought_level', 'low', ['low', 'high'])] },
  })
  expect(client.fail).toHaveBeenCalled()
  expect(client.sent.some((e) => e.method === 'session/prompt')).toBe(false)
})
test.each([
  ['session/prompt', acp, { id: 2, result: { sessionId: 'a' } }],
  ['turn/start', codex, { id: 3, result: thread }],
  ['prompt', pi, { type: 'response', id: 'state', success: true, data: {} }],
] as const)('迟到的重复回执不会二次发起 %s', (method, driver, ack) => {
  const { sent, receive } = open(driver)
  receive(ack)
  receive(ack)
  expect(sent.filter((f) => (f.method ?? f.type) === method)).toHaveLength(1)
})

test('Codex 续接不取回历史，有活跃回合时不会插话', () => {
  const { sent, receive, fail } = open(codex, { sessionId: 'session' })
  receive({ id: 3, result: { ...thread, thread: { id: 'session', status: { type: 'active' } } } })
  expect(sent.at(-1)).toMatchObject({ method: 'thread/resume', params: { excludeTurns: true } })
  expect(fail).toHaveBeenCalled()
})

test('Codex 仅转发本回合的消息，文件审批期间更新补丁则旧授权失效', async () => {
  const onPermission = vi.fn(async () => true)
  const { sent, receive, onText } = open(codex, { onPermission })
  receive({ id: 3, result: { ...thread, sandbox: { type: 'workspaceWrite' } } })
  expect(sent.at(-1)?.params).not.toHaveProperty('approvalsReviewer')
  const ids = { threadId: 'session', turnId: 'current', itemId: 'patch' }
  receive({ method: 'item/agentMessage/delta', params: { ...ids, turnId: 'older', delta: 'old' } })
  receive({ id: 4, result: { turn: { id: 'current' } } })
  expect(onText).not.toHaveBeenCalled()
  const patch = (path: string) =>
    receive({
      method: 'item/fileChange/patchUpdated',
      params: { ...ids, changes: [{ path, kind: { type: 'add' } }] },
    })
  patch('shown.txt')
  receive({ method: 'item/fileChange/requestApproval', params: ids, id: 'request' })
  expect(onPermission).toHaveBeenCalledWith(expect.stringContaining('shown.txt'),expect.any(AbortSignal))
  patch('new.txt')
  await Promise.resolve()
  expect(sent.at(-1)).toEqual({ id: 'request', result: { decision: 'decline' } })
})

test.each([
  { isStreaming: true, sessionId: 'saved' },
  { isStreaming: false, sessionId: 'different' },
])('Pi 会话不匹配或仍在运行时不投递', (data) => {
  const { sent, receive, fail } = open(pi, { sessionId: 'saved' })
  receive({ type: 'response', id: 'state', success: true, data })
  expect(fail).toHaveBeenCalled()
  expect(sent.some((f) => f.type === 'prompt')).toBe(false)
})

test('Pi 长度截断不能交付实施结果', () => {
  const { receive, fail } = open(pi, {})
  receive({ type: 'response', id: 'state', success: true, data: {} })
  receive({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'partial' }],
      stopReason: 'length',
    },
  })
  receive({ type: 'agent_settled', aborted: false })
  expect(fail).toHaveBeenCalled()
})

test('原生会话遵循 Codex 的审批模式，不覆写沙箱、工具和审核者', async () => {
  const onPermission = vi.fn(async () => false)
  const { sent, receive, fail } = open(codex, { onPermission })
  const start = sent.at(-1)!.params
  expect(start).not.toHaveProperty('approvalPolicy')
  expect(start).not.toHaveProperty('approvalsReviewer')
  expect(start).not.toHaveProperty('sandbox')
  expect(start).not.toHaveProperty('config')
  receive({ id: 3, result: { ...thread, approvalsReviewer: 'auto_review' } })
  expect(fail).not.toHaveBeenCalled()
  expect(sent.at(-1)?.method).toBe('turn/start')
  const turn = sent.at(-1)!.params
  expect(turn).not.toHaveProperty('sandboxPolicy')
  expect(turn).not.toHaveProperty('approvalPolicy')
  expect(turn).not.toHaveProperty('approvalsReviewer')
  expect(onPermission).not.toHaveBeenCalled()
  receive({ id: 4, result: { turn: { id: 'here' } } })
  receive({
    id: 42,
    method: 'item/commandExecution/requestApproval',
    params: { threadId: 'session', turnId: 'here', command: 'pnpm test', cwd: '/example' },
  })
  await Promise.resolve()
  expect(onPermission).toHaveBeenCalledOnce()
  expect(sent.at(-1)).toMatchObject({ id: 42, result: { decision: 'decline' } })
})

test('Codex 已在别处处理的申请立即撤下，另一会话的通知和旧点击不能影响当前请求',async()=>{
  const accept: ((value:boolean)=>void)[]=[]
  const signals: (AbortSignal | undefined)[]=[]
  const {sent,receive}=open(codex,{onPermission:(_,signal)=>new Promise(done=>{
    accept.push(done)
    signals.push(signal)
  })})
  receive({id:3,result:thread})
  receive({id:4,result:{turn:{id:'now'}}})
  const params={threadId:'session',turnId:'now',command:'npm test'}
  for(const id of [91,'later']) receive({id,method:'item/commandExecution/requestApproval',params})
  const resolved=(threadId:string)=>receive({method:'serverRequest/resolved',params:{threadId,requestId:91}})
  resolved('elsewhere')
  expect(signals[0]?.aborted).toBe(false)
  resolved('session')
  expect(signals.map(s=>s?.aborted)).toEqual([true,false])
  for(const answer of accept)answer(true)
  await Promise.resolve()
  expect(sent.some(f=>f.id===91)).toBe(false)
  expect(sent.at(-1)).toMatchObject({id:'later',result:{decision:'accept'}})
})

test('ACP 工具已结束时撤下未作答的申请，迟到的同意不会送回程序',async()=>{
  const onPermission=vi.fn(async (_:string,_signal?:AbortSignal)=>true)
  const {sent,receive}=open(acp,{onPermission})
  receive({id:2,result:{sessionId:'s'}})
  receive({id:91,method:'session/request_permission',params:{
    sessionId:'s',toolCall:{title:'执行测试',toolCallId:'test'},
    options:[{kind:'allow_once',optionId:'yes'},{kind:'reject_once',optionId:'no'}],
  }})
  receive({method:'session/update',params:{sessionId:'s',update:{
    sessionUpdate:'tool_call_update',toolCallId:'test',status:'failed',
  }}})
  expect(onPermission.mock.calls[0]?.[1]?.aborted).toBe(true)
  await Promise.resolve()
  expect(sent.filter(f=>f.id===91)).toHaveLength(1)
  expect(sent.at(-1)?.result.outcome).toEqual({outcome:'cancelled'})
})

test('ACP 仅转达当前会话由工具提出的一次性授权，不代替用户选择长期授权', async () => {
  const onPermission = vi.fn(async () => true)
  const { sent, receive } = open(acp, { onPermission })
  receive({ id: 2, result: { sessionId: 'session' } })
  receive({
    id: 9,
    method: 'session/request_permission',
    params: {
      sessionId: 'session',
      toolCall: { title: '修改 index.ts' },
      options: [
        { kind: 'allow_always', optionId: 'all' },
        { kind: 'allow_once', optionId: 'once' },
      ],
    },
  })
  await Promise.resolve()
  expect(onPermission).toHaveBeenCalledWith('修改 index.ts',expect.any(AbortSignal))
  expect(sent.at(-1)?.result.outcome).toEqual({ outcome: 'selected', optionId: 'once' })
})

test('ACP 显式选择模型后须取得生效确认。空确认、拒绝换模和切到别的模型时都不发送正文',()=>{
  for (const current of [undefined,'other','requested']) {
    const onModel=vi.fn()
    const {receive,sent,fail}=open(acp,{onModel},'requested')
    receive({id:2,result:{sessionId:'session',configOptions:[option('model','old',['old','requested'])]}})
    expect(onModel).not.toHaveBeenCalled()
    expect(sent.at(-1)?.method).toBe('session/set_config_option')
    receive({id:3,result:current?{configOptions:[option('model',current,[current])]}:{}})
    if(current==='requested'){
      expect(onModel).toHaveBeenCalledWith('requested')
      expect(sent.at(-1)?.method).toBe('session/prompt')
    } else {
      expect(fail).toHaveBeenCalled()
      expect(sent.some(e=>e.method==='session/prompt')).toBe(false)
    }
  }
  const missing=open(acp,{},'requested')
  missing.receive({id:2,result:{sessionId:'s',configOptions:[]}})
  expect(missing.fail).toHaveBeenCalled()
  expect(missing.sent).toHaveLength(2)
})

test('ACP 会话显示实际返回的模型名和工具类型，界面不接收原始命令或路径', () => {
  const onModel = vi.fn(),
    onActivity = vi.fn()
  const { receive } = open(acp, { onModel, onActivity })
  receive({
    id: 2,
    result: {
      sessionId: 'current',
      models: {
        currentModelId: 'gemini-4-neon-high',
        availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' }],
      },
    },
  })
  expect(onModel).toHaveBeenCalledWith('Gemini Neon (High)')
  const update = (change: Frame) =>
    receive({
      method: 'session/update',
      params: {
        sessionId: 'current',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'one',
          title: 'read /private/path',
          ...change,
        },
      },
    })
  update({ kind: 'read', status: 'in_progress' })
  expect(onActivity).toHaveBeenLastCalledWith('正在读取文件')
  update({ kind: 'execute', status: 'in_progress' })
  expect(onActivity).toHaveBeenLastCalledWith('正在运行命令')
})

test('真实工具请求附带协作工具名称时能辨认出委托，不代用户授权', async () => {
  const onPermission = vi.fn(async () => false)
  const { receive, sent } = open(acp, { onPermission })
  receive({ id: 2, result: { sessionId: 'current' } })
  receive({
    id: 10,
    method: 'session/request_permission',
    params: {
      sessionId: 'current',
      toolCall: { title: 'MCP Tool send_message' },
      options: [{ kind: 'allow_once', optionId: 'once' }],
    },
  })
  await Promise.resolve()
  expect(onPermission).toHaveBeenCalledWith(expect.stringContaining('发送消息'),expect.any(AbortSignal))
  expect(sent.at(-1)?.result.outcome.outcome).toBe('cancelled')
})

test('Codex 把本轮命令、文件和工具转换为步骤，不记录推理内容或原始输出', () => {
  const onStep = vi.fn()
  const { receive } = open(codex, { onStep, cwd: '/project' })
  receive({ id: 3, result: thread })
  receive({ id: 4, result: { turn: { id: 't' } } })
  const item = (method: string, item: Frame, turnId = 't') =>
    receive({ method, params: { threadId: 'session', turnId, item } })
  const command = { type: 'commandExecution', id: 'c1', command: 'node --test' }
  item('item/started', command, 'old')
  item('item/started', { type: 'reasoning', id: 'private', text: 'SECRET' })
  item('item/started', command)
  item('item/completed', {
    ...command,
    exitCode: 1,
    status: 'failed',
    durationMs: 432,
    aggregatedOutput: 'SECRET\n# pass 6\n# fail 1',
  })
  item('item/completed', {
    type: 'fileChange',
    id: 'f',
    status: 'completed',
    changes: [{ path: '/project/a.ts', kind: { type: 'update' }, diff: 'SECRET' }],
  })
  item('item/started', { type: 'mcpToolCall', id: 'm', tool: 'send_message', arguments: 'SECRET' })
  expect(onStep).toHaveBeenCalledTimes(4)
  expect(onStep.mock.calls[0]![0]).toMatchObject({
    kind: 'command',
    state: 'running',
    detail: 'node --test',
  })
  expect(onStep.mock.calls[1]![0]).toMatchObject({
    state: 'failed',
    durationMs: 432,
    exitCode: 1,
    summary: '6 项通过，1 项失败',
  })
  expect(onStep.mock.calls[2]![0]).toMatchObject({ kind: 'edit', files: ['a.ts'], state: 'done' })
  expect(onStep.mock.calls[3]![0].kind).toBe('delegate')
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('SECRET')
})

test('Codex 只展示本轮公开的思考摘要，片段和定稿共用一项，不从原始推理补字', () => {
  const onStep = vi.fn()
  const { receive, onText } = open(codex, { onStep })
  receive({ id: 3, result: thread })
  receive({ id: 4, result: { turn: { id: 't' } } })
  const send = (method: string, fields: Frame) =>
    receive({ method, params: { threadId: 'session', turnId: 't', itemId: 'a', ...fields } })
  const summary = 'item/reasoning/summaryTextDelta'
  send(summary, { turnId: 'old', summaryIndex: 0, delta: 'SECRET' })
  send('item/reasoning/textDelta', { delta: 'SECRET' })
  send(summary, { summaryIndex: 0, delta: '核对已确认的约束。' })
  expect(onStep).toHaveBeenCalledWith(expect.objectContaining({
    state: 'running', kind: 'summary', detail: '核对已确认的约束。',
  }))
  send('item/completed', { item: {
    id: 'a', type: 'reasoning', text: 'SECRET', content: ['SECRET'],
    summary: ['核对已确认的约束。', '比较两种方案。'],
  } })
  send('item/completed', { item: { id: 'b', type: 'reasoning', content: ['SECRET'] } })
  expect(onStep).toHaveBeenCalledTimes(2)
  expect(onStep.mock.calls[1]![0]).toMatchObject({
    id: onStep.mock.calls[0]![0].id, kind: 'summary', state: 'done',
    detail: expect.stringMatching(/核对已确认的约束。\s*比较两种方案。/),
  })
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('SECRET')
  expect(onText).not.toHaveBeenCalled()
})

test('ACP 思考事件只更新状态，进度只采用本次公开计划的当前一项', () => {
  const onActivity = vi.fn(), onStep = vi.fn()
  const { receive, onText } = open(acp, { onStep, onActivity })
  receive({ id: 2, result: { sessionId: 's' } })
  const push = (update: Frame) => receive({ method: 'session/update', params: { sessionId: 's', update } })
  push({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'SECRET' } })
  expect(onActivity).toHaveBeenCalledWith('正在思考')
  const plan = { sessionUpdate: 'plan', entries: [
    { status: 'in_progress', content: '核对改动' }, { status: 'pending', content: '后续步骤' },
  ] }
  push(plan)
  push(plan)
  expect(onStep).toHaveBeenCalledTimes(1)
  expect(onStep.mock.calls[0]![0]).toMatchObject({ kind: 'update', detail: '核对改动' })
  expect(onText).not.toHaveBeenCalled()
  expect(JSON.stringify([onStep.mock.calls, onActivity.mock.calls])).not.toMatch(/SECRET|后续步骤/)
})

test('ACP 忽略续接回放和其他会话，合并工具增量，不采集 thought 或调用正文', () => {
  const onStep = vi.fn()
  const { receive } = open(acp, { onStep, cwd: '/repo' })
  const push = (change: Frame, sessionId = 's') =>
    receive({
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 't', ...change } },
    })
  push({ kind: 'read' })
  receive({ id: 2, result: { sessionId: 's' } })
  push({ kind: 'read' }, 'other')
  push({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'SECRET' } })
  push({
    kind: 'read',
    status: 'in_progress',
    locations: [{ path: '/repo/model.ts' }],
    title: 'read SECRET',
  })
  push({
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    content: [{ type: 'text', text: 'SECRET' }],
  })
  push({ toolCallId: 't2', kind: 'execute', rawInput: { CommandLine: 'node --test' } })
  expect(onStep).toHaveBeenCalledTimes(3)
  expect(onStep.mock.calls[0]![0]).toMatchObject({
    id: 't',
    kind: 'read',
    files: ['model.ts'],
    state: 'running',
  })
  expect(onStep.mock.calls[1]![0]).toMatchObject({ id: 't', state: 'done' })
  expect(onStep.mock.calls[2]![0]).toMatchObject({ kind: 'command', detail: 'node --test' })
  push({
    toolCallId: 't2',
    sessionUpdate: 'tool_call_update',
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'SECRET\nℹ pass 8\nℹ fail 0' } }],
  })
  expect(onStep.mock.calls.at(-1)![0].summary).toBe('8 项通过，0 项失败')
  expect(JSON.stringify(onStep.mock.calls)).not.toMatch(/SECRET|repo/)
})

test('Pi 工具开始和结束使用同一编号', () => {
  const onStep = vi.fn()
  const { receive } = open(pi, { onStep, cwd: '/repo' })
  receive({ type: 'response', id: 'state', success: true, data: {} })
  const call = { toolCallId: 'read', toolName: 'read', args: { path: 'src/ui.ts' } }
  receive({ type: 'tool_execution_start', ...call })
  receive({ type: 'tool_execution_end', ...call, isError: true, result: 'SECRET' })
  expect(onStep.mock.calls[0]![0]).toMatchObject({
    id: 'read',
    state: 'running',
    kind: 'read',
    files: ['src/ui.ts'],
  })
  expect(onStep.mock.calls[1]![0]).toMatchObject({ id: 'read', state: 'failed' })
  receive({
    type: 'tool_execution_start',
    toolCallId: 'test',
    toolName: 'bash',
    args: { command: 'node --test' },
  })
  receive({
    type: 'tool_execution_end',
    toolCallId: 'test',
    toolName: 'bash',
    isError: false,
    result: { content: [{ type: 'text', text: 'SECRET\n# pass 5\n# fail 0' }] },
  })
  expect(onStep.mock.calls.at(-1)![0].summary).toBe('5 项通过，0 项失败')
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('SECRET')
})

test('Antigravity 的 MCP 委托不应显示成执行本地命令，工具正文不进入明细', () => {
  const onStep = vi.fn()
  const { receive } = open(acp, { onStep })
  receive({ id: 2, result: { sessionId: 's' } })
  const call = (update: Frame) =>
    receive({
      method: 'session/update',
      params: {
        sessionId: 's',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'one',
          kind: 'execute',
          status: 'in_progress',
          ...update,
        },
      },
    })
  call({ title: 'MCP Tool send_message', rawInput: { text: 'SECRET' } })
  call({ name: 'send_message', rawInput: { text: 'SECRET' } })
  call({ toolCallId:'unrelated',title: 'MCP Tool send_message not the tool', rawInput: { text: 'SECRET' } })
  expect(onStep.mock.calls.map(([e]) => e.kind)).toEqual(['delegate', 'delegate', 'command'])
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('SECRET')
})

test('Codex 工具对外报告的进度和结果分开，忽略推理、非本回合及重复最终回复', () => {
  const onStep = vi.fn()
  const { receive } = open(codex, { onStep })
  receive({ id: 3, result: thread })
  receive({ id: 4, result: { turn: { id: 't' } } })
  const note = (type: string, phase: string, text: string, turnId = 't') =>
    receive({
      method: 'item/completed',
      params: { threadId: 'session', turnId, item: { type, id: phase, phase, text } },
    })
  note('reasoning', 'commentary', 'SECRET')
  note('agentMessage', 'commentary', 'old', 'old')
  note('agentMessage', 'commentary', '我先核对文件。')
  note('agentMessage', 'final_answer', '已完成')
  expect(onStep).toHaveBeenCalledTimes(1)
  expect(onStep).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'update', state: 'done', detail: '我先核对文件。' }),
  )
})

test('Codex 公共进度分片只进入执行详情，流式答复只保留最终消息', () => {
  const onStep = vi.fn()
  const { receive, onText } = open(codex, { onStep })
  receive({ id: 3, result: thread })
  receive({ id: 4, result: { turn: { id: 't' } } })
  const frame = (method: string, data: Frame) =>
    receive({ method, params: { threadId: 'session', turnId: 't', ...data } })
  for (const [phase, text] of [
    ['commentary', '先查看实现。'],
    ['final_answer', '通过。'],
  ]) {
    const item = { id: phase, type: 'agentMessage', phase }
    frame('item/started', { item })
    frame('item/agentMessage/delta', { itemId: phase, delta: text })
    frame('item/completed', { item: { ...item, text } })
  }
  expect(onText.mock.calls.map(([s]) => s).join('')).toBe('通过。')
  expect(onStep).toHaveBeenCalledTimes(1)
})

test('不认识的 ACP 工具类型按普通工具显示，执行失败时保留退出码', () => {
  const onStep = vi.fn(),
    onActivity = vi.fn()
  const { receive } = open(acp, { onStep, onActivity })
  receive({ id: 2, result: { sessionId: 's' } })
  for (const [kind, exitCode] of [
    ['constructor', undefined],
    ['execute', 1],
  ]) {
    receive({
      method: 'session/update',
      params: {
        sessionId: 's',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: kind,
          kind,
          status: exitCode ? 'completed' : 'in_progress',
          rawOutput: { exitCode },
        },
      },
    })
  }
  expect(onStep.mock.calls[0]![0].kind).toBe('tool')
  expect(typeof onActivity.mock.calls[0]![0]).toBe('string')
  expect(onStep.mock.calls[1]![0]).toMatchObject({ kind: 'command', exitCode: 1, state: 'failed' })
})

test('ACP 的跨角色工具在授权和执行步骤中正确标明动作，不显示原始参数', async () => {
  const onStep = vi.fn(),
    onPermission = vi.fn(async () => true)
  const { receive } = open(acp, { onStep, onPermission })
  receive({ id: 2, result: { sessionId: 'current' } })
  for (const [name, label] of Object.entries({
    ask_user:'向你提问',send_message:'发送消息',read_chat:'查阅聊天记录',update_note:'更新置顶笔记',
  })) {
    const title = 'MCP Tool ' + name
    receive({
      id: 92,
      method: 'session/request_permission',
      params: {
        sessionId: 'current',
        toolCall: { title },
        options: [{ kind: 'allow_once', optionId: 'once' }],
      },
    })
    await Promise.resolve()
    expect(onPermission).toHaveBeenLastCalledWith(expect.stringContaining(label),expect.any(AbortSignal))
    expect(onPermission).toHaveBeenLastCalledWith(expect.stringContaining(name),expect.any(AbortSignal))
    receive({
      method: 'session/update',
      params: {
        sessionId: 'current',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: name,
          kind: 'execute',
          status: 'completed',
          title,
          rawInput: { answer: '用户隐私' },
        },
      },
    })
    expect(onStep).toHaveBeenLastCalledWith({ id:name,kind:name==='send_message'?'delegate':'tool',detail:name,tool:name,restricted:true,state:'done' })
  }
})

test('拒绝单次 ACP 操作时优先回复 reject_once，让程序继续本轮；不能选择长期拒绝', async () => {
  const onPermission = vi.fn(async () => false)
  const { receive, sent } = open(acp, { onPermission })
  receive({ id: 2, result: { sessionId: 'request' } })
  receive({
    id: 11,
    method: 'session/request_permission',
    params: {
      sessionId: 'request',
      toolCall: { title: '查看目录' },
      options: [
        { kind: 'reject_always', optionId: 'block-all' },
        { kind: 'reject_once', optionId: 'block-once' },
        { kind: 'allow_once', optionId: 'allow' },
      ],
    },
  })
  await Promise.resolve()
  expect(sent.at(-1)?.result.outcome).toEqual({ outcome: 'selected', optionId: 'block-once' })
})

test.each(['completed', 'failed'])('ACP 仅本轮未结束的调用可以补全确认去向 %s', status => {
  const onPermission = vi.fn(async () => true)
  const title = 'MCP Tool send_message'
  const fallback = '发送消息（send_message）'
  const destination = fallback + '→ 项目 · 负责人'
  const rawInput = { projectId: crypto.randomUUID() }
  const tools = {
    definitions,call:vi.fn(),
    describeCall: (name: string, input: unknown) =>
      name === 'send_message' && input === rawInput ? destination : undefined,
  }
  const { receive,sent } = open(acp, { onPermission, tools })
  const sessionId = 'current', toolCallId = 'one'
  let requestId=80
  receive({ id: 2, result: { sessionId } })
  const request = (input?: unknown) => receive({
    id: requestId++, method: 'session/request_permission',
    params: { sessionId, toolCall: { title, toolCallId, rawInput: input }, options: [{ kind: 'allow_once', optionId: 'yes' }] },
  })
  request()
  request(rawInput)
  receive({ method: 'session/update', params: { sessionId, update: {
    sessionUpdate: 'tool_call', toolCallId, title, rawInput, status: 'in_progress',
  } } })
  request()
  request({ projectId: '/private/invalid' })
  receive({ method: 'session/update', params: { sessionId, update: {
    sessionUpdate: 'tool_call_update', toolCallId, status,
  } } })
  request()
  expect(onPermission.mock.calls.map(call=>call.at(0))).toEqual([fallback,destination,destination,fallback])
  expect(sent.at(-1)).toMatchObject({id:84,result:{outcome:{outcome:'cancelled'}}})
})

test('Codex 实时命令分片与工具进度、失败说明只传公开文本', () => {
  const onStep = vi.fn()
  const { receive } = open(codex, { onStep })
  receive({id:3,result:thread})
  receive({id:4,result:{turn:{id:'t'}}})
  const emit = (method:string, data:Frame) =>
    receive({method,params:{threadId:'session',turnId:'t',...data}})
  const command = {
    id: 'c', type: 'commandExecution', command: 'rg -n merge src/ui',
    commandActions: [{ type: 'search', path: 'src/ui' }],
  }
  emit('item/started',{item:command})
  emit('item/commandExecution/outputDelta',{itemId:'c',delta:'\x1b[32mline\x1b[0m\n'})
  emit('item/completed',{item:{...command,aggregatedOutput:'line\nend'}})
  const tool = {id:'m',type:'mcpToolCall',tool:'remote'}
  emit('item/started',{item:tool})
  emit('item/mcpToolCall/progress',{itemId:'m',message:'loading /home/HIDDEN'})
  emit('item/completed',{item:{...tool,error:{message:'failed token=HIDDEN'}}})
  const rows = onStep.mock.calls.map(([s])=>s)
  expect(rows[0].command).toBe(command.command)
  expect(rows[1].outputDelta).toBe('line\n')
  expect(rows[2].output).toBe('line\nend')
  expect(rows[4].detail).toContain('loading')
  expect(rows[5].output).toContain('failed')
  expect(JSON.stringify(rows)).not.toContain('HIDDEN')
})

test('Codex 把实际命令归为读取时，仍可展开命令，文件本身不会跟着收录',()=>{
  const onStep=vi.fn()
  const {receive}=open(codex,{onStep})
  receive({id:3,result:thread})
  receive({id:4,result:{turn:{id:'t'}}})
  const item={type:'commandExecution',id:'show',command:'cat roles.ts',
    commandActions:[{type:'read',path:'roles.ts'}]}
  for(const method of ['item/started','item/completed'])
    receive({method,params:{threadId:'session',turnId:'t',item:{...item,aggregatedOutput:'HIDDEN'}}})
  expect(onStep.mock.calls[0]![0]).toMatchObject({kind:'read',command:'cat roles.ts'})
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('HIDDEN')
})

test('Antigravity 原生终端回包提取退出码和正文，不重复 Cmd 输出框提示',()=>{
  const onStep=vi.fn()
  const {receive}=open(acp,{onStep})
  receive({id:2,result:{sessionId:'s'}})
  const emit=(rawOutput:string)=>receive({method:'session/update',params:{sessionId:'s',update:{
    sessionUpdate:'tool_call_update',status:'completed',toolCallId:rawOutput,kind:'execute',
    rawInput:{CommandLine:'printf wim'},rawOutput,
  }}})
  emit('Command exited with code 0.\n\nCommand output:\nwim\n')
  emit('Command exited with code 2.\n\nCommand output:\nerror')
  expect(onStep.mock.calls[0]![0]).toMatchObject({exitCode:0,output:'wim\n',state:'done'})
  expect(onStep.mock.calls[1]![0]).toMatchObject({exitCode:2,output:'error',state:'failed'})
})

test('Antigravity 的结束快照可能省略类型并把命令结果放到公开文本列表',()=>{
  const onStep=vi.fn()
  const {receive}=open(acp,{onStep})
  receive({id:2,result:{sessionId:'s'}})
  const push=(update:Frame)=>receive({method:'session/update',params:{sessionId:'s',
    update:{toolCallId:'one', ...update}}})
  push({sessionUpdate:'tool_call',kind:'execute',status:'in_progress',rawInput:{CommandLine:'printf ok'}})
  push({sessionUpdate:'tool_call_update',status:'completed',content:[
    {type:'content',content:{type:'text',text:'Command exited with code 7.\r\n\r\nCommand output:\r\nERROR'}},
    {type:'content',content:{type:'thinking',text:'HIDDEN'}},
  ]})
  expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({kind:'command',exitCode:7,state:'failed',output:'ERROR'})
})

test('Antigravity 在退出码和命令输出间插入运行环境提示时，保留提示并按真实退出码判断失败',()=>{
  const onStep=vi.fn()
  const {receive}=open(acp,{onStep})
  receive({id:2,result:{sessionId:'s'}})
  const send=(rawOutput:unknown)=>receive({method:'session/update',params:{sessionId:'s',
    update:{sessionUpdate:'tool_call_update',status:'completed',toolCallId:String(onStep.mock.calls.length),kind:'execute',
      rawInput:{CommandLine:'npm test'},rawOutput}}})
  const details='There were sandbox errors.\n\nCommand output:\nAccess denied.'
  send('Command exited with code 1.\n\n'+details)
  expect(onStep.mock.calls[0]![0]).toMatchObject({exitCode:1,output:details,state:'failed'})
  send('Command exited with code 127.')
  expect(onStep.mock.calls[1]![0]).toMatchObject({exitCode:127,state:'failed'})
  const stdout='Command exited with code 1.\n\nCommand output:\nexample'
  send({exitCode:0,stdout})
  expect(onStep.mock.calls[2]![0]).toMatchObject({exitCode:0,output:stdout,state:'done'})
})

test('ACP 补发参数和命令快照时沿用开始类型，不展示读取标题及正文', () => {
  const onStep = vi.fn()
  const { receive } = open(acp, { onStep })
  receive({id:2,result:{sessionId:'s'}})
  const push = (update:Frame) => receive({method:'session/update',params:{sessionId:'s',
    update:{sessionUpdate:'tool_call_update',toolCallId:'c',status:'in_progress',...update}}})
  push({sessionUpdate:'tool_call',kind:'execute'})
  push({rawInput:{CommandLine:'node --test'},rawOutput:{stdout:'early'}})
  push({status:'completed',content:[{type:'content',content:{type:'text',text:'# pass 3\n# fail 0'}}]})
  push({sessionUpdate:'tool_call',kind:'read',title:'HIDDEN',toolCallId:'r'})
  push({toolCallId:'r',rawOutput:'HIDDEN',status:'failed'})
  expect(onStep.mock.calls[1]![0]).toMatchObject({kind:'command',command:'node --test',output:'early'})
  expect(onStep.mock.calls[2]![0]).toMatchObject({summary:'3 项通过，0 项失败',output:'# pass 3\n# fail 0'})
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('HIDDEN')
})

test('Pi 只采集命令的公开文本快照', () => {
  const onStep = vi.fn()
  const { receive } = open(pi, { onStep })
  receive({type:'response',id:'state',success:true,data:{}})
  const call = {toolCallId:'c'}
  receive({...call,type:'tool_execution_start',toolName:'bash',args:{command:'pwd'}})
  receive({...call,type:'tool_execution_update',partialResult:{content:[
    {type:'thinking',text:'HIDDEN'},{type:'text',text:'early /private/HIDDEN'}]}})
  receive({...call,type:'tool_execution_end',result:{content:[{type:'text',text:'final'}]}})
  expect(onStep.mock.calls[1]![0]).toMatchObject({state:'running',output:'early [本机路径]'})
  expect(onStep.mock.calls[2]![0].output).toBe('final')
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('HIDDEN')
})

test('ACP 思考类调用即使以失败结束也不采集内容', () => {
  const onStep = vi.fn()
  const { receive } = open(acp,{onStep})
  receive({id:2,result:{sessionId:'s'}})
  for (const update of [
    {sessionUpdate:'tool_call',kind:'think',status:'in_progress'},
    {sessionUpdate:'tool_call_update',status:'failed',rawOutput:'HIDDEN'},
  ]) receive({method:'session/update',params:{sessionId:'s',update:{...update,toolCallId:'private'}}})
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('HIDDEN')
})

test.each([undefined, 'session'])('Codex 新建和续接只发送指定的原生权限预设 %s', sessionId => {
  for (const approval of [undefined, 'user', 'auto_review', 'full_access']) {
    const { sent, receive, fail } = open(codex, { approval, sessionId })
    const full=approval==='full_access'
    const policy = !approval ? {} : full ? { approvalPolicy: 'never' }
      : { approvalPolicy: 'on-request', approvalsReviewer: approval }
    const start = sent.at(-1)!
    expect(start.method).toBe(sessionId ? 'thread/resume' : 'thread/start')
    if (approval) expect(start.params.sandbox).toBe(full?'danger-full-access':'workspace-write')
    else expect(start.params).not.toHaveProperty('sandbox')
    receive({ id: 3, result: { ...thread, approvalsReviewer:'user', ...policy,
      sandbox:{type:!approval?'readOnly':full?'dangerFullAccess':'workspaceWrite'} } })
    expect(fail).not.toHaveBeenCalled()
    expect(sent.at(-1)?.method).toBe('turn/start')
    for (const { params } of [start, sent.at(-1)!]) {
      expect(params).toMatchObject(policy)
      if (!approval) expect(params).not.toHaveProperty('approvalPolicy')
      if (!approval || full) expect(params).not.toHaveProperty('approvalsReviewer')
      expect(params).not.toHaveProperty('sandboxPolicy')
    }
    expect(sent.at(-1)?.params).not.toHaveProperty('sandbox')
  }
  for(const approval of ['never','bypassPermissions','turbo']) {
    const invalid = open(codex, { approval, sessionId })
    expect(invalid.fail).toHaveBeenCalled()
    expect(invalid.sent.some(f => f.method.startsWith('thread/'))).toBe(false)
  }
})
test('Codex 未确认、放宽或收紧所选权限均中止，单独 never 不是完全访问',()=>{
  for(const approval of ['auto_review','user','full_access']) {
    const full=approval==='full_access'
    const expected={approvalPolicy:full?'never':'on-request',approvalsReviewer:full?'user':approval,
      sandbox:{type:full?'dangerFullAccess':'workspaceWrite'}}
    for(const conflict of [
      {approvalPolicy:full?'on-request':'never'}, {sandbox:undefined},
      {sandbox:{type:full?'workspaceWrite':'dangerFullAccess'}},
      ...(!full ? [{approvalsReviewer:approval==='user'?'auto_review':'user'}] : [])
    ]) {
      const unconfirmed=open(codex,{approval})
      unconfirmed.receive({id:3,result:{...thread,...expected,...conflict}})
      expect(unconfirmed.fail).toHaveBeenCalledWith(expect.stringMatching(/审批|权限/))
      expect(unconfirmed.sent.some(x=>x.method==='turn/start')).toBe(false)
    }
  }
})

const mode = { ...option('mode', 'default', ['default', 'auto']), id: 'permissions' }

test('Grok Build 新建和续接都按原生启动参数选择实际审批档位，普通 ACP 不能借用',()=>{
  const args=['--no-auto-update','agent','stdio']
  const grok={id:'g',name:'产品',driver:'acp' as const,canWrite:true,description:'',executable:'/usr/local/bin/grok',args}
  expect(approvalProvider(grok)).toBe('grok')
  const namedGrok={...grok,executable:'/other/agent',name:'Grok Build'}
  expect(approvalProvider(namedGrok)).toBe('acp')
  expect(approvalProvider({...grok,args:['acp']})).toBe('acp')
  expect(roleApproval(grok)).toBe('default')
  expect(staticApprovals(approvalProvider(grok))).toEqual([
    {id:'default',label:'Ask'}, {id:'auto',label:'Auto'}, {id:'bypassPermissions',label:'Always-approve'}
  ])
  expect(acpArgs(grok)).toEqual(args)
  expect(()=>acpArgs(grok,'turbo')).toThrow(/审批/)
  for (const approval of ['default','auto','bypassPermissions']){
    expect(acpArgs(grok,approval)).toEqual(['--permission-mode',approval,...args])
    for(const sessionId of [undefined,'s']){
      const sent:Frame[]=[]
      const fail=vi.fn()
      const peer=acp({cwd:tmpdir(),send:m=>sent.push(m),ready(){},finish(){},fail},
        grok,{id:'p',memberId:'g',roomId:'r',text:'go',approval,sessionId})
      peer.receive({id:1,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}})
      expect(sent[1]!.params).not.toHaveProperty('_meta')
      peer.receive({id:2,result:{sessionId:'s',configOptions:[]}})
      expect(fail).not.toHaveBeenCalled()
      expect(sent.slice(2).map(m=>m.method)).toEqual(['session/prompt'])
    }
  }
})

test('Antigravity 独立进程传递沙箱和 Turbo，不能把 Turbo 当作一个 ACP 模式，不改原始参数',()=>{
  const agy={id:'test',name:'设计',description:'Antigravity',driver:'acp' as const,canWrite:true,
    executable:'/local/agy',args:['acp','--process-per-session','--disable-telemetry']}
  const flags=['acp','--process-per-session','--disable-telemetry']
  expect(roleApproval(agy)).toBe('auto')
  expect(roleApproval({...agy,persona:{originalName:'设计',version:1,instructions:'',approval:'default'}})).toBe('default')
  expect(acpArgs(agy)).toEqual(flags)
  for(const approval of ['default','auto']) expect(acpArgs(agy,approval)).toEqual([...flags,'--sandbox'])
  expect(acpArgs(agy,'turbo')).toEqual([...flags,'--dangerously-skip-permissions'])
  expect(agy.args).toEqual(flags)
  expect(acpArgs({...agy,args:[...flags,'--dangerously-skip-permissions']},'default')).toEqual([...flags,'--sandbox'])
  expect(acpArgs({...agy,args:[...flags,'--sandbox']},'turbo')).toEqual([...flags,'--dangerously-skip-permissions'])
  expect(()=>acpArgs(agy,'accept-edits')).toThrow(/审批/)
  const other={...agy,executable:'/local/another'}
  expect(acpArgs(other,'turbo')).toEqual(flags)
  for(const sessionId of [undefined,'saved']){
    const sent:Frame[]=[]
    const fail=vi.fn()
    const peer=acp({cwd:tmpdir(),send:m=>sent.push(m),ready(){},finish(){},fail},
      agy,{id:'p',memberId:'test',roomId:'r',text:'go',approval:'turbo',sessionId})
    peer.receive({id:1,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}})
    peer.receive({id:2,result:{sessionId:sessionId ?? 's',configOptions:[mode]}})
    expect(fail).not.toHaveBeenCalled()
    expect(sent.slice(2).map(m=>m.method)).toEqual(['session/prompt'])
  }
})

test.runIf(process.platform === 'darwin')('macOS 只读 AGY 引导使用内置文件工具，避免重复启动沙箱', () => {
  const agy = { id: 'design', name: '设计', description: '', driver: 'acp' as const,
    canWrite: true, executable: '/local/agy', args: ['acp'] }
  for (const [readOnly, publicActivity] of [[true, true], [false, true], [true, false]] as const) {
    const sent: Frame[] = []
    acp({
      cwd: tmpdir(), send: m => sent.push(m), ready() {}, finish() {}, fail: message => { throw Error(message) },
      attached: { sessionId: 's' },
    }, agy, { id: 'p', memberId: 'design', roomId: 'r', text: '继续', approval: 'auto', sessionId: 's', readOnly, publicActivity })
    const prompt = sent.at(-1)?.params.prompt[0].text
    if (readOnly && publicActivity) expect(prompt).toMatch(/read_file.*run_command[\s\S]*\n+继续$/)
    else expect(prompt).not.toContain('run_command')
    if (!publicActivity) expect(prompt).toBe('继续')
  }
})

test('Antigravity 的 Auto 已生效时直接发送，活跃会话无需读取或重设模式', () => {
  const agy = { id: 'design', name: '设计', description: '', driver: 'acp' as const,
    canWrite: true, executable: '/local/agy', args: ['acp'] }
  for (const existing of ['new', 'restored', 'live']) {
    const sent: Frame[] = []
    const sessionId = existing === 'new' ? undefined : 's'
    const peer = acp({
      cwd: tmpdir(), send: m => sent.push(m), ready() {}, finish() {}, fail: message => { throw Error(message) },
      attached: existing === 'live' ? { sessionId: 's' } : undefined,
    }, agy, { id: 'p', memberId: 'design', roomId: 'r', text: '继续', approval: roleApproval(agy), sessionId })
    if (existing !== 'live') {
      peer.receive({ id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
      peer.receive({ id: 2, result: { sessionId: 's', configOptions: [option('mode', 'auto', ['default','auto'])] } })
    }
    expect(sent.map(m => m.method)).toEqual(existing === 'live'
      ? ['session/prompt']
      : ['initialize', sessionId ? 'session/load' : 'session/new', 'session/prompt'])
  }
})

test('ACP 模式确认不能覆盖已选择的模型或强度，冲突时不重复配置', () => {
  const model = option('model', 'new', ['new', 'old'])
  const effort = option('thought_level', 'high', ['high', 'low'])
  const confirmed = { ...mode, currentValue: 'auto' }
  for (const result of [
    { configOptions: [confirmed, { ...model, currentValue: 'old' }] },
    { configOptions: [confirmed, { ...effort, currentValue: 'low' }] },
  ]) {
    const { sent, receive, fail } = open(acp, { approval: 'auto', effort: 'high' }, 'new')
    receive({ id: 2, result: { sessionId: 's', configOptions: [mode, model, effort] } })
    receive({ id: sent.at(-1)?.id, result })
    expect(fail).toHaveBeenCalled()
    expect(sent.slice(2).map(f => f.method)).toEqual(['session/set_config_option'])
  }
})

test('ACP 合法审批值仍需当前会话明确列出', () => {
  const { sent, receive, fail } = open(acp, { approval: 'auto', sessionId: 'saved' })
  receive({ id: 2, result: {} })
  expect(fail).toHaveBeenCalled()
  expect(sent).toHaveLength(2)
})

test('设置审批时不能切换成同名工作模式，确认必须来自原权限字段', () => {
  const work=option('mode','build',['build','plan'])
  const wrong=open(acp,{approval:'plan'})
  wrong.receive({id:2,result:{sessionId:'s',configOptions:[work]}})
  expect(wrong.fail).toHaveBeenCalled()
  expect(wrong.sent).toHaveLength(2)
  const access=option('permission_mode','manual',['manual','auto'])
  const client=open(acp,{approval:'auto'})
  client.receive({id:2,result:{sessionId:'s',configOptions:[work,access]}})
  expect(client.sent.at(-1)).toMatchObject({method:'session/set_config_option',params:{configId:'permission_mode',value:'auto'}})
  client.receive({id:9,result:{configOptions:[{...access,id:'permissions',currentValue:'auto'}]}})
  expect(client.fail).toHaveBeenCalled()
  expect(client.sent.some(m=>m.method==='session/prompt')).toBe(false)
})

test.each([undefined, 'saved'])('ACP 新建和恢复按模型、强度、审批顺序确认，仅发送一次 %s', sessionId => {
  const { sent, receive, fail } = open(acp, { sessionId, approval: 'auto', effort: 'high' }, 'new')
  expect(sent.at(-1)?.method).toBe(sessionId ? 'session/load' : 'session/new')
  const model = option('model', 'old', ['old', 'new'])
  const effort = option('thought_level', 'low', ['low', 'high'])
  receive({ id: 2, result: { sessionId: sessionId ?? 'fresh', configOptions: [model, effort, mode] } })
  for (const [field, value] of [[model, 'new'], [effort, 'high'], [mode, 'auto']] as const) {
    const last = sent.at(-1)!
    expect(last).toMatchObject({ method: 'session/set_config_option',
      params: { sessionId: sessionId || 'fresh', configId: field.id, value } })
    receive({ id: last.id, result: { configOptions: [{ ...field, currentValue: value }] } })
  }
  expect(fail).not.toHaveBeenCalled()
  expect(sent.filter(f => f.method === 'session/prompt')).toHaveLength(1)
})

test('ACP 未选择或已生效不改模式，不支持或未明确确认时停止投递', () => {
  for (const approval of [undefined, 'default']) {
    const { sent, receive } = open(acp, { approval })
    receive({ id: 2, result: { sessionId: 's', configOptions: [mode] } })
    expect(sent.slice(2).map(f => f.method)).toEqual(['session/prompt'])
  }
  const result = { configOptions: [mode] }
  for(const approval of ['plan','bypassPermissions']){
    const unsupported=open(acp,{approval})
    unsupported.receive({id:2,result:{sessionId:'s',...result}})
    expect(unsupported.fail).toHaveBeenCalled()
    expect(unsupported.sent).toHaveLength(2)
  }
  for (const reply of [{error:{code:-1}}, {result:{}}, {result}]) {
    const {sent,receive,fail}=open(acp,{approval:'auto'})
    receive({id:2,result:{sessionId:'s',...result}})
    receive({id:sent.at(-1)?.id,...reply})
    expect(fail).toHaveBeenCalled()
    expect(sent.some(f=>f.method==='session/prompt')).toBe(false)
    expect(sent).toHaveLength(3)
  }
})

test('群里的 Codex 实时更新摘要、进度与工具详情，结果只取公开文本和结构化数据', () => {
  const onStep = vi.fn()
  const { receive, sent, onText } = open(codex, { onStep, cwd: '/project', publicActivity: true })
  receive({ id: 3, result: thread })
  expect(sent.at(-1)?.params.summary).toBe('detailed')
  receive({ id: 4, result: { turn: { id: 't' } } })
  const emit = (method: string, fields: Frame) =>
    receive({ method, params: { threadId: 'session', turnId: 't', ...fields } })
  const note = { type: 'agentMessage', id: 'n', phase: 'commentary' }
  emit('item/started', { item: note })
  emit('item/agentMessage/delta', { itemId: 'n', delta: '先查清单' })
  expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({ state: 'running', detail: '先查清单' })
  emit('item/completed', { item: { ...note, text: '先查清单。' } })
  emit('item/reasoning/summaryTextDelta', { itemId: 's', summaryIndex: 0, delta: '逐项检查' })
  expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'summary', state: 'running', detail: '逐项检查' })
  emit('item/reasoning/textDelta', { itemId: 's', delta: 'PRIVATE' })
  emit('item/completed', { item: { type: 'reasoning', id: 's', summary: ['完成检查'], content: ['PRIVATE'] } })
  const tool = { type: 'mcpToolCall', id: 'm', tool: 'lookup', server: 'docs',
    arguments: { query: 'merge', page: 2, auth: { password: 'PRIVATE' }, filters: ['ts'] } }
  emit('item/started', { item: tool })
  const first = onStep.mock.calls.at(-1)?.[0]
  expect(first.tool).toBe('docs.lookup')
  expect(JSON.parse(first.parameters)).toMatchObject({ query: 'merge', page: 2, filters: ['ts'] })
  emit('item/mcpToolCall/progress', { itemId: 'm', message: '已找到 3 条' })
  expect(onStep.mock.calls.at(-1)?.[0].progress).toBe('已找到 3 条')
  emit('item/completed', { item: { ...tool, result: { _meta: { debug: 'PRIVATE' },
    content: [{ type: 'text', text: '文件列表' }, { type: 'image', data: 'PRIVATE' }],
    structuredContent: { files: ['script.ts'], apiKey: 'PRIVATE' } } } })
  expect(onStep.mock.calls.at(-1)?.[0].output).toMatch(/文件列表[\s\S]*script\.ts/)
  emit('item/completed', { item: { type: 'dynamicToolCall', id: 'd', tool: 'count',
    arguments: { value: 6 }, contentItems: [{ type: 'inputText', text: '一共 6 条' }] } })
  expect(onStep.mock.calls.at(-1)?.[0].output).toContain('一共 6 条')
  emit('item/completed', { item: { type: 'webSearch', id: 'q', query: 'what',
    results: [{ title: 'hit' }] } })
  expect(onStep.mock.calls.at(-1)?.[0].parameters).toContain('what')
  expect(onStep.mock.calls.at(-1)?.[0].output).toContain('hit')
  const patch = { type:'fileChange', id:'patch', status:'completed',
    changes:[{path:'/project/main.ts', kind:{type:'update'}, diff:'+export const x = 1'}] }
  emit('item/completed', { item: patch })
  expect(onStep.mock.calls.at(-1)?.[0].output).toMatch(/completed[\s\S]*main.ts/)

  expect(JSON.stringify(onStep.mock.calls)).not.toContain('PRIVATE')
  expect(onText).not.toHaveBeenCalled()
})

test('ACP 公开摘要按流合并，AGY 读取、执行和补发的结构化返回跟随各自调用', () => {
  const onStep = vi.fn()
  const { receive, onText } = open(acp, { onStep, cwd:'/repo', publicActivity: true })
  receive({ id: 2, result: { sessionId: 's' } })
  const push = (u: Frame) => receive({ method: 'session/update', params: { sessionId: 's', update: u } })
  const note = { sessionUpdate: 'agent_thought_chunk', messageId: 'one' }
  push({ ...note, content: { type: 'text', text: 'PRIVATE' } })
  push({ ...note, content: { type: 'text', text: '核对', annotations: { audience: ['user'] } } })
  expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({kind:'summary',state:'running',detail:'核对'})
  push({ ...note, content: { type:'text', text:'输入。', annotations: { audience:['user'] } } })
  push({ sessionUpdate:'tool_call', toolCallId:'r', kind:'read', name:'view_file',
    rawInput:{Path:'/repo/index.ts',StartLine:2} })
  expect(onStep.mock.calls.at(-2)?.[0]).toMatchObject({kind:'summary',state:'done',detail:'核对输入。'})
  expect(JSON.parse(onStep.mock.calls.at(-1)?.[0].parameters)).toMatchObject({Path:'index.ts',StartLine:2})
  push({sessionUpdate:'tool_call_update',toolCallId:'r',status:'completed',rawOutput:'const a = 42'})
  expect(onStep.mock.calls.at(-1)?.[0].output).toContain('const a = 42')
  push({sessionUpdate:'tool_call', toolCallId:'c',kind:'execute',rawInput:{CommandLine:'printf example',WaitMsBeforeAsync:100}})
  push({sessionUpdate:'tool_call_update',toolCallId:'c',status:'completed',rawOutput:{exit_code:1,output:'bad'}})
  expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({state:'failed',exitCode:1,output:'bad'})
  push({sessionUpdate:'tool_call',toolCallId:'l',kind:'other',name:'lookup',rawInput:{query:'find'}})
  push({sessionUpdate:'tool_call_update',toolCallId:'l',status:'completed',rawOutput:{hits:[3,4],token:'PRIVATE'}})
  expect(onStep.mock.calls.at(-1)?.[0].output).toContain('hits')
  expect(JSON.stringify(onStep.mock.calls)).not.toMatch(/PRIVATE|\/repo/)
  expect(onText).not.toHaveBeenCalled()
})


test('Pi 只显示明确的公开摘要，工具部分结果和最后一帧分开处理',()=>{
  const onStep=vi.fn()
  const {receive}=open(pi,{publicActivity:true,onStep})
  receive({type:'response',id:'state',success:true,data:{}})
  const delta=(event:Frame)=>receive({type:'message_update',assistantMessageEvent:event})
  delta({type:'thinking_delta',delta:'PRIVATE'})
  delta({type:'thinking_delta',summary:'查找'})
  delta({type:'thinking_end',summary:'查找相邻文件'})
  receive({type:'tool_execution_start',toolCallId:'s',toolName:'grep',args:{pattern:'hi'}})
  receive({type:'tool_execution_update',toolCallId:'s',partialResult:{content:[{type:'text',text:'first'}]}})
  receive({type:'tool_execution_end',toolCallId:'s',result:{content:[{type:'text',text:'last'}]}})
  const rows=onStep.mock.calls.map(([s])=>s)
  expect(rows[0]).toMatchObject({kind:'summary',state:'running',detail:'查找'})
  expect(rows[1]).toMatchObject({kind:'summary',state:'done',detail:'查找相邻文件'})
  expect(rows[2].parameters).toContain('hi')
  expect(rows[3].output).toBe('first')
  expect(rows[4].output).toBe('last')
  expect(JSON.stringify(rows)).not.toContain('PRIVATE')
})


test('没有摘要通道时，ACP 将成员主动写给用户的说明流式展示，排除未声明公开的思考片段',()=>{
  const onStep=vi.fn(), onText=vi.fn(), finish=vi.fn(), send=vi.fn()
  const {receive}=acp({cwd:'/repo',ready(){},finish,send,fail:vi.fn()},
    {id:'a',name:'AGY',driver:'acp',executable:'/bin/agy',args:['acp'],canWrite:false,description:''},
    {id:'test',memberId:'a',roomId:'r',text:'核对',cwd:'/repo',publicActivity:true,onStep,onText})
  receive({id:1,result:{protocolVersion:1,agentCapabilities:{}}})
  receive({id:2,result:{sessionId:'s',models:{currentModelId:'gemini-4'}}})
  const push=(text:string,sessionUpdate='agent_message_chunk')=>receive({method:'session/update',
    params:{sessionId:'s',update:{sessionUpdate,content:{type:'text',text}}}})
  push('PRIVATE','agent_thought_chunk')
  expect(onStep).not.toHaveBeenCalled()
  push('【工作')
  push('说明】检查')
  expect(onText).not.toHaveBeenCalled()
  expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({kind:'update',state:'running',detail:'检查'})
  push('数据。\n')
  push('已验证。')
  receive({id:4,result:{stopReason:'end_turn'}})
  expect(onStep.mock.calls.at(-1)?.[0]).toMatchObject({kind:'update',state:'done',detail:'检查数据。'})
  expect(onText.mock.calls.map(([t])=>t).join('')).toBe('已验证。')
  expect(finish.mock.calls.at(-1)?.[0]).toBe('已验证。')
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('PRIVATE')
})


test.each([false, true])('AGY 群聊工具分隔公开说明与正文，读取包装的收件人和回执，JSON 参数 %s', encoded => {
  const onStep = vi.fn()
  const { receive, onText } = open(acp, { onStep, publicActivity:true,tools:{definitions,call:vi.fn()} })
  receive({id:2, result:{sessionId:'s'}})
  const push = (update: Frame) => receive({ method:'session/update', params:{sessionId:'s', update} })
  const note = { sessionUpdate:'agent_thought_chunk', messageId:'whole', summary:'公开摘要' }
  push(note)
  const first = onStep.mock.calls.at(-1)?.[0].id
  const message = { sessionUpdate:'agent_message_chunk', content:{type:'text', text:'【工作说明】请开发补充'} }
  push(message)
  const args = { memberId:'dev' }
  const rawInput = { ServerName:'wim', ToolName:'send_message', Arguments:encoded ? JSON.stringify(args) : args }
  push({sessionUpdate:'tool_call', title:'MCP Tool send_message', toolCallId:'t', rawInput})
  expect.soft(onStep.mock.calls.at(-2)?.[0]).toMatchObject({state:'done',kind:'update',detail:'请开发补充'})
  expect.soft(onStep.mock.calls.at(-1)?.[0].parameters).toBeUndefined()
  push({sessionUpdate:'tool_call_update',toolCallId:'t',status:'completed',rawOutput:'已安排。请结束本轮，收到答复后再总结。'})
  expect.soft(onStep.mock.calls.at(-1)?.[0].output).toBeUndefined()
  push({...note,summary:'补充公开摘要'})
  expect.soft(onStep.mock.calls.at(-1)?.[0].id).not.toBe(first)
  push({...message, content:{type:'text',text:'已邀请。'}})
  expect(onText.mock.calls.map(([t]) => t).join('')).toBe('已邀请。')
})

function nativeThinking(executable = '/local/agy', publicActivity = true) {
  const onStep = vi.fn(), onText = vi.fn(), finish = vi.fn()
  const start = (attached?: import('../src/harnesses/native/stdio.ts').Wire['attached']) =>
    acp({ cwd: '/repo', attached, ready() {}, finish, send() {}, fail: vi.fn() },
      { id: 'a', name: '设计', driver: 'acp', executable, args: ['acp'], canWrite: false, description: '' },
      { id: 'test', memberId: 'a', roomId: 'r', text: '测试', cwd: '/repo', publicActivity, onStep, onText }).receive
  let receive = start()
  const send = (frame: Frame) => receive(frame)
  const push = (update: Frame) => send({ method: 'session/update', params: { sessionId: 's', update } })
  const thought = (text: string, content: Frame = {}, extra: Frame = {}) =>
    push({ sessionUpdate: 'agent_thought_chunk', messageId: 'one', content: { type: 'text', text, ...content }, ...extra })
  send({ id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true },
    agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' } } })
  thought('PRIVATE history')
  send({ id: 2, result: { sessionId: 's' } })
  return { onStep, onText, send, push, thought, next() { receive = start(finish.mock.calls.at(-1)?.[1]) } }
}

test('原生 agy 流式展示终端可展开的思考，独立于摘要、工具和正文，热连接下一轮继续展示', () => {
  const { onStep, onText, send, push, thought, next } = nativeThinking()
  thought('先检查')
  expect(onStep.mock.lastCall?.[0]).toMatchObject({ kind: 'thinking', state: 'running', detail: '先检查' })
  const first = onStep.mock.lastCall![0].id
  thought('两种顺序。')
  expect(onStep.mock.lastCall?.[0]).toMatchObject({ id: first, state: 'running', detail: '先检查两种顺序。' })
  thought('PRIVATE', {}, { summary: '处理乱序。' })
  expect(onStep.mock.calls.at(-2)?.[0]).toMatchObject({ id: first, state: 'done', detail: '先检查两种顺序。' })
  expect(onStep.mock.lastCall?.[0]).toMatchObject({ kind: 'summary', detail: '处理乱序。' })
  push({ sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'read', rawInput: { Path: '/repo/info' } })
  expect(onStep.mock.calls.at(-2)?.[0]).toMatchObject({ kind: 'summary', state: 'done' })
  push({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', rawOutput: 'ok' })
  thought('整理结果。')
  expect(onStep.mock.lastCall?.[0].id).not.toBe(first)
  push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '可以。' } })
  expect(onStep.mock.lastCall?.[0]).toMatchObject({ kind: 'thinking', state: 'done', detail: '整理结果。' })
  send({ id: 4, result: { stopReason: 'end_turn' } })
  next()
  thought('下一轮。')
  expect(onStep.mock.lastCall?.[0]).toMatchObject({ kind: 'thinking', state: 'running', detail: '下一轮。' })
  expect(onText.mock.calls).toEqual([['可以。']])
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('PRIVATE')
})

test('原生思考不从模型名、服务器名或非公开回合推断，排除私有和非文本事件', () => {
  for (const client of [nativeThinking('/bin/generic'), nativeThinking('/local/agy', false)]) {
    client.thought('PRIVATE')
    expect(client.onStep).not.toHaveBeenCalled()
  }
  const { thought, onStep } = nativeThinking()
  thought('PRIVATE', { annotations: { audience: ['assistant'] }, summary: 'PRIVATE' })
  thought('PRIVATE', { type: 'resource' })
  thought('PRIVATE', { annotations: { audience: [] } })
  thought('PRIVATE', { annotations: { audience: 'assistant' } })
  thought('PRIVATE', {}, { _meta: { private: true } })
  thought('PRIVATE', {}, { raw: true })
  expect(onStep).not.toHaveBeenCalled()
  thought('公开内容', { annotations: { audience: ['user'] } })
  expect(onStep.mock.lastCall?.[0]).toMatchObject({ kind: 'summary', detail: '公开内容' })
})

test('指定 Codex 模型时，缺少模型确认或复用连接模型不符均不发送正文', () => {
  const client = open(codex, {}, 'astra')
  client.receive({ id: 3, result: thread })
  expect(client.fail).toHaveBeenCalledWith(expect.stringContaining('模型'))
  expect(client.sent.some((frame) => frame.method === 'turn/start')).toBe(false)
  const send = vi.fn(),
    fail = vi.fn()
  codex(
    {
      cwd: tmpdir(),
      attached: { sessionId: 'session', model: 'other' },
      send,
      ready: vi.fn(),
      finish: vi.fn(),
      fail,
    },
    {
      id: 'peer',
      name: 'Codex',
      description: '',
      driver: 'codex',
      canWrite: false,
      model: 'astra',
    },
    { id: 'new', roomId: 'home', memberId: 'peer', text: '继续', sessionId: 'session' },
  )
  expect(fail).toHaveBeenCalledWith(expect.stringContaining('模型'))
  expect(send).not.toHaveBeenCalled()
})
