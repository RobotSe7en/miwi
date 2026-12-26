// Deterministic, offline ACP peer used only by scripts/handoff.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const patch = String.raw`diff --git a/export.mjs b/export.mjs
--- a/export.mjs
+++ b/export.mjs
@@ -1,4 +1,4 @@
 export function csv(rows, selected) {
-  const body = rows.map(row => row.join(','))
+  const body = rows.filter(selected).map(row => row.join(','))
   return ['姓名,城市', ...body].join('\n')
 }
diff --git a/export.test.mjs b/export.test.mjs
new file mode 100644
--- /dev/null
+++ b/export.test.mjs
@@ -0,0 +1,15 @@
+import assert from 'node:assert/strict'
+import test from 'node:test'
+import { csv } from './export.mjs'
+
+const rows = [['李华', '杭州'], ['陈雨', '南京']]
+
+test('筛选', () => {
+  assert.equal(csv(rows, row => row[1] === '南京'), '姓名,城市\n陈雨,南京')
+})
+test('中文表头', () => {
+  assert.equal(csv(rows, () => true).split('\n')[0], '姓名,城市')
+})
+test('空结果', () => {
+  assert.equal(csv(rows, () => false), '姓名,城市')
+})
`
const proposal = '复用现有筛选条件修复 CSV 导出。保留中文表头，筛选无结果时只输出表头。'
const [gate, program = resolve(import.meta.dirname, '../../dist/host/tools.cjs')] = process.argv.slice(2)
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
let tools, model, resumed

function callTools(...calls) {
  // Only execute the file specified by our test runner, never a command from stdin.
  assert.equal(tools.name, 'miwi')
  assert.equal(tools.args[0], program)
  const requests = [
    {
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fixture', version: '1' },
      },
    },
    { method: 'notifications/initialized' },
    ...calls.map(([name, args], index) => ({
      id: index + 2,
      method: 'tools/call',
      params: { name, arguments: args },
    })),
  ]
  const input = requests.map((frame) => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n').join('')
  const output = execFileSync(process.execPath, [program, tools.args[1]], { encoding: 'utf8', input })
  const results = output
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => {
      const { result } = JSON.parse(line)
      assert.ok(!result.isError && result.content[0].text)
      return result.content[0].text
    })
  assert.equal(results.length, calls.length)
  return results
}

async function reply(text) {
  if (text.includes('请设计数据筛选方案，再单独复核')) {
    assert.equal(model, 'csv-lead')
    const [design, review, question] = callTools(
      ['propose_task', { text: '设计 CSV 筛选方案', role: 'design', criteria: '保留中文表头' }],
      ['propose_task', { text: '复核空结果', role: 'review', criteria: '确认只输出表头' }],
      ['ask_user', { question: '需要兼容旧版 CSV 吗？' }],
    )
    assert.equal(new Set([design, review, question]).size, 3)
    const [status] = callTools(['read_task', { taskId: design }])
    assert.ok(status.includes(design))
    return '已分别提交设计与复核草稿。'
  }
  if (text.includes('设计 CSV 筛选方案') || text.includes('复核空结果')) {
    assert.equal(tools, undefined)
    return text.includes('复核空结果') ? '空结果应仅保留表头。' : '先筛选，再生成正文。'
  }
  if (model === 'csv-worker') {
    assert.equal(tools, undefined)
    assert.match(text, /补充三项回归测试/)
    assert.match(text, /文件 export\.mjs/)
    assert.match(text, /const body = rows\.map/)
    // Keep this turn open until the UI has received the parallel lead reply.
    for (let i = 0; i < 600 && !existsSync(gate); i++) await delay(50)
    assert.ok(existsSync(gate))
    return '已生成导出函数和测试的补丁，尚未运行测试。\n' + '```diff\n' + patch + '```'
  }
  assert.equal(model, 'csv-lead')
  if (text.startsWith('任务状态')) {
    assert.equal(tools, undefined)
    if (!text.includes('变更文件数：')) return '已收到只读任务状态。'
    assert.match(text, /变更文件数：2/)
    assert.doesNotMatch(text, /export|CSV|diff|中文|筛选/)
    return text.includes('测试结果：')
      ? '两个文件待验收，已收到核实的测试结果。'
      : '两个文件待验收，尚未收到测试结果。'
  }
  if (text.startsWith('请复核')) {
    assert.equal(tools, undefined)
    assert.match(text, /代码变更\n.*diff --git/)
    assert.match(text, /任务要求[\s\S]*补充三项回归测试/)
    return '复核完成。导出前已按条件筛选，空结果保留表头。请运行新增测试。'
  }
  if (text.includes('数据量很大时，后续怎么改成流式导出？')) {
    assert.ok(resumed)
    return '后续可以逐行筛选并写入流。本次任务保持原范围。'
  }
  assert.match(text, /CSV.*筛选/)
  callTools(['propose_task', { text: proposal, role: 'execute' }])
  return '建议复用现有筛选条件，保留原来的表头生成逻辑。'
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  let result = {}
  switch (method) {
    case 'initialize':
      result = { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      break
    case 'session/new':
    case 'session/load':
      resumed = method === 'session/load'
      tools = params.mcpServers[0]
      result = { sessionId: 'csv-session' }
      break
    case 'session/set_model':
      model = params.modelId
      break
    case 'session/prompt': {
      const text = await reply(params.prompt[0].text)
      send({
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        },
      })
      result = { stopReason: 'end_turn' }
      break
    }
    default:
      throw new Error('Unexpected ACP method: ' + method)
  }
  send({ id, result })
}
