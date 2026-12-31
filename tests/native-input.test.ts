import { expect, test, vi } from 'vitest'
import type { Job } from '../src/app/ports.ts'
import type { UserInputReply } from '../src/app/public.ts'
import { codex } from '../src/harnesses/native/codex.ts'
import { acp } from '../src/harnesses/native/acp.ts'
import { pi } from '../src/harnesses/native/pi.ts'
import type { Frame, Protocol } from '../src/harnesses/native/stdio.ts'

function open(protocol: Protocol, onUserInput?: Job['onUserInput'], options: Partial<Job> = {}) {
  const sent: Frame[] = []
  const fail = vi.fn()
  const peer = protocol(
    { cwd: '/work', send: frame => sent.push(frame), ready() {}, finish() {}, fail },
    { id: 'm', name: 'm', driver: protocol === codex ? 'codex' : protocol === acp ? 'acp' : 'pi', description: '', canWrite: true },
    { id: 'e', memberId: 'm', roomId: 'r', cwd: '/work', text: 'go', onUserInput, ...options },
  )
  const { receive } = peer
  if (protocol === codex) {
    receive({ id: 1, result: {} })
    receive({ id: 2, result: { account: { type: 'chatgpt' } } })
    receive({ id: 3, result: { thread: { id: 'session' } } })
    receive({ id: 4, result: { turn: { id: 'turn' } } })
  } else if (protocol === acp) {
    receive({ id: 1, result: { protocolVersion: 1 } })
    receive({ id: 2, result: { sessionId: 'session' } })
  } else {
    receive({ type: 'response', id: 'state', success: true, data: { sessionId: 'session' } })
  }
  return { ...peer, sent, fail }
}

const selected = { kind: 'answers', answers: { plan: ['甲'] } } satisfies UserInputReply
const question = {
  id: 'plan', header: '方案', question: '选择哪个？', isSecret: false, isOther: true,
  options: [{ label: '甲', description: '先验收' }, { label: '乙', description: '先写报告' }],
}
const codexRequest = {
  id: 74,
  method: 'item/tool/requestUserInput',
  params: { threadId: 'session', turnId: 'turn', itemId: 'tool', questions: [question] },
}

test.each([undefined, 'session'])('Codex 新建或恢复会话 %s 均启用原生提问，按问题编号交还选项', async sessionId => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => selected)
  const mcp = { command: 'node', args: ['server.js'] }
  const { sent, receive } = open(codex, input, { sessionId, mcp })
  expect(sent.find(m => m.id === 3)?.params.config).toEqual({
    mcp_servers: { wim: mcp },
    'features.default_mode_request_user_input': true,
  })
  receive(codexRequest)
  await Promise.resolve()
  expect(input.mock.calls[0]?.[0]).toMatchObject({
    canSteer: true,
    questions: [{ id: 'plan', question: question.question, options: question.options, allowText: true }],
  })
  expect(sent.at(-1)).toEqual({ id: 74, result: { answers: { plan: { answers: ['甲'] } } } })
})

test('Codex 普通输入先追加到提问的回合，确认后才结束原生提问', async () => {
  const { sent, receive } = open(codex, async () => ({ kind: 'text', text: '先比较两个方案' }))
  receive(codexRequest)
  await Promise.resolve()
  const steer = sent.at(-1)!
  expect(steer).toMatchObject({
    method: 'turn/steer',
    params: { threadId: 'session', expectedTurnId: 'turn', input: [{ type: 'text', text: '先比较两个方案' }] },
  })
  expect(sent.some(m => m.id === 74)).toBe(false)
  receive({ id: steer.id, result: { turnId: 'turn' } })
  expect(sent.at(-1)).toEqual({ id: 74, result: { answers: {} } })
  expect(sent.filter(m => m.method === 'turn/start')).toHaveLength(1)
})

test('Codex 不接收外部会话、已过期回合、密文和无交互权限的提问', async () => {
  const input = vi.fn(async () => selected)
  const { sent, receive } = open(codex, input)
  for (const bad of [
    { threadId: 'other' }, { turnId: 'earlier' }, { questions: [{ ...question, isSecret: true }] },
    { questions: [question, question] }, { questions: [{ ...question, options: 'broken' }] },
  ]) {
    receive({ ...codexRequest, params: { ...codexRequest.params, ...bad } })
    expect(sent.at(-1)).toEqual({ id: 74, result: { answers: {} } })
  }
  expect(input).not.toHaveBeenCalled()
  const disabled = open(codex)
  disabled.receive(codexRequest)
  expect(disabled.sent.at(-1)).toEqual({ id: 74, result: { answers: {} } })
})

