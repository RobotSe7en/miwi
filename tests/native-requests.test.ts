import { tmpdir } from 'node:os'
import { expect, test, vi } from 'vitest'
import type { Job } from '../src/app/ports.ts'
import { acp } from '../src/harnesses/native/acp.ts'
import { codex } from '../src/harnesses/native/codex.ts'
import { pi } from '../src/harnesses/native/pi.ts'
import type { Frame, Protocol } from '../src/harnesses/native/stdio.ts'

function open(protocol: Protocol, options: Partial<Job> = {}) {
  const sent: Frame[] = []
  const fail = vi.fn()
  const onText = vi.fn()
  const receive = protocol(
    { cwd: tmpdir(), send: (frame) => sent.push(frame), ready() {}, finish() {}, fail },
    { id: 'peer', name: 'peer', description: '', canWrite: true },
    {
      id: 'test',
      memberId: 'peer',
      roomId: 'room',
      cwd: tmpdir(),
      kind: 'chat',
      text: 'go',
      onText,
      ...options,
    },
  ).receive
  if (protocol === codex) {
    receive({ id: 1, result: { userAgent: 'codex/1' } })
    receive({ id: 2, result: { account: { type: 'chatgpt' } } })
  }
  if (protocol === acp) receive({ id: 1, result: { protocolVersion: 1 } })
  return { sent, receive, fail, onText }
}

const thread = { thread: { id: 'session' }, sandbox: { type: 'readOnly' } }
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

test('Codex 仅接受用户审查，发现原生自动审批时不发正文', () => {
  const { sent, receive, fail } = open(codex)
  receive({ id: 3, result: { ...thread, approvalsReviewer: 'auto_review' } })
  expect(sent.at(-1)).toMatchObject({ method: 'thread/start', params: { approvalsReviewer: 'user' } })
  expect(fail).toHaveBeenCalled()
})

test('Codex 仅转发本回合的消息，文件审批期间更新补丁则旧授权失效', async () => {
  const onPermission = vi.fn(async () => true)
  const { sent, receive, onText } = open(codex, { kind: 'task', onPermission })
  receive({ id: 3, result: { ...thread, sandbox: { type: 'workspaceWrite' } } })
  expect(sent.at(-1)?.params.approvalsReviewer).toBe('user')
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
  expect(onPermission).toHaveBeenCalledWith(expect.stringContaining('shown.txt'))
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
  const { receive, fail } = open(pi, { kind: 'task' })
  receive({ type: 'response', id: 'state', success: true, data: {} })
  receive({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }], stopReason: 'length' },
  })
  receive({ type: 'agent_settled', aborted: false })
  expect(fail).toHaveBeenCalled()
})
