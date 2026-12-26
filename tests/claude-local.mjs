// Optional smoke test with the installed Claude Code CLI, real SDK and a local
// messages stub. It creates a throwaway home and does not require an account.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { claude } from '../src/harnesses/sdk/claude.ts'

const executable = process.argv[2]
assert(executable, 'Usage: node tests/claude-local.mjs /path/to/claude')
const root = await mkdtemp(join(tmpdir(), 'rr-lead-'))
const proposals = [],
  questions = [],
  reads = []
const tool = (id, name, input) => ({ type: 'tool_use', id, name: 'mcp__room__' + name, input })
const turns = [
  [
    tool('d', 'propose_task', { role: 'design', text: '设计筛选' }),
    tool('r', 'propose_task', { role: 'review', text: '复核表头' }),
  ],
  [tool('q', 'ask_user', { question: '保留表头吗？' }), tool('s', 'read_task', { taskId: 'task-1' })],
  [{ type: 'text', text: '草稿待批准' }],
]
const results = []
const markers = {
  chat: crypto.randomUUID(),
  code: crypto.randomUUID(),
  unshared: crypto.randomUUID(),
  otherCredential: crypto.randomUUID(),
}
const calls = []
let requestCount = 0
const server = createServer(async (req, res) => {
  if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end('{"input_tokens":15}')
  }
  let raw = ''
  req.setEncoding('utf8')
  for await (const part of req) raw += part
  const { messages, tools, model, stream } = JSON.parse(raw)
  const lead = tools?.some((t) => t.name === 'mcp__room__propose_task')
  if (lead)
    calls.push({
      names: tools.map((t) => t.name).sort(),
      chat: raw.includes(markers.chat),
      code: raw.includes(markers.code),
      leaked:
        raw.includes(markers.unshared) ||
        raw.includes(markers.otherCredential) ||
        JSON.stringify(req.headers).includes(markers.otherCredential),
    })
  if (lead)
    for (const item of messages.at(-1)?.content ?? [])
      if (item.type === 'tool_result') results.push(item)
  const content = (lead && turns[requestCount++]) || turns.at(-1)
  const reason = content[0].type === 'tool_use' ? 'tool_use' : 'end_turn'
  const message = {
    id: 'msg_' + requestCount,
    type: 'message',
    role: 'assistant',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    model,
    usage: { input_tokens: 10, output_tokens: 4 },
  }
  if (!stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ ...message, content, stop_reason: reason }))
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const emit = (type, data) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  emit('message_start', { message })
  for (const [index, block] of content.entries()) {
    const use = block.type === 'tool_use'
    emit('content_block_start', {
      index,
      content_block: use ? { ...block, input: {} } : { type: 'text', text: '' },
    })
    emit('content_block_delta', {
      index,
      delta: use
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
        : { type: 'text_delta', text: block.text },
    })
    emit('content_block_stop', { index })
  }
  emit('message_delta', {
    delta: { stop_reason: reason, stop_sequence: null },
    usage: { output_tokens: 4 },
  })
  emit('message_stop', {})
  res.end()
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.UNRELATED_TOKEN = markers.otherCredential
  await writeFile(join(root, 'unshared.txt'), markers.unshared)
  process.env.ANTHROPIC_API_KEY = 'synthetic-local-key'
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + server.address().port
  const reply = await claude(
    resolve(executable),
    root,
    'claude-sonnet-4-5',
    { HOME: root, PATH: process.env.PATH },
    {
      kind: 'chat',
      id: 'lead',
      roomId: 'sample',
      memberId: 'lead',
      cwd: root,
      text: '创建两份草稿 ' + markers.chat + ' const sample=' + JSON.stringify(markers.code),
      coordination: {
        roster: 'design、review',
        async propose(item) {
          proposals.push(item)
          return 'task-' + proposals.length
        },
        async ask(question) {
          questions.push(question)
          return 'question-1'
        },
        read(id) {
          reads.push(id)
          return '待批准'
        },
      },
    },
    AbortSignal.timeout(45000),
  )
  assert.match(reply, /草稿待批准/)
  assert.ok(calls.some((c) => c.chat && c.code))
  for (const c of calls) {
    assert.deepEqual(c.names, ['mcp__room__ask_user', 'mcp__room__propose_task', 'mcp__room__read_task'])
    assert.ok(!c.leaked)
  }
  assert.deepEqual(proposals.map((p) => p.role).sort(), ['design', 'review'])
  assert.deepEqual(questions, ['保留表头吗？'])
  assert.deepEqual(reads, ['task-1'])
  const body = JSON.stringify(results)
  for (const value of ['task-1', 'task-2', 'question-1', '待批准']) assert.ok(body.includes(value))
  console.log(
    'Claude Agent SDK + CLI via local API: two drafts, question and status returned, only scoped tools and selected synthetic markers observed',
  )
} finally {
  server.close()
  server.closeAllConnections()
  await rm(root, { recursive: true, force: true })
}
