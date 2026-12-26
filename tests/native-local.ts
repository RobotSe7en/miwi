// Optional smoke test. Run with Node 24 and real Pi / OpenCode binaries.
// Only synthetic account directories and a loopback inference endpoint are used.
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { inspectMember } from '../src/host/capabilities.ts'
import type { Member } from '../src/app/public.ts'
import { NativeHarness } from '../src/harnesses/native/index.ts'

const [pi, opencode] = process.argv.slice(2)
assert(pi && opencode, 'Usage: node tests/native-local.ts /path/to/pi /path/to/opencode')
const temp = mkdtempSync(join(tmpdir(), 'miwi-native-'))
process.env.HOME = temp
const privateChat = 'TEST_PRIVATE_CHAT_' + crypto.randomUUID()
const code = 'TEST_ALLOWED_CODE_' + crypto.randomUUID()
const otherFile = 'TEST_UNSHARED_FILE_' + crypto.randomUUID()
const unrelated = 'TEST_UNRELATED_CREDENTIAL_' + crypto.randomUUID()
process.env.UNRELATED_TOKEN = unrelated
let inbox: { chat: boolean; code: boolean; other: boolean }[] = []

const history: string[] = []
const server = createServer(async (request, response) => {
  const parts: Buffer[] = []
  for await (const part of request) parts.push(part)
  const payload = Buffer.concat(parts).toString()
  const body = JSON.parse(payload)
  const headers = JSON.stringify(request.headers)
  inbox.push({
    chat: payload.includes(privateChat),
    code: payload.includes(code),
    other: payload.includes(otherFile) || payload.includes(unrelated) || headers.includes(unrelated),
  })
  history.push(body.messages.map((m: { role: string }) => m.role).join(','))
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const content of ['本地', '完成', null]) {
    const delta = content ? { role: 'assistant', content } : {}
    const frame = {
      id: 'chatcmpl_local',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local-model',
      choices: [{ index: 0, delta, finish_reason: content ? null : 'stop' }],
    }
    response.write('data: ' + JSON.stringify(frame) + '\n\n')
  }
  response.end('data: [DONE]\n\n')
})
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  const baseURL = 'http://127.0.0.1:' + address.port + '/v1'
  const model = 'relay/local-model'
  for (const driver of ['pi', 'acp'] as const) {
    const home = join(temp, driver)
    const cwd = join(home, 'empty')
    mkdirSync(cwd, { recursive: true })
    writeFileSync(join(home, 'unshared.txt'), otherFile)
    const configDir = driver === 'pi' ? home : join(home, '.config', 'opencode')
    mkdirSync(configDir, { recursive: true })
    const config =
      driver === 'pi'
        ? {
            providers: {
              relay: {
                baseUrl: baseURL,
                api: 'openai-completions',
                apiKey: 'dummy',
                models: [{ id: 'local-model' }],
              },
            },
          }
        : {
            model,
            small_model: model,
            permission: { '*': 'deny' },
            provider: {
              relay: {
                npm: '@ai-sdk/openai-compatible',
                name: 'Local',
                options: { baseURL, apiKey: 'dummy' },
                models: { 'local-model': { name: 'Local model' } },
              },
            },
          }
    writeFileSync(
      join(configDir, driver === 'pi' ? 'models.json' : 'opencode.json'),
      JSON.stringify(config),
    )
    const member: Member = {
      driver,
      home,
      model,
      executable: resolve(driver === 'pi' ? pi : opencode),
      args: driver === 'pi' ? [] : ['acp'],
      id: 'x',
      name: driver,
      description: 'local smoke',
      canWrite: true,
    }
    const harness: NativeHarness = new NativeHarness(member)
    inbox = []
    const initial = await inspectMember(member, harness)
    assert(initial.available, initial.detail)
    assert.equal(inbox.length, 0, 'Probe unexpectedly invoked local model')
    let sessionId: string | undefined
    history.length = 0
    for (const id of ['hello', 'again']) {
      let streamed = ''
      const result: string = await harness.run(
        {
          id,
          kind: 'chat',
          text: id === 'hello' ? privateChat : id,
          memberId: 'x',
          roomId: 'room',
          cwd,
          sessionId,
          onSession: (value) => (sessionId = value),
          onText: (s) => (streamed += s),
        },
        AbortSignal.timeout(45000),
      )
      assert.equal(result, '本地完成')
      assert.equal(result, streamed)
      assert(sessionId)
    }
    assert(
      history.some((s) => s.endsWith('user,assistant,user')),
      'Missing previous assistant reply',
    )
    assert(inbox.some((frame) => frame.chat))
    assert(!inbox.some((frame) => frame.other || frame.code))
    const chatCount = inbox.length
    inbox = []
    const checked = await inspectMember(member, harness)
    assert.equal(checked.identity, initial.identity, 'Profile changed during ordinary chat')
    assert.equal(inbox.length, 0)
    const work = join(home, 'assignment')
    mkdirSync(work)
    await harness.run(
      { kind: 'task', text: code, cwd: work, id: 'task', memberId: member.id, roomId: 'room' },
      AbortSignal.timeout(45000),
    )
    assert(inbox.some((frame) => frame.code))
    assert(
      !inbox.some((frame) => frame.other || frame.chat),
      'Task received private context or a credential marker',
    )
    console.log(
      driver +
        ' passed: restored chat, separate task, no private markers crossed the local inference boundary (' +
        chatCount +
        ' chat, ' +
        inbox.length +
        ' task HTTP requests). Other traffic was not inspected.',
    )
  }
} finally {
  server.close()
  rmSync(temp, { recursive: true, force: true })
}
