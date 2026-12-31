import type { Frame, Protocol } from './stdio.ts'
import { prompts, sensitive } from './prompts.ts'
import { publicNotes, publicReply } from '../shared/notes.ts'
import { stepsFor } from '../shared/steps.ts'

export const pi: Protocol = (wire, _member, job) => {
  let text = ''
  let failed = false
  let started = false
  const step = stepsFor(job)
  const notes = publicNotes(step)
  const reply = publicReply(job, notes)
  const questions = prompts(job)
  let summary = 0
  wire.send({ type: 'get_state', id: 'state' })
  return {
    cancel() {
      if (!started || !job) return
      questions.cancelAll()
      wire.send({ type: 'abort', id: 'cancel' })
      return (event) => {
        if (event.type !== 'agent_settled' || !event.aborted) return false
        job.onNative?.({ state: 'interrupted' })
        return true
      }
    },
    receive(event) {
      if (event.type === 'extension_ui_request') {
        const { id, method, title, options, timeout } = event
        if (!['input', 'select', 'editor', 'confirm'].includes(method) || typeof id !== 'string') return
        const response = { type: 'extension_ui_response', id }
        const cancel = () => wire.send({ ...response, cancelled: true })
        const select = method === 'select'
        if (!started || !job?.onUserInput || method === 'confirm' || event.prefill ||
            typeof title !== 'string' || !title.trim() || event.isSecret || sensitive.test(title) ||
            (select && (!Array.isArray(options) || !options.length ||
              options.some(label => typeof label !== 'string' || !label.trim())))) return cancel()
        questions.input(id, undefined, {
          canSteer: select,
          questions: [{
            id: 'value', question: title, allowText: !select,
            options: select ? options.map((label: string) => ({ label })) : undefined,
          }],
        }, reply => {
          if (reply.kind === 'text') wire.send({ type: 'steer', id: crypto.randomUUID(), message: reply.text })
          const value = reply.kind === 'answers' ? reply.answers.value?.[0] : undefined
          if (value === undefined) return cancel()
          wire.send({ ...response, value })
        }, Number.isSafeInteger(timeout) && timeout > 0 ? timeout : undefined)
      } else if (event.type === 'response') {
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
          if (event.data.model?.id) job.onModel?.(event.data.model.id)
          if (event.data.isStreaming) return wire.fail('Pi 会话仍在运行，消息未发送')
          if (job.sessionId && job.sessionId !== event.data.sessionId)
            return wire.fail('Pi 未恢复指定会话，消息未发送')
          if (event.data.sessionId) job.onSession?.(event.data.sessionId)
          job.onNative?.({ sessionId: event.data.sessionId, state: 'inProgress' })
          wire.ready()
          wire.send({ type: 'prompt', id: 'prompt', message: reply.prompt })
        } else if (event.data?.disposition === 'handled')
          wire.fail('Pi 已处理这条指令，未启动模型回合')
      } else if (
        started &&
        (event.type === 'tool_execution_start' ||
          event.type === 'tool_execution_update' || event.type === 'tool_execution_end')
      ) {
        reply.boundary()
        const result = event.partialResult ?? event.result
        step({
          id: event.toolCallId,
          name: event.toolName,
          input: event.args,
          output: typeof result === 'string' ? result : result?.content,
          structured: result?.structuredContent,
          message: result?.progressMessage,
          exitCode: result?.exitCode ?? result?.details?.exitCode,
          durationMs: result?.durationMs,
          state:
            event.type !== 'tool_execution_end' ? 'running' : event.isError ? 'failed' : 'done',
        })
      } else if (started && event.type === 'message_update' &&
          event.assistantMessageEvent?.type === 'thinking_delta') {
        job?.onActivity?.('正在思考')
        // Generic thinking deltas are not a public summary.
        if (job?.publicActivity) notes.push('summary:' + summary, event.assistantMessageEvent.summary)
      } else if (started && event.type === 'message_update' &&
          event.assistantMessageEvent?.type === 'thinking_end') {
        if (job?.publicActivity) notes.finish('summary:' + summary++, event.assistantMessageEvent.summary)
      } else if (
        event.type === 'message_update' &&
        event.assistantMessageEvent?.type === 'text_delta'
      ) {
        text += event.assistantMessageEvent.delta
        job?.onActivity?.('正在回复')
        reply.push(event.assistantMessageEvent.delta)
      } else if (event.type === 'message_end' && event.message?.role === 'assistant') {
        notes.flush()
        summary++
        const message = event.message
        failed = ['error', 'aborted', 'length'].includes(message.stopReason)
        text = message.content
          .filter((item: Frame) => item.type === 'text')
          .map((item: Frame) => item.text)
          .join('')
      } else if (event.type === 'agent_settled') {
        questions.close()
        notes.flush()
        // agent_end may be followed by an automatic retry or compaction.
        job?.onNative?.({ state: event.aborted ? 'interrupted' : failed ? 'failed' : 'completed' })
        if (event.aborted || failed) return wire.fail('Pi 回合未完成，请检查账号与模型设置')
        wire.finish(reply.finish(text))
      }
    },
  }
}
