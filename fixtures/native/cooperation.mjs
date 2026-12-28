// These peers exercise the actual per-turn MCP transport. They never use a model.
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

export function call(bridge, name, args) {
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
  const output = execFileSync(process.execPath, bridge.args, {
    encoding: 'utf8',
    input: JSON.stringify(message) + '\n',
    timeout: 5000,
  })
  const { result, error } = JSON.parse(output)
  assert.ok(!error && !result.isError, name)
  return result.content[0].text
}

export function firstRecipient(bridge, name) {
  const list = execFileSync(process.execPath, bridge.args, {
    encoding: 'utf8',
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n',
    timeout: 5000,
  })
  const action = JSON.parse(list).result.tools.find(tool => tool.name === name)
  const id = action.description.split('\n')[1].split(' | ')[0]
  assert.ok(id)
  return id
}

export function leadTurn(text, bridge) {
  if (text.includes('成员反馈向用户汇总')) {
    assert.equal(bridge, undefined)
    assert.match(text, /确认\n保留版本号/)
    assert.match(text, /标题显示完整版本号/)
    assert.match(text, /完成标题提取/)
    assert.doesNotMatch(text, /私有草稿|执行过程私有|已核对标题/)
    return '已汇总开发结果，版本号已保留。'
  }
  if (text.includes('请求帮助')) {
    assert.match(text, /需要保留版本号吗/)
    assert.doesNotMatch(text, /执行过程私有|已核对标题/)
    if (text.includes('交由用户决定')) return '标题是否保留版本号？'
    call(bridge, 'answer_help', { answer: '保留版本号' })
    return '标题保留版本号。'
  }
  const worker = firstRecipient(bridge, 'send_to_agent')
  call(bridge, 'send_to_agent', {
    text: text.includes('交由用户决定') ? '协作回归，交由用户决定' : '协作回归，项目负责人决定',
    memberId: worker,
    criteria: '标题显示完整版本号',
  })
  return '已交给执行成员核对标题提取规则。'
}

export function participantTurn(text, bridge, resume) {
  assert.doesNotMatch(text, /未发送的私有草稿|执行过程私有/)
  if (text.includes('请继续完成原委托')) {
    assert.ok(resume)
    assert.match(text, /答复\n保留版本号/)
    return '完成标题提取。'
  }
  assert.ok(!resume)
  call(bridge, 'publish_progress', { summary: '已核对标题' })
  assert.match(call(bridge, 'read_delivery', {}), /已核对标题/)
  call(bridge, 'request_help', { question: '需要保留版本号吗？' })
  return '执行过程私有。'
}
