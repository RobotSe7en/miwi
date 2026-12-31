import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import type { CopilotSession, SessionOptionsBase } from '@microsoft/copilot-sdk'
import { leadActions } from '../shared/lead-tools.ts'
import { publicNotes } from '../shared/notes.ts'
import { stepsFor } from '../shared/steps.ts'
import type { Job } from '../../app/ports.ts'
import { validApproval } from '../../app/public.ts'

export class CopilotSessionError extends Error {}

export async function copilot(
  path: string,
  home: string | undefined,
  model: string | undefined,
  env: NodeJS.ProcessEnv,
  profile: { account?: string },
  job?: Job,
  signal?: AbortSignal,
) {
  const expected = profile.account
  profile.account = undefined
  const mode = job?.approval
  if (mode !== undefined && !validApproval('copilot',mode))
    throw new CopilotSessionError('此程序不支持所选审批方式')
  const { CopilotClient, RuntimeConnection, acceptAssistedApproval, createAttributedResult } =
    await import('@microsoft/copilot-sdk')
  signal?.throwIfAborted()
  // Keep native CLI authentication. An explicit path selects spawned stdio,
  // with the SDK's --no-auto-update flag, instead of the optional FFI runtime.
  const client = new CopilotClient({
    mode: 'coding-agent',
    observability: { logLevel: 'none' },
    runtime: RuntimeConnection.forSpawnedStdio({
      path,
      baseDirectory: home,
      workingDirectory: job?.cwd ?? tmpdir(),
      env: { ...env, COPILOT_TELEMETRY_DISABLED: 'true' },
    }),
  })
  let session: CopilotSession | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<string, AbortController>()
  const cancel = () => {
    void (session?.abort() ?? client.forceStop()).catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    await client.start()
    const auth = await client.getAuthStatus()
    if (!auth.isAuthenticated) throw new Error('请先在官方 Copilot CLI 登录')
    // Inspection and delivery start different CLI processes. Compare their
    // reported identity in memory before opening any conversation.
    const account = auth.login && [auth.host, auth.login].join('/')
    if (!job) {
      profile.account = account
      const identity = account
        ? ' · 账号 ' + createHash('sha256').update(account).digest('hex').slice(0, 16)
        : ''
      return 'Copilot SDK · 已连接且已登录，未向模型发送消息' + identity
    }
    if (expected && expected !== account) throw new Error('Copilot 账号已变化，消息未发送')
    signal?.throwIfAborted()
    const step = stepsFor(job)
    const notes = publicNotes(step)
    const inputs = new Map<string, { name?: string; json: string }>()
    let response = 0
    const actions = leadActions(job.tools)
    const { onUserInput } = job
    // sendAndWait's own timeout includes time spent waiting for a person and cannot be paused.
    let failRun: (error: CopilotSessionError) => void
    const failed = new Promise<never>((_, reject) => { failRun = reject })
    const startTimer = () => {
      timer = setTimeout(() => failRun(new CopilotSessionError('Copilot 等待回复超时')), 300_000)
    }
    const options: SessionOptionsBase = {
      model,
      ...(job.effort && { reasoningEffort: job.effort }),
      ...(job.publicActivity && { reasoningSummary: 'detailed' as const }),
      workingDirectory: job.cwd,
      interaction: onUserInput ? {
        async onUserInputRequest({ question, choices, allowFreeform, requestId = '' }, invocation) {
          if (!session || invocation.sessionId !== session.sessionId || pending.has(requestId))
            throw Error('提问已失效')
          signal?.throwIfAborted()
          const options = choices?.map(label => ({ label }))
          const controller = new AbortController()
          const revoked = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
          pending.set(requestId, controller)
          clearTimeout(timer)
          const reply = await onUserInput({
            canSteer: allowFreeform === false,
            questions: [{ id: '0', question, options, allowText: allowFreeform !== false }],
          }, revoked).finally(() => {
            if (pending.delete(requestId) && !pending.size) startTimer()
          })
          revoked.throwIfAborted()
          if (reply.kind === 'text') {
            const sent = await session.send({ mode: 'immediate', prompt: reply.text }).catch(() => undefined)
            if (!sent) {
              const error = new CopilotSessionError('Copilot 未确认本回合的追加消息，请核对执行情况')
              failRun(error)
              throw error
            }
            // This SDK has no cancel result. End the prompt without inventing a selection.
            throw Error('用户已通过会话正文回复')
          }
          const answer = reply.kind === 'answers' && reply.answers['0']?.[0]
          if (!answer) throw Error('用户未答复')
          return createAttributedResult(
            { answer, wasFreeform: !choices?.includes(answer) },
            { source: 'human_response', responseCapability: 'interactive', surface: 'sdk', outcome: 'prompted_user' },
          )
        },
      } : undefined,
      tools: {
        ...(job.readOnly && {
          availableTools: [
            'builtin:view', 'builtin:grep', 'builtin:glob',
            ...(onUserInput ? ['builtin:ask_user'] : []),
            ...actions.map(action => 'custom:' + action.name),
          ],
        }),
        definitions: actions.map((action) => ({
          name: action.name,
          description: action.description,
          parameters: action.input,
          defer: 'never',
          skipPermission: false,
          handler: (args, call) => {
            signal?.throwIfAborted()
            call?.signal?.throwIfAborted()
            if (call?.agentId) throw Error('仅主会话可委托成员')
            return action.run(args)
          },
        })),
      },
      events: {
        streaming: true,
        onEvent(event) {
          if (signal?.aborted || event.agentId) return
          if (event.type === 'user_input.completed') pending.get(event.data.requestId)?.abort()
          if (
            (event.type === 'assistant.message' || event.type === 'assistant.usage') &&
            event.data.model
          )
            job.onModel?.(event.data.model)
          if (event.type === 'assistant.turn_start') job.onNative?.({ turnId: event.data.turnId })
          if (job.publicActivity) {
            // Only timeline summaries, never opaque reasoning or replay blocks.
            if (event.type === 'assistant.reasoning_delta')
              notes.push('summary:' + event.data.reasoningId, event.data.deltaContent)
            if (event.type === 'assistant.reasoning')
              notes.finish('summary:' + event.data.reasoningId, event.data.content)
            if (event.type === 'assistant.message_start') response++
            if (event.type === 'assistant.server_tool_progress') {
              const {outputIndex,kind,status} = event.data
              step({ id:'hosted:' + response + ':' + outputIndex, name: kind,
                state: status === 'completed' ? 'done' : 'running', message: status })
            }
            if (event.type === 'assistant.tool_call_delta') {
              const { toolCallId: id, toolName, inputDelta } = event.data
              const before = inputs.get(id)
              const name = toolName ?? before?.name
              if (!before?.name && name) step({ id, name, state: 'running' })
              if ((before?.json.length ?? 0) < 65536) {
                const json = ((before?.json ?? '') + (inputDelta ?? '')).slice(0, 65536)
                inputs.set(id, { name, json })
                if (name && json.trimEnd().endsWith('}')) {
                  let input: unknown
                  try { input = JSON.parse(json) } catch { return }
                  step({ id, name, input, state: 'running' })
                }
              }
            }
          }
          if (event.type === 'tool.execution_start') {
            const data = event.data
            inputs.delete(data.toolCallId)
            step({
              id: data.toolCallId,
              name: data.mcpToolName || data.toolName,
              server: data.mcpServerName,
              command: data.shellToolInfo?.displayCommand,
              files: data.shellToolInfo?.possiblePaths,
              input: data.arguments,
              state: 'running',
            })
          }
          if (event.type === 'tool.shell_output')
            step({ id: event.data.toolCallId, state: 'running', outputDelta: event.data.text })
          if (event.type === 'tool.execution_progress')
            step({ id: event.data.toolCallId, state: 'running', message: event.data.progressMessage })
          if (event.type === 'tool.execution_complete') {
            const data = event.data
            step({
              id: data.toolCallId,
              state: data.success ? 'done' : 'failed',
              exitCode: data.shellExecution?.exitCode,
              output: data.result?.content || data.error?.message || data.result?.detailedContent,
              structured: data.result?.structuredContent,
              files: data.fileEdits?.map((edit) => edit.path),
            })
          }
          if (event.type === 'assistant.message_delta') job.onText?.(event.data.deltaContent)
        },
      },
      permissions: {
        ...(mode && {mode}),
        onRequest: async (request, invocation) => {
          if (job.readOnly && (request.kind === 'write' || request.kind === 'shell'))
            return { kind: 'denied-no-approval-rule-and-could-not-request-from-user' }
          if (mode === 'assisted' && invocation?.canAcceptAssistedApproval === true &&
              !invocation.requiresHumanApproval) return acceptAssistedApproval()
          const details = ['fullCommandText', 'fileName', 'path', 'url', 'toolName', 'intention']
            .map((key) => Reflect.get(request, key))
            .filter((value) => typeof value === 'string')
            .join(' · ')
          const allow =
            !!details && (await job.onPermission?.('Copilot · ' + request.kind + '\n' + details))
          return allow
            ? { kind: 'approved' }
            : { kind: 'denied-no-approval-rule-and-could-not-request-from-user' }
        },
      },
    }
    session = job.sessionId
      ? await client.resumeSession(job.sessionId, { ...options, continuePendingWork: false })
      : await client.createSession(options)
    signal?.throwIfAborted()
    if (mode && (!session.permissionModeResult?.success || session.permissionModeResult.mode !== mode))
      throw new CopilotSessionError('Copilot 未采用所选审批方式，消息未发送')
    if (!session.sessionId || (job.sessionId && session.sessionId !== job.sessionId))
      throw new CopilotSessionError('Copilot 未恢复指定会话，消息未发送')
    job.onNative?.({ sessionId: session.sessionId, state: 'inProgress' })
    job.onSession?.(session.sessionId)
    startTimer()
    const message = await Promise.race([session.sendAndWait({ prompt: job.text }, Infinity), failed])
    signal?.throwIfAborted()
    notes.flush()
    if (!message) throw new Error('Copilot 未返回最终消息')
    job.onNative?.({ state: 'completed' })
    return message.data.content
  } finally {
    session = undefined
    clearTimeout(timer)
    for (const controller of pending.values()) controller.abort()
    pending.clear()
    signal?.removeEventListener('abort', cancel)
    await client.stop()
  }
}