test.each(['resolved', 'completed', 'stop'])('Codex 提问撤回 %s 后忽略迟到答复', async reason => {
  let resolve!: (reply: UserInputReply) => void
  const pending = new Promise<UserInputReply>(done => { resolve = done })
  const input = vi.fn<NonNullable<Job['onUserInput']>>(() => pending)
  const { sent, receive, cancel } = open(codex, input)
  receive(codexRequest)
  receive(codexRequest)
  expect(input).toHaveBeenCalledOnce()
  if (reason === 'stop') cancel()
  else if (reason === 'resolved') receive({ method: 'serverRequest/resolved', params: { threadId: 'session', requestId: 74 } })
  else receive({ method: 'turn/completed', params: { threadId: 'session', turn: { id: 'turn', status: 'completed' } } })
  expect(input.mock.calls[0]![1]?.aborted).toBe(true)
  const size = sent.length
  resolve(selected)
  await Promise.resolve()
  expect(sent).toHaveLength(size)
})

const acpRequest = {
  id: 'form',
  method: 'elicitation/create',
  params: {
    sessionId: 'session', mode: 'form', message: '请选择实施方案', toolCallId: 'prepare',
    requestedSchema: {
      type: 'object',
      properties: {
        plan: { type: 'string', title: '方案', oneOf: [{ const: 'a', title: '甲' }, { const: 'b', title: '乙' }] },
        scope: { type: 'array', items: { type: 'string', enum: ['设计', '开发'] } },
        preview: { type: 'boolean', title: '需要预览吗？' },
        note: { type: 'string' },
      },
      required: ['plan', 'scope', 'preview'],
    },
  },
}

test('ACP 只声明表单，保留多选、可选文本，按原始类型返回结果', async () => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => ({
    kind: 'answers', answers: { plan: ['乙'], scope: ['设计', '开发'], preview: ['否'] },
  }))
  const { sent, receive } = open(acp, input)
  expect(sent[0]?.params.clientCapabilities).toEqual({ elicitation: { form: {} } })
  expect(open(acp).sent[0]?.params.clientCapabilities).toEqual({})
  receive(acpRequest)
  await Promise.resolve()
  expect(input.mock.calls[0]![0]).toMatchObject({
    message: '请选择实施方案',
    questions: [
      { id: 'plan', question: '方案', options: [{ label: '甲' }, { label: '乙' }] },
      { id: 'scope', multiple: true, options: [{ label: '设计' }, { label: '开发' }] },
      { id: 'preview', question: '需要预览吗？', options: [{ label: '是' }, { label: '否' }] },
      { id: 'note', allowText: true, required: false },
    ],
  })
  expect(sent.at(-1)).toEqual({
    id: 'form', jsonrpc: '2.0', result: { action: 'accept', content: { plan: 'b', scope: ['设计', '开发'], preview: false } },
  })
})

test.each(['cancel', 'decline'] as const)('ACP 原样传回用户的 %s', async kind => {
  const { sent, receive } = open(acp, async () => ({ kind }))
  receive(acpRequest)
  await Promise.resolve()
  expect(sent.at(-1)?.result).toEqual({ action: kind })
})

test('ACP 拒绝无关会话、URL、密文和未支持的字段约束', () => {
  const input = vi.fn(async () => selected)
  const { sent, receive } = open(acp, input)
  for (const bad of [
    { mode: 'url' }, { url: 'https://example.test' }, { requestId: 1 }, { sessionId: 'other' }, { mode: undefined },
    { requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } },
    { requestedSchema: { type: 'object', properties: { key: { type: 'string', format: 'password' } } } },
    { requestedSchema: { type: 'object', properties: { value: { type: 'string', pattern: '.*' } } } },
  ]) {
    receive({ ...acpRequest, params: { ...acpRequest.params, ...bad } })
    expect(sent.at(-1)).toMatchObject({ id: 'form', error: { code: -32602 } })
  }
  expect(input).not.toHaveBeenCalled()
})

