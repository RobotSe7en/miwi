// Simulate the Codex App Server metadata API without loading any user configuration.
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

const root = process.env.CODEX_HOME || process.env.HOME
const mode = process.argv[2]
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  const reply = (result) => send({ id, result })
  appendFileSync(join(root, 'methods'), method + '\n')
  switch (method) {
    case 'initialize':
      if (mode.startsWith('acp'))
        reply({
          protocolVersion: 1,
          authMethods: [{ id: 'example' }],
          agentCapabilities: { sessionCapabilities: { close: {} }, loadSession: true },
        })
      else reply({ userAgent: 'miwi/42.1' })
      break
    case 'session/new':
      if (mode === 'acp-offline') send({ id, error: { code: -32000 } })
      else reply({ sessionId: 'test-id' })
      break
    case 'session/prompt': {
      const update = (frame) =>
        send({ method: 'session/update', params: { sessionId: 'test-id', update: frame } })
      const start = {
        sessionUpdate: 'tool_call',
        toolCallId: 'job',
        title: mode.startsWith('acp-agy') ? 'Run invoke_subagent' : 'Task',
        status: 'pending',
      }
      const end = { sessionUpdate: 'tool_call_update', toolCallId: 'job', status: 'completed' }
      if (mode.endsWith('reverse')) update(end)
      update(start)
      if (!mode.endsWith('reverse') && mode !== 'acp-pending') update(end)
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } })
      reply({ stopReason: 'end_turn' })
      break
    }
    case 'session/set_model':
      reply({})
      break
    case 'session/close':
      reply({})
      break
    case 'initialized':
      break
    case 'account/read':
      reply({
        requiresOpenaiAuth: true,
        account: mode === 'offline' ? null : { type: 'chatgpt', email: 'nobody@example.invalid' },
        userId: readFileSync(join(root, 'subject'), 'utf8'),
      })
      break
    case 'thread/start':
      reply({
        thread: { id: 'session' },
        sandbox: {
          type: mode === 'unbounded' ? 'dangerFullAccess' : 'workspaceWrite',
          networkAccess: false,
        },
        model: mode === 'new-model' && !params.ephemeral ? 'changed' : 'verified-model',
      })
      break
    case 'mcpServerStatus/list':
      reply({ data: [{ name: 'Chrome', tools: { browser_navigate: { description: 'no raw logs' } } }] })
      break
    case 'thread/turns/list':
      if (params.itemsView !== 'notLoaded') throw Error('do not retrieve transcript')
      reply({
        data: [
          { id: 'older', status: 'inProgress' },
          { id: 'actual', status: 'completed' },
          { id: 'bad', status: 'failed' },
          { id: 'stopped', status: 'interrupted' },
        ],
      })
      break
    case 'turn/start':
      if (mode === 'drop-before-ack') process.exit(1)
      reply({ turn: { id: 'actual', status: 'inProgress' } })
      const notify = (method, p) =>
        send({ method, params: { threadId: 'session', turnId: 'actual', ...p } })
      notify('turn/completed', { turn: { id: 'older', status: 'completed' } })
      const item = {
        id: 'test',
        type: 'commandExecution',
        command: 'node --test',
        status: 'completed',
        exitCode: 0,
        aggregatedOutput: 'DO_NOT_FORWARD\n# tests 3\n# pass 3\n# fail 0',
      }
      notify('item/completed', { item })
      notify('item/completed', { item })
      notify('item/completed', {
        item: { ...item, id: 'irrelevant', command: 'echo pnpm test', exitCode: 1 },
      })
      notify('item/completed', { item: { type: 'agentMessage', id: 'reply', text: 'ok' } })
      notify('turn/completed', { turn: { id: 'actual', status: 'completed' } })
      break
    default:
      throw Error('Unknown call ' + method)
  }
}
