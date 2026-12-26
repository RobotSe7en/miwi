import type { Frame, Protocol } from './stdio.ts'

export const pi: Protocol = (wire, _member, job) => {
  let text = ''
  let failed = false
  let started = false
  wire.send({ type: 'get_state', id: 'state' })
  return {
    cancel() {
      wire.send({ type: 'abort', id: 'cancel' })
    },
    receive(event) {
      if (event.type === 'response') {
        if (!event.success) return wire.fail('Pi 拒绝了请求，请检查模型与登录状态')
        if (event.id === 'state') {
          if (started) return
          started = true
          if (!job) {
            const model = event.data.model?.id
            return wire.finish(
              'Pi RPC · 禁用工具 · ' + (model && model !== 'unknown' ? model : '未配置模型'),
            )
          }
          if (event.data.isStreaming) return wire.fail('Pi 会话仍在运行，本轮尚未发送')
          if (job.sessionId && job.sessionId !== event.data.sessionId)
            return wire.fail('Pi 未恢复指定会话，本轮尚未发送')
          if (job.kind === 'chat' && event.data.sessionId) job.onSession?.(event.data.sessionId)
          job.onNative?.({ sessionId: event.data.sessionId, state: 'inProgress' })
          wire.ready()
          wire.send({ type: 'prompt', id: 'prompt', message: job.text })
        } else if (event.data?.disposition === 'handled') wire.fail('Pi 已处理这条指令，未启动模型回合')
      } else if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
        text += event.assistantMessageEvent.delta
        job?.onText?.(event.assistantMessageEvent.delta)
      } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
        const message = event.message
        failed = ['error', 'aborted', 'length'].includes(message.stopReason)
        text = message.content
          .filter((item: Frame) => item.type === 'text')
          .map((item: Frame) => item.text)
          .join('')
      } else if (event.type === 'agent_settled') {
        // agent_end may be followed by an automatic retry or compaction.
        job?.onNative?.({ state: event.aborted ? 'interrupted' : failed ? 'failed' : 'completed' })
        if (event.aborted || failed) return wire.fail('Pi 回合未完成，请检查账号与模型设置')
        wire.finish(text)
      }
    },
  }
}