test.each(['cancel_request', 'tool_call_update', 'end_turn'])('ACP %s 会撤回提问并忽略迟到答复', async reason => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => selected)
  const { sent, receive } = open(acp, input)
  receive(acpRequest)
  if (reason === 'cancel_request')
    receive({ method: '$/cancel_request', params: { requestId: 'form' } })
  else if (reason === 'tool_call_update')
    receive({ method: 'session/update', params: {
      sessionId: 'session', update: { sessionUpdate: 'tool_call_update', toolCallId: 'prepare', status: 'completed' },
    } })
  else receive({ id: 4, result: { stopReason: 'end_turn' } })
  expect(input.mock.calls[0]![1]?.aborted).toBe(true)
  if (reason !== 'end_turn') expect(sent.at(-1)?.result).toEqual({ action: 'cancel' })
  const size = sent.length
  await Promise.resolve()
  expect(sent).toHaveLength(size)
})

const piRequest = {
  type: 'extension_ui_request', id: 'dialog', method: 'select', title: '下一步？', options: ['开发', '设计'],
}

test.each(['select', 'input'])('Pi 将 %s 的回答交还原对话', async method => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => ({ kind: 'answers', answers: { value: ['设计'] } }))
  const { sent, receive } = open(pi, input)
  receive({ ...piRequest, method })
  await Promise.resolve()
  expect(input.mock.calls[0]![0].questions).toMatchObject([{
    id: 'value', question: '下一步？',
    ...(method === 'select' ? { options: [{ label: '开发' }, { label: '设计' }] } : { allowText: true }),
  }])
  expect(sent.at(-1)).toEqual({ type: 'extension_ui_response', id: 'dialog', value: '设计' })
})

test('Pi 不把确认当成问答，通知无需回应，无交互回调时取消', () => {
  const input = vi.fn(async () => selected)
  const { sent, receive } = open(pi, input)
  const size = sent.length
  receive({ ...piRequest, method: 'notify' })
  expect(sent).toHaveLength(size)
  receive({ ...piRequest, method: 'confirm' })
  expect(input).not.toHaveBeenCalled()
  expect(sent.at(-1)).toEqual({ type: 'extension_ui_response', id: 'dialog', cancelled: true })
  const disabled = open(pi)
  disabled.receive(piRequest)
  expect(disabled.sent.at(-1)).toEqual({ type: 'extension_ui_response', id: 'dialog', cancelled: true })
})

test('Pi 回合完成时撤回提问', async () => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => selected)
  const { sent, receive } = open(pi, input)
  receive(piRequest)
  receive({ type: 'agent_settled' })
  expect(input.mock.calls[0]![1]?.aborted).toBe(true)
  await Promise.resolve()
  expect(sent.some(m => m.type === 'extension_ui_response')).toBe(false)
})

test('ACP 不支持 session/resume 时，正文也在原连接内等当前表单收尾才发送', async () => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => ({ kind: 'text', text: '先说明区别' }))
  const { sent, receive, fail } = open(acp, input)
  receive(acpRequest)
  await Promise.resolve()
  expect(input.mock.calls[0]![0].canSteer).toBe(true)
  expect(sent.at(-1)).toMatchObject({ id: 'form', result: { action: 'cancel' } })
  expect(sent.filter(m => m.method === 'session/prompt')).toHaveLength(1)
  receive({ id: 4, result: { stopReason: 'end_turn' } })
  const next = sent.at(-1)!
  expect(next).toMatchObject({ method: 'session/prompt', params: {
    sessionId: 'session', prompt: [{ type: 'text', text: '先说明区别' }],
  } })
  expect(next.id).not.toBe(4)
  expect(sent.filter(m => m.method === 'session/new')).toHaveLength(1)
  receive({ id: 4, error: { code: -1 } })
  expect(fail).not.toHaveBeenCalled()
  receive({ id: next.id, result: { stopReason: 'end_turn' } })
})

test('Pi 先在同一会话发送 steer，再关闭原选项请求', async () => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => ({ kind: 'text', text: '先说明区别' }))
  const { sent, receive } = open(pi, input)
  receive(piRequest)
  await Promise.resolve()
  expect(input.mock.calls[0]![0].canSteer).toBe(true)
  expect(sent.slice(-2)).toMatchObject([
    { type: 'steer', message: '先说明区别' },
    { type: 'extension_ui_response', id: 'dialog', cancelled: true },
  ])
})

