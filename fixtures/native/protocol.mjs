// Deliberately tiny local peers. They fail if the client uses a weaker sandbox,
// replays resumed messages, or treats transport acks as model answers.
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'

const [driver, mode] = process.argv.slice(2)
const out = (data) => process.stdout.write(JSON.stringify(data) + '\n')
const sessionId = 'ea14148d-59fb-4ce0-86d1-98bbc7b644ca'
const first = '第一行\u2028'
const last = '第二行'
let pendingPrompt

for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  const reply = (result) => out({ id: m.id, result })
  const p = m.params
  if (driver === 'codex') {
    const notify = (method, extra) =>
      out({ method, params: { threadId: sessionId, turnId: 't', ...extra } })
    if (m.method === 'initialize') reply({ userAgent: 'codex/0.1' })
    if (m.method === 'account/read')
      reply({ requiresOpenaiAuth: true, account: { type: 'chatgpt' }, userId: 'fixture-account' })
    if (m.method === 'mcpServerStatus/list') reply({ data: [] })
    if (m.method === 'thread/start' || m.method === 'thread/resume') {
      assert.equal(m.method === 'thread/resume', mode === 'resume')
      assert.equal(p.sandbox, mode === 'write' ? 'workspace-write' : 'read-only')
      reply({
        thread: { id: sessionId },
        sandbox: { type: mode === 'write' ? 'workspaceWrite' : 'readOnly' },
      })
    }
    if (m.method === 'turn/start') {
      assert.equal(p.threadId, sessionId)
      assert.equal(p.sandboxPolicy.networkAccess, false)
      reply({ turn: { id: 't', status: 'inProgress' } })
      notify('item/agentMessage/delta', { delta: first, itemId: 'answer' })
      if (mode === 'wait') continue
      if (mode === 'drop') process.exit(1)
      if (mode === 'write') {
        out({
          id: 90,
          method: 'item/commandExecution/requestApproval',
          params: { threadId: sessionId, turnId: 't', command: 'npm test' },
        })
        out({
          id: 91,
          method: 'item/fileChange/requestApproval',
          params: { threadId: sessionId, turnId: 't', grantRoot: '/other' },
        })
        notify('item/started', {
          item: {
            type: 'fileChange',
            id: 'outside',
            changes: [{ path: '../outside.js', kind: { type: 'add' } }],
          },
        })
        for (const itemId of ['missing', 'outside'])
          out({
            id: itemId,
            method: 'item/fileChange/requestApproval',
            params: { threadId: sessionId, turnId: 't', itemId },
          })
        notify('item/started', {
          item: {
            type: 'fileChange',
            id: 'file',
            changes: [{ path: 'export.mjs', kind: { type: 'add' } }],
          },
        })
        out({
          id: 92,
          method: 'item/fileChange/requestApproval',
          params: { threadId: sessionId, turnId: 't', itemId: 'file' },
        })
        continue
      }
    } else if ([90, 91, 'missing', 'outside'].includes(m.id)) {
      assert.equal(m.result.decision, 'decline')
      continue
    } else if (m.id === 92) {
      assert.equal(m.result.decision, 'accept')
    } else continue
    notify('item/agentMessage/delta', { delta: last, itemId: 'answer' })
    notify('item/completed', { item: { type: 'agentMessage', text: first + last, id: 'answer' } })
    notify('turn/completed', { turn: { id: 't', status: 'completed' } })
  } else if (driver === 'acp') {
    const chunk = (text) =>
      out({
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        },
      })
    if (m.method === 'initialize')
      reply({
        protocolVersion: 1,
        agentInfo: { name: 'demo', version: '1' },
        agentCapabilities: { loadSession: true },
      })
    if (['session/new', 'session/load'].includes(m.method)) {
      assert.equal(m.method === 'session/load', mode === 'resume')
      if (mode === 'resume') chunk('不要转发的历史')
      if (mode === 'mcp') assert.equal(p.mcpServers[0].command, '/tool')
      reply({ sessionId, configOptions: [{ id: 'model', category: 'model' }] })
    }
    if (m.method === 'session/set_config_option') {
      assert.equal(p.value, 'local/model')
      reply({})
    }
    if (m.method === 'session/prompt') {
      chunk(first)
      if (mode === 'drop') process.exit(1)
      if (mode === 'wait') continue
      chunk(last)
      if (mode === 'mcp') {
        pendingPrompt = m.id
        out({
          id: 51,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { title: 'test' },
            options: [{ kind: 'allow_once', optionId: 'allow' }],
          },
        })
        continue
      }
      reply({ stopReason: 'end_turn' })
    }
    if (m.id === 51) {
      assert.equal(m.result.outcome.outcome, 'cancelled')
      out({ id: pendingPrompt, result: { stopReason: 'end_turn' } })
    }
  } else {
    assert(process.argv.includes('--no-tools'))
    if (mode === 'resume') assert(process.argv.includes(sessionId))
    const result = (data) => out({ id: m.id, type: 'response', command: m.type, success: true, data })
    if (m.type === 'get_state') result({ sessionId })
    if (m.type !== 'prompt') continue
    if (mode === 'handled') {
      result({ disposition: 'handled' })
      continue
    }
    result({ disposition: 'started' })
    const chunk = (delta) =>
      out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } })
    chunk(first)
    if (mode === 'wait') continue
    if (mode === 'drop') process.exit(1)
    out({ type: 'agent_end', willRetry: true })
    chunk(last)
    out({ type: 'agent_settled', aborted: false })
  }
}
