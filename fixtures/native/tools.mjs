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

export function sendProject(bridge, text) {
  const room = JSON.parse(call(bridge, 'list_chats', {})).chats.find((r) => r.kind !== 'assistant')
  return call(bridge, 'send_message', { chatId: room.chatId, to: [room.participants[0]], text })
}

export function review(bridge, prompt) {
  const invoke = (name, input = {}) => JSON.parse(call(bridge, name, input))
  if (prompt.includes('调整架构师')) {
    const role = invoke('list_members').roles.find(m => m.name === 'Codex 架构师')
    const update = { action: 'update_role', memberId: role.memberId, expectedVersion: role.version }
    if (prompt.includes('极高')) {
      const saved = invoke('manage_member', { ...update, effort: 'xhigh' })
      assert.equal(saved.approval, role.approval)
      return '已调整到极高'
    }
    const approval = prompt.includes('完全访问') ? 'full_access' : 'user'
    invoke('manage_member', { ...update, approval })
    return '已保存审批 ' + approval
  }
  if (prompt.includes('创建独立架构师')) {
    const { baseConnections } = invoke('list_members')
    const codex = baseConnections.find((m) => m.driver === 'codex')
    invoke('manage_member', {
      action: 'create_role',
      baseMemberId: codex.memberId,
      name: 'Codex 架构师',
      instructions: '评审技术方案',
      effort: 'high',
      approval: 'full_access',
    })
    return '已创建独立架构师'
  }
  if (prompt.includes('用户答复：采用并行方案')) return '已按用户选择完成汇总'
  if (prompt.includes('请根据以下答复继续处理原请求') && prompt.includes('独立结论')) {
    assert.match(prompt, /独立结论甲/)
    assert.match(prompt, /独立结论乙/)
    assert.match(prompt, /缺席（已跳过）/)
    invoke('ask_user', { question: '是否采用并行方案？' })
    return '已收齐可用意见，等待用户选择'
  }
  if (prompt.includes('统一工具验收')) {
    const { leadId } = invoke('list_members')
    const workers = []
    for (const name of ['评估甲', '评估乙', '评估丙']) {
      const { memberId } = invoke('manage_member', {
        action: 'create_role',
        baseMemberId: leadId,
        name,
        instructions: '独立检查边界',
        model: 'fixture',
        effort: 'low',
      })
      invoke('manage_member', { action: 'add_to_project', memberId, duty: '检查边界' })
      workers.push(memberId)
    }
    const { chatId } = invoke('manage_chat', {
      action: 'create',
      title: '边界评估',
      memberIds: [leadId, ...workers],
    })
    invoke('update_note', { chatId, baseVersion: 0, body: '逐项核对授权范围' })
    const chats = invoke('list_chats').chats
    assert.equal(chats.find((c) => c.chatId === chatId).noteVersion, 1)
    const { entryIds } = invoke('send_message', {
      chatId,
      to: workers,
      text: '独立验收请求',
      waitForReply: true,
      blind: true,
    })
    assert.equal(entryIds.length, 3)
    assert.deepEqual(invoke('read_chat', { chatId }).entries, [])
    return '三位成员已收到评估请求'
  }
}