test('Pi 自行关闭的超时对话会撤回，迟到答复不再发送', async () => {
  vi.useFakeTimers()
  try {
    const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => selected)
    const { sent, receive } = open(pi, input)
    receive({ ...piRequest, timeout: 500 })
    vi.advanceTimersByTime(500)
    expect(input.mock.calls[0]![1]?.aborted).toBe(true)
    await Promise.resolve()
    expect(sent.some(m => m.type === 'extension_ui_response')).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

test.each(['resolved', 'completed'])('Codex 追加等待确认期间去重，%s 后迟到确认不再写回', async reason => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => ({ kind: 'text', text: '换个问题' }))
  const { sent, receive } = open(codex, input)
  receive(codexRequest)
  await Promise.resolve()
  const steer = sent.at(-1)!
  receive(codexRequest)
  expect(input).toHaveBeenCalledOnce()
  if (reason === 'resolved')
    receive({ method: 'serverRequest/resolved', params: { threadId: 'session', requestId: 74 } })
  else receive({ method: 'item/completed', params: {
    threadId: 'session', turnId: 'turn', item: { type: 'functionCallOutput', id: 'tool' },
  } })
  const size = sent.length
  receive({ id: steer.id, result: { turnId: 'turn' } })
  expect(sent).toHaveLength(size)
})

test('Codex 追加未被当前回合确认时不伪造成功或重开会话', async () => {
  const { sent, receive, fail } = open(codex, async () => ({ kind: 'text', text: '换个问题' }))
  receive(codexRequest)
  await Promise.resolve()
  const size = sent.length
  receive({ id: sent.at(-1)!.id, result: { turnId: 'old' } })
  expect(fail).toHaveBeenCalledOnce()
  expect(sent).toHaveLength(size)
})

test('ACP 用户停止时一并告诉代理已取消表单及尚未同意的授权', async () => {
  const { receive, sent, cancel } = open(acp, async () => selected, { onPermission: async () => true })
  receive(acpRequest)
  receive({ id: 'permission', method: 'session/request_permission', params: {
    sessionId: 'session', toolCall: { title: '运行测试' }, options: [{ kind: 'allow_once', optionId: 'yes' }],
  } })
  cancel()
  await Promise.resolve()
  expect(sent).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'form', result: { action: 'cancel' } }),
    expect.objectContaining({ id: 'permission', result: { outcome: { outcome: 'cancelled' } } }),
    expect.objectContaining({ method: 'session/cancel' }),
  ]))
})

test('ACP 原生简单文本表单保留上下文，接受正文，不另发一轮', async () => {
  const input = vi.fn<NonNullable<Job['onUserInput']>>(async () => ({ kind: 'answers', answers: { note: ['原内容'] } }))
  const { sent, receive } = open(acp, input)
  receive({ ...acpRequest, params: { ...acpRequest.params, requestedSchema: {
    type: 'object', title: '备注', properties: { note: { type: 'string', title: '备注内容' } }, required: ['note'],
  } } })
  await Promise.resolve()
  expect(input.mock.calls[0]![0].canSteer).toBe(false)
  expect(sent.at(-1)?.result).toEqual({ action: 'accept', content: { note: '原内容' } })
  expect(sent.filter(m => m.method === 'session/prompt')).toHaveLength(1)
})

test('Pi 询问密码时不可使用普通文本输入框', () => {
  const input = vi.fn(async () => selected)
  const { sent, receive } = open(pi, input)
  receive({ ...piRequest, method: 'input', title: '请输入密码' })
  expect(input).not.toHaveBeenCalled()
  expect(sent.at(-1)).toEqual({ type: 'extension_ui_response', id: 'dialog', cancelled: true })
})

test('ACP 同时收到多个表单时，先后的普通输入都能送到原会话', async () => {
  const inputs = ['先说明差别', '再估算成本']
  const { sent, receive } = open(acp, async () => ({ kind: 'text', text: inputs.shift()! }))
  receive(acpRequest)
  receive({ ...acpRequest, id: 'second' })
  await Promise.resolve()
  receive({ id: 4, result: { stopReason: 'end_turn' } })
  expect(sent.at(-1)).toMatchObject({ method: 'session/prompt', params: {
    sessionId: 'session', prompt: [{ type: 'text', text: '先说明差别' }, { type: 'text', text: '再估算成本' }],
  } })
})
