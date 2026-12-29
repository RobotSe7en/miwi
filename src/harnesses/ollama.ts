import type { Harness, Job } from '../app/ports.ts'
import { leadActions } from './shared/lead-tools.ts'
import { publicNotes, publicReply } from './shared/notes.ts'
import { stepsFor } from './shared/steps.ts'

const api = 'http://127.0.0.1:11434/api/'
async function local(method: string, init: RequestInit) {
  const response = await fetch(api + method, { ...init, redirect: 'error' })
  if (!response.ok)
    throw new Error('Ollama 请求失败，请确认本机服务和模型可用（' + response.status + '）')
  return response
}

function post(method: string, body: object, signal: AbortSignal) {
  return local(method, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

interface ToolCall {
  function: { name: string; arguments: unknown }
}

async function stream(response: Response, job: Job, round: number) {
  let { onText, onModel } = job
  const notes = publicNotes(stepsFor(job))
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const calls: ToolCall[] = []
  let pending = '',
    content = ''
  while (true) {
    const { value, done } = await reader.read()
    pending += decoder.decode(value, { stream: !done })
    const lines = pending.split('\n')
    pending = done ? '' : lines.pop()!
    for (const line of lines) {
      if (!line.trim()) continue
      const event = JSON.parse(line)
      if (event.error) throw new Error(String(event.error))
      if (onModel && typeof event.model === 'string' && event.model) {
        onModel(event.model)
        onModel = undefined
      }
      // The standard thinking field is private. Accept only explicit summaries.
      if (event.message?.thinking) job.onActivity?.('正在思考')
      if (job.publicActivity)
        notes.push('summary:' + round, event.message?.thinking_summary ?? event.message?.reasoning_summary)
      const text = event.message?.content
      if (text) {
        job.onActivity?.('正在回复')
        onText?.(text)
        content += text
      }
      if (event.message?.tool_calls) calls.push(...event.message.tool_calls)
      if (event.done) {
        notes.flush()
        return { content, calls, truncated: event.done_reason === 'length' }
      }
    }
    if (done) throw new Error('Ollama 连接中断')
  }
}

// Loopback only. Do not pull models or use cloud-backed entries.
export class OllamaHarness implements Harness {
  // Runtime owns one instance per dispatch. Consume the probe once even on cancellation.
  private checked?: { name: string; tools: boolean }
  constructor(private model: string) {}
  private async installed(signal: AbortSignal) {
    const response = await local('tags', { signal })
    const { models } = (await response.json()) as {
      models: { name: string; remote_host?: string; remote_model?: string; digest?: string }[]
    }
    const match = models.find((m) => m.name === this.model || m.name === this.model + ':latest')
    if (!match || match.remote_host || match.remote_model || /cloud/i.test(match.name))
      throw new Error('请使用本机已安装的离线模型')
    // A local alias can refer to a remote model. Inspect it before disclosing
    // any user text.
    const info = await (await post('show', { model: match.name }, signal)).json()
    if (info.remote_host || info.remote_model) throw new Error('请使用本机已安装的离线模型')
    const tools = Array.isArray(info.capabilities) && info.capabilities.includes('tools')
    return { ...match, tools }
  }
  async probe(signal?: AbortSignal) {
    this.checked = undefined
    signal?.throwIfAborted()
    const timeout = AbortSignal.timeout(5000)
    const item = await this.installed(signal ? AbortSignal.any([signal, timeout]) : timeout)
    this.checked = item
    return (
      'Ollama · 本机已安装 ' +
      item.name +
      (item.digest ? ' · ' + item.digest.slice(0, 12) : '') +
      (item.tools ? ' · 支持工具' : '')
    )
  }
  async run(job: Job, signal: AbortSignal) {
    const checked = this.checked
    this.checked = undefined
    signal.throwIfAborted()
    const { name: model, tools: supportsTools } = checked ?? (await this.installed(signal))
    const coordination = job.coordination ?? job.participation ?? job.group
    const actions = supportsTools ? leadActions(coordination, job.projectChats,job.resources) : []
    const tools = actions.length
      ? actions.map(({ name, description, input }) => ({
          type: 'function',
          function: { name, description, parameters: input.toJSONSchema() },
        }))
      : undefined
    job.onNative?.({ state: 'inProgress' })
    const step = stepsFor(job)
    const reply = publicReply(job, publicNotes(step))
    const messages: object[] = [...(job.history ?? []), { role: 'user', content: reply.prompt }]
    let remaining = 8,
      result = ''
    while (true) {
      const response = await post('chat', { model, stream: true, messages, tools }, signal)
      const { content, calls, truncated } = await stream(response, { ...job, onText: reply.push }, messages.length)
      if (truncated) {
        job.onNative?.({ state: 'failed' })
        throw new Error('Ollama 回复达到长度上限，请缩小任务或调高模型输出上限')
      }
      result += content
      if (!tools || !calls.length) {
        job.onNative?.({ state: 'completed' })
        return reply.finish(result)
      }
      reply.boundary()
      remaining -= calls.length
      if (remaining < 0) throw new Error('Ollama 本轮协调调用已达上限')
      messages.push({ role: 'assistant', content, tool_calls: calls })
      for (const call of calls) {
        signal.throwIfAborted()
        const action = actions.find((a) => a.name === call.function.name)
        if (!action) throw new Error('Ollama 请求的工具不可用')
        const id = String(messages.length)
        step({ id, name: action.name, state: 'running', input: call.function.arguments })
        const answer = await action.run(call.function.arguments).then(
          (value) => {
            step({ id, state: 'done', output: value })
            return value
          },
          (error) => {
            step({ id, state: 'failed' })
            signal.throwIfAborted()
            return action.failure(error)
          },
        )
        messages.push({ role: 'tool', tool_name: action.name, content: answer })
      }
    }
  }
}
