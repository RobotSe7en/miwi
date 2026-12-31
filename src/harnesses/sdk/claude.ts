import { z } from 'zod'
import { leadActions, permissionLabel } from '../shared/lead-tools.ts'
import { publicNotes } from '../shared/notes.ts'
import { stepsFor } from '../shared/steps.ts'
import type { Job } from '../../app/ports.ts'
import { validApproval } from '../../app/public.ts'

export class ClaudeSessionError extends Error {}

const claudeQuestions = z.array(z.object({
  question: z.string().min(1),
  header: z.string().optional(),
  options: z.array(z.object({
    label: z.string().min(1),
    description: z.string().optional(),
  })).min(2).max(4),
  multiSelect: z.boolean().optional(),
})).min(1).max(4)
  // Claude keys answers by the full question, so duplicates cannot be answered separately.
  .refine(items => new Set(items.map(q => q.question)).size === items.length)

export async function claude(
  path: string,
  home: string | undefined,
  model: string | undefined,
  env: NodeJS.ProcessEnv,
  job: Job,
  signal: AbortSignal,
) {
  const approval = job.approval || undefined
  if (approval !== undefined && !validApproval('claude', approval))
    throw new ClaudeSessionError('Claude 不支持所选审批方式')
  const { createSdkMcpServer, query, tool } = await import('@anthropic-ai/claude-agent-sdk/core')
  signal.throwIfAborted()
  const step = stepsFor(job)
  const notes = publicNotes(step)
  const summaries = new Map<number, string>()
  let blockNumber = 0
  // Ask for display summaries without changing the model's thinking budget.
  const summarized = job.publicActivity && !/claude-3[-.]/i.test(model ?? '')
  const inputs = new Map<number, { id: string; json: string }>()
  const { effort } = job
  if (
    effort !== undefined &&
    effort !== 'low' &&
    effort !== 'medium' &&
    effort !== 'high' &&
    effort !== 'xhigh' &&
    effort !== 'max'
  )
    throw Error('Claude 不支持该思考强度')
  const actions = leadActions(job.tools)
  const readTools = ['Read', 'Grep', 'Glob']
  if (job.onUserInput) readTools.push('AskUserQuestion')
  const servers = actions.length
    ? {
        wim: createSdkMcpServer({
          name: 'wim',
          tools: actions.map((action) =>
            tool(
              action.name,
              action.description,
              action.input.shape,
              async (args) => {
                signal.throwIfAborted()
                const text = await action.run(args)
                return { content: [{ type: 'text', text }] }
              },
              { alwaysLoad: true },
            ),
          ),
        }),
      }
    : undefined
  const abortController = new AbortController()
  const cancel = () => abortController.abort()
  let closed = false
  const stream = query({
    prompt: job.text,
    options: {
      pathToClaudeCodeExecutable: path,
      cwd: job.cwd,
      ...(job.readOnly && { tools: readTools, strictMcpConfig: true }),
      ...(!job.onUserInput && { disallowedTools: ['AskUserQuestion'] }),
      model,
      ...(effort && { effort }),
      ...(approval && { permissionMode: approval }),
      ...(approval === 'bypassPermissions' && { allowDangerouslySkipPermissions: true }),
      abortController,
      env: {
        ...env,
        CLAUDE_CONFIG_DIR: home,
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
        ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_AUTOUPDATER: '1',
      },
      resume: job.sessionId,
      persistSession: true,
      includePartialMessages: true,
      ...(summarized && { extraArgs: { 'thinking-display': 'summarized' } }),
      settingSources: ['user', 'project', 'local'] as ('user' | 'project' | 'local')[],
      canUseTool: async (name, input, context) => {
        if (name === 'AskUserQuestion') {
          const parsed = claudeQuestions.safeParse(input.questions)
          const expired = () => closed || signal.aborted || context?.signal?.aborted
          if (!job.onUserInput || context?.agentID || expired() || !parsed.success)
            return { behavior: 'deny' as const, message: '请改用正文提问' }
          const questions = parsed.data.map(({ multiSelect, ...q }, index) => ({
            ...q, id: String(index), multiple: !!multiSelect, allowText: true,
          }))
          const reply = await job.onUserInput({ questions, canSteer: questions.length > 1 }, context?.signal)
          if (!expired() && reply.kind === 'text')
            return { behavior: 'deny' as const, message: '用户改用正文回复：\n' + reply.text }
          if (expired() || reply.kind !== 'answers')
            return { behavior: 'deny' as const, message: '用户未答复' }
          const answers = Object.fromEntries(questions.map(q => [
            q.question, reply.answers[q.id]!.join(', '),
          ]))
          return { behavior: 'allow' as const, updatedInput: { questions: input.questions, answers } }
        }
        const wim = name.startsWith('mcp__wim__')
        if (job.readOnly && !wim && !readTools.includes(name))
          return { behavior: 'deny' as const, message: '本轮只读' }
        const detail = wim ? '' : [input.command, input.file_path, input.url, input.description]
          .filter((value) => typeof value === 'string')
          .join(' · ')
        const allowed = await job.onPermission?.(
          wim
            ? permissionLabel(job.tools, name.slice('mcp__wim__'.length), input)
            : 'Claude Code · ' + name + (detail ? '\n' + detail : ''),
        )
        return allowed
          ? { behavior: 'allow' as const, updatedInput: input }
          : { behavior: 'deny' as const, message: '未授权' }
      },
      mcpServers: servers,
    },
  })
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for await (const message of stream) {
      signal.throwIfAborted()
      if ('parent_tool_use_id' in message && message.parent_tool_use_id) continue
      if (message.type === 'tool_use_summary' && job.publicActivity)
        notes.finish('tools:' + message.uuid, message.summary, 'update')
      if (message.type === 'system' && message.subtype === 'thinking_tokens')
        job.onActivity?.('正在思考')
      if (message.type === 'tool_progress')
        step({
          id: message.tool_use_id,
          name: message.tool_name,
          state: 'running',
          durationMs: message.elapsed_time_seconds * 1000,
          message: message.description,
        })
      if (message.type === 'system' && message.subtype === 'init') {
        if (approval && message.permissionMode !== approval) {
          cancel()
          job.onNative?.({ state: 'failed' })
          throw new ClaudeSessionError('Claude 未采用所选审批方式，本轮已中止')
        }
        if (!message.session_id || (job.sessionId && message.session_id !== job.sessionId)) {
          cancel()
          job.onNative?.({ state: 'unconfirmed' })
          throw new ClaudeSessionError('Claude 未恢复指定会话，本轮已中止，请核对执行情况')
        }
        job.onNative?.({ sessionId: message.session_id, state: 'inProgress' })
        if (message.model) job.onModel?.(message.model)
        job.onSession?.(message.session_id)
      }
      if (message.type === 'assistant' || message.type === 'user') {
        const content = message.message.content
        if (Array.isArray(content))
          for (const block of content) {
            if (block.type === 'tool_use')
              step({ id: block.id, name: block.name, input: block.input, state: 'running' })
            if (block.type === 'tool_result')
              step({
                id: block.tool_use_id,
                state: block.is_error ? 'failed' : 'done',
                output: block.content,
              })
          }
      }
      if (message.type === 'stream_event') {
        const event = message.event
        if (event.type === 'content_block_start') {
          const block = event.content_block
          if (summarized && block.type === 'thinking') {
            const id = 'summary:' + ++blockNumber
            summaries.set(event.index, id)
            notes.push(id, block.thinking)
          }
          if (block.type === 'tool_use') {
            inputs.set(event.index, { id: block.id, json: '' })
            step({ id: block.id, name: block.name, input: block.input, state: 'running' })
          }
        }
        if (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta') {
          const id = summaries.get(event.index)
          if (id) notes.push(id, event.delta.thinking)
        }
        if (event.type === 'content_block_stop') {
          inputs.delete(event.index)
          const id = summaries.get(event.index)
          if (id) notes.finish(id)
          summaries.delete(event.index)
        }
        if (event.type === 'content_block_delta' && event.delta.type === 'input_json_delta') {
          const pending = inputs.get(event.index)
          if (!pending) continue
          pending.json += event.delta.partial_json
          if (pending.json.length > 65536) inputs.delete(event.index)
          else if (pending.json.trimEnd().endsWith('}')) {
            let input: unknown
            try {
              input = JSON.parse(pending.json)
            } catch {
              continue // A nested object may have closed before its parent.
            }
            inputs.delete(event.index)
            step({ id: pending.id, input, state: 'running' })
          }
        }
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta')
          job.onText?.(event.delta.text)
      }
      if (message.type === 'result') {
        notes.flush()
        const failed =
          message.subtype !== 'success' || message.is_error || message.stop_reason === 'max_tokens'
        job.onNative?.({ state: failed ? 'failed' : 'completed' })
        if (failed) throw new Error('Claude 请求失败，请核对 API Key、模型与账号额度')
        return message.result
      }
    }
    throw new Error('Claude 提前退出，未收到最终结果')
  } finally {
    closed = true
    signal.removeEventListener('abort', cancel)
    stream.close()
  }
}
