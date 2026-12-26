import type { Protocol, Frame } from './stdio.ts'

const checked = new Map<string, string>()
export const acp: Protocol = (wire, member, job) => {
  const rpc = (frame: Frame) => wire.send({ jsonrpc: '2.0', ...frame })
  const request = (id: number, method: string, params: object) => rpc({ id, method, params })
  const resume = job?.kind === 'chat' && job.sessionId
  let sessionId: string | undefined
  let canLoad = false
  let streaming = false
  let info = ''
  let answer = ''
  // Keep IDs only. An AGY invoke_subagent completion acknowledges a launch,
  // not the final result. Never open another agent's private history files.
  const tools = new Map<string, { launch: boolean; finished: boolean }>()
  function track(update: Frame) {
    const id = update.toolCallId
    if (!id) return
    const previous = tools.get(id) ?? { launch: false, finished: false }
    if (
      update.name === 'invoke_subagent' ||
      /^(?:Run )?invoke_subagent\b/i.test(update.title ?? '') ||
      update.rawInput?.run_in_background === true
    )
      previous.launch = true
    if (update.status === 'failed') previous.launch = false
    if (update.status === 'completed' || update.status === 'failed') previous.finished = true
    tools.set(id, previous)
  }
  function prompt() {
    wire.ready()
    streaming = true
    job?.onNative?.({ sessionId, state: 'inProgress' })
    request(4, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: job!.text }] })
  }
  request(1, 'initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'miwi', version: '0.3.0' },
    clientCapabilities: {},
  })
  return {
    cancel() {
      if (sessionId) rpc({ method: 'session/cancel', params: { sessionId } })
    },
    receive({ id, method, params, error, result }) {
      if (method && id != null) {
        if (method === 'session/request_permission') {
          return rpc({ id, result: { outcome: { outcome: 'cancelled' } } })
        }
        return rpc({ id, error: { code: -32601, message: 'Unsupported request' } })
      }
      if (method === 'session/update') {
        const update = params.update
        // session/load can replay the entire session. Do not append old answers.
        if (!streaming || params.sessionId !== sessionId) return
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')
          track(update)
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
          answer += update.content.text
          job?.onText?.(update.content.text)
        }
        return
      }
      if (error?.code === -32000) checked.delete(member.id)
      if (error)
        return wire.fail(
          error.code === -32000
            ? '请先在终端登录该 ACP 程序'
            : 'ACP 请求失败（' + error.code + '），请检查模型和会话',
        )
      if (id === 1) {
        if (result.protocolVersion !== 1) return wire.fail('需要 ACP v1')
        canLoad = !!result.agentCapabilities?.loadSession
        if (!job) {
          info = [
            result.agentInfo?.name,
            result.agentInfo?.version,
            'ACP v1',
            canLoad ? '支持续接' : '独立回合',
          ]
            .filter(Boolean)
            .join(' · ')
          // Providers with an auth handshake can require login even after a
          // successful initialize. Only open a probe session if it can be closed.
          const canCheck =
            result.authMethods?.length && result.agentCapabilities?.sessionCapabilities?.close
          if (!canCheck || checked.get(member.id) === wire.stamp + info) return wire.finish(info)
          return request(6, 'session/new', { cwd: wire.cwd, mcpServers: [] })
        }
        if (resume && !canLoad) return wire.fail('当前 ACP 程序不再支持会话续接')
        request(2, resume ? 'session/load' : 'session/new', {
          sessionId: resume || undefined,
          cwd: job.cwd,
          mcpServers: job.mcp ? [{ name: 'miwi', ...job.mcp, env: [] }] : [],
        })
      } else if (id === 6 && !job) {
        if (!result.sessionId) return wire.fail('ACP 未创建探测会话')
        request(7, 'session/close', { sessionId: result.sessionId })
      } else if (id === 7 && !job) {
        checked.set(member.id, wire.stamp + info)
        wire.finish(info)
      } else if (id === 2 && job) {
        sessionId = resume || result.sessionId
        if (!sessionId) return wire.fail('ACP 缺少会话标识')
        if (canLoad && job.kind === 'chat') job.onSession?.(sessionId)
        if (!member.model) return prompt()
        const option = result?.configOptions?.find(
          (o: Frame) => o.category === 'model' || o.id === 'model',
        )
        if (option)
          request(3, 'session/set_config_option', {
            sessionId,
            configId: option.id,
            value: member.model,
          })
        else request(3, 'session/set_model', { sessionId, modelId: member.model })
      } else if (id === 3) prompt()
      else if (id === 4) {
        if (
          result.stopReason === 'end_turn' &&
          Array.from(tools.values()).some((t) => t.launch || !t.finished)
        ) {
          job?.onNative?.({ state: 'unconfirmed' })
          return wire.fail('ACP 回合已结束，但缺少工具或子任务最终状态，请在原程序核对。')
        }
        job?.onNative?.({
          state:
            result.stopReason === 'end_turn'
              ? 'completed'
              : result.stopReason === 'cancelled'
                ? 'interrupted'
                : 'failed',
        })
        if (result.stopReason !== 'end_turn')
          return wire.fail('ACP 未正常完成（' + result.stopReason + '）')
        wire.finish(answer)
      }
    },
  }
}
