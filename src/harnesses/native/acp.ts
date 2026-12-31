import { requests, type Protocol, type Frame } from './stdio.ts'
import { choices, effortOption, modelOption, modeChoices, modeOption } from './models.ts'
import { permissionLabel } from '../shared/lead-tools.ts'
import { prompts } from './prompts.ts'
import { formInput } from './elicitation.ts'
import { reportUsage } from '../shared/usage.ts'
import { publicNotes, publicReply } from '../shared/notes.ts'
import { publicText, stepsFor } from '../shared/steps.ts'
import type { StepUpdate } from '../../app/ports.ts'
import { approvalProvider, checkApproval, collaborationAction, type Member } from '../../app/public.ts'

// Turbo is an agy process preset. ACP still reports the execution mode
// "default" with this flag. Never turn a generic ACP option into a CLI flag.
export function acpArgs(member: Member, approval?: string) {
  const args = member.args ?? []
  const provider = approvalProvider(member)
  if (!approval || provider === 'acp') return args
  checkApproval(provider, approval)
  // Grok applies its managed-policy checks to the CLI permission mode. Leave
  // session _meta alone so it cannot override the program's decision.
  if (provider === 'grok') return ['--permission-mode', approval, ...args]
  if (provider !== 'agy') return args
  const base = args.filter(arg => !/^--?(sandbox|dangerously-skip-permissions)(?:=|$)/.test(arg))
  return [...base, approval === 'turbo' ? '--dangerously-skip-permissions' : '--sandbox']
}

function wimTool(title: unknown) {
  if (typeof title !== 'string' || !title.startsWith('MCP Tool ')) return
  const name = title.slice(9)
  if (collaborationAction(name)) return name
}

// Antigravity wraps MCP calls, with Arguments as an object or JSON string.
// Unwrap only the named tool, then let the group validate its public fields.
function toolInput(name: string | undefined, input: unknown): unknown {
  if (!name || !input || typeof input !== 'object') return input
  const wrapped = input as Frame
  if (wrapped.ToolName !== name || !('Arguments' in wrapped)) return input
  const args = wrapped.Arguments
  if (typeof args !== 'string') return args
  if (args.length > 65536) return
  try { return JSON.parse(args) } catch { return }
}

const kinds: Record<string, StepUpdate['kind']> = {
  read: 'read',
  edit: 'edit',
  delete: 'delete',
  move: 'move',
  search: 'search',
  execute: 'command',
  fetch: 'fetch',
  other: 'tool',
}

const activity: Record<string, string> = {
  read: '正在读取文件',
  edit: '正在编辑文件',
  delete: '正在删除文件',
  move: '正在移动文件',
  search: '正在查找',
  execute: '正在运行命令',
  fetch: '正在获取内容',
  think: '正在思考',
}

// agy exposes these exact text blocks in its native /thinking transcript.
// Other ACP servers can use the same event for private data. Only accept the
// known native shape. Extra annotations or metadata require an explicit summary.
function thoughtNote(update: Frame, nativeThinking: boolean) {
  const content = update.content
  const audience = content?.annotations?.audience
  const visible = Array.isArray(audience) && audience.includes('user')
  if (audience !== undefined && !visible) return
  const summary = content?.summary ?? update.summary ??
    (visible && content?.type === 'text' ? content.text : undefined)
  if (typeof summary === 'string' && summary) return { kind: 'summary', text: summary } as const
  if (nativeThinking && content?.type === 'text' && typeof content.text === 'string' &&
      content.text && Object.keys(content).every(key => key === 'type' || key === 'text') &&
      Object.keys(update).every(key => ['sessionUpdate', 'messageId', 'content'].includes(key)))
    return { kind: 'thinking', text: content.text } as const
}

export const acp: Protocol = (wire, member, job) => {
  const provider = approvalProvider(member)
  const antigravity = provider === 'agy'
  const selectedMode = provider==='grok' || (antigravity && job?.approval === 'turbo')
    ? undefined : job?.approval
  const rpc = (frame: Frame) => wire.send({ jsonrpc: '2.0', ...frame })
  const { request, received } = requests(rpc)
  const resume = job?.sessionId
  let sessionId: string | undefined
  let model: string | undefined
  let restore: 'session/resume' | 'session/load' | undefined
  let streaming = false
  let promptId: number | string = 4
  const followUps: string[] = []
  let info = ''
  let answer = ''
  let currentPlan = ''
  let planNumber = 0
  let advertised: Frame | undefined
  let modelConfig: Frame | undefined
  let thoughtConfig: Frame | undefined
  let modeConfig: Frame | undefined
  const step = stepsFor(job)
  const notes = publicNotes(step)
  const reply = publicReply(job, notes)
  let nativeThinking = antigravity && !!wire.attached?.nativeThinking
  let currentNote: { id: string; kind: 'summary' | 'thinking'; messageId?: string } | undefined
  let noteNumber = 0
  function endNote() {
    if (!currentNote) return
    notes.finish(currentNote.id)
    currentNote = undefined
  }
  // ACP may supply arguments only on the earlier tool update.
  const pendingInput = new Map<string, unknown>()
  const questions = prompts(job)
  // An AGY invoke_subagent completion acknowledges a launch,
  // not the final result. Never open another agent's private history files.
  const tools = new Map<string, { launch: boolean; finished: boolean; kind?: string }>()
  function track(update: Frame) {
    const id = update.toolCallId
    if (!id) return
    const previous = tools.get(id) ?? { launch: false, finished: false }
    if (typeof update.kind === 'string' && previous.kind !== 'think') previous.kind = update.kind
    if (
      update.name === 'invoke_subagent' ||
      /^(?:Run )?invoke_subagent\b/i.test(update.title ?? '') ||
      update.rawInput?.run_in_background === true
    )
      previous.launch = true
    if (update.status === 'failed') previous.launch = false
    if (['completed', 'failed', 'cancelled'].includes(update.status)) previous.finished = true
    if (previous.finished) {
      pendingInput.delete(id)
      questions.withdraw(id)
    }
    else if (job?.tools && update.rawInput !== undefined) pendingInput.set(id, update.rawInput)
    tools.set(id, previous)
    return previous.kind
  }
  function prompt(name?: string) {
    model = name
    if (model) job?.onModel?.(model)
    wire.ready()
    streaming = true
    job?.onNative?.({ sessionId, state: 'inProgress' })
    // AGY's sandboxed terminal cannot start a second macOS sandbox. Keep
    // the selected approval mode and use its in-process file tools instead.
    const text = antigravity && job?.readOnly && job.publicActivity &&
      process.platform === 'darwin' && job.approval !== 'turbo'
      ? '本轮只读。如需查看项目，请用 read_file、目录浏览和内置搜索工具。终端沙箱不可嵌套，请勿调用 run_command。\n\n' + reply.prompt
      : reply.prompt
    request(promptId, 'session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  }
  function configured(result: Frame, step: number) {
    modelConfig = modelOption(result) ?? modelConfig
    thoughtConfig = effortOption(result) ?? thoughtConfig
    const approval = selectedMode
    if (approval && step < 9) modeConfig = modeOption(result, antigravity) ?? modeConfig
    if (step === 2) advertised = result.models
    const selected = member.model
    const effort = job?.effort
    if (step === 2 && selected && modelConfig?.currentValue !== selected) {
      const choicesForModel = choices(modelConfig)
      if (!modelConfig?.id || (choicesForModel.length && !choicesForModel.some(o=>o.value===selected)))
        return wire.fail('所选模型已不可用，请更新角色配置')
      return request(3, 'session/set_config_option', {
        sessionId, configId: modelConfig.id, value: selected,
      })
    }
    if (selected && selected !== modelConfig?.currentValue)
      return wire.fail('程序未采用所选模型，消息未发送')
    if (effort && effort !== thoughtConfig?.currentValue) {
      if (
        step >= 8 ||
        !thoughtConfig?.id ||
        !choices(thoughtConfig).some((o) => o.value === effort)
      )
        return wire.fail('所选模型不支持这个思考强度，消息未发送')
      return request(8, 'session/set_config_option', {
        sessionId,
        configId: thoughtConfig.id,
        value: effort,
      })
    }
    if (approval && step === 9) {
      if (modeOption(result,antigravity,modeConfig?.id)?.currentValue !== approval)
        return wire.fail('ACP 未采用所选审批方式，消息未发送')
    } else if (approval) {
      if (!modeConfig?.id || !modeChoices(modeConfig).some(o => o.id === approval))
        return wire.fail('会话不支持所选审批方式，消息未发送')
      if (modeConfig.currentValue !== approval)
        return request(9, 'session/set_config_option', {
          sessionId, configId: modeConfig.id, value: approval,
        })
    }
    const active = !selected && !effort && advertised?.currentModelId
    const confirmed = modelConfig?.currentValue ?? selected
    const combined =
      confirmed && thoughtConfig?.currentValue && confirmed + '-' + thoughtConfig.currentValue
    const name =
      advertised?.availableModels?.find(
        (m: Frame) => m.modelId === (active || combined || confirmed),
      )?.name ||
      active ||
      choices(modelConfig).find((o) => o.value === confirmed)?.name ||
      confirmed
    prompt(typeof name === 'string' ? name : undefined)
  }
  if (wire.attached) {
    sessionId = wire.attached.sessionId
    prompt(wire.attached.model)
  } else request(1, 'initialize', {
    protocolVersion: 1,
    clientInfo: { name: 'wim', version: '0.3.0' },
    clientCapabilities: job?.onUserInput ? { elicitation: { form: {} } } : {},
  })
  return {
    cancel() {
      if (!streaming) return
      questions.cancelAll()
      followUps.length = 0
      rpc({ method: 'session/cancel', params: { sessionId } })
      return ({ id, method, result }) => {
        if (method || id !== promptId || result?.stopReason !== 'cancelled') return false
        job?.onNative?.({ state: 'interrupted' })
        return true
      }
    },
    receive({ id, method, params, error, result }) {
      if (method && id != null) {
        if (method === 'elicitation/create') {
          const item = params?.toolCallId
          const invalid = () => rpc({ id, error: { code: -32602, message: 'Unsupported form' } })
          if (!job?.onUserInput || !streaming || params?.mode !== 'form' ||
              params.sessionId !== sessionId || params.requestId != null || params.url != null ||
              (item != null && (typeof item !== 'string' || !item))) return invalid()
          if (followUps.length || tools.get(item)?.finished) return rpc({ id, result: { action: 'cancel' } })
          const form = formInput(params.message, params.requestedSchema)
          if (!form) return invalid()
          questions.input(id, item, form.prompt, reply => {
            if (reply.kind === 'text') followUps.push(reply.text)
            rpc({ id, result: form.result(reply) })
          })
          return
        }
        if (method === 'session/request_permission') {
          const cancel = () => rpc({ id, result: { outcome: { outcome: 'cancelled' } } })
          if (!job || !streaming || !job.onPermission || params.sessionId !== sessionId)
            return cancel()
          const once = params.options?.find((option: Frame) => option.kind === 'allow_once')
          const reject = params.options?.find((option: Frame) => option.kind === 'reject_once')
          const title = params.toolCall?.title
          const item = params.toolCall?.toolCallId
          if (tools.get(item)?.finished) return cancel()
          if (!once?.optionId || typeof title !== 'string' || !title.trim()) return cancel()
          const name = wimTool(title)
          const detail = name
            ? permissionLabel(job.tools, name,
                toolInput(name, params.toolCall.rawInput ?? pendingInput.get(item)))
            : title
          questions.present(id,item,detail,(allowed) => {
            const optionId = allowed ? once.optionId : reject?.optionId
            if (!optionId) return cancel()
            rpc({ id, result: { outcome: { outcome: 'selected', optionId } } })
          }, cancel)
          return
        }
        return rpc({ id, error: { code: -32601, message: 'Unsupported request' } })
      }
      if (method === '$/cancel_request') return questions.cancel(params?.requestId)
      if (method === 'session/update') {
        const update = params.update
        // session/load can replay the entire session. Do not append old answers.
        if (!streaming || params.sessionId !== sessionId) return
        if (update.sessionUpdate === 'agent_thought_chunk') {
          job?.onActivity?.('正在思考')
          if (!job?.publicActivity) return
          const note = thoughtNote(update, nativeThinking)
          if (!note) return
          const { messageId } = update
          if (currentNote && (currentNote.kind !== note.kind ||
              (messageId && currentNote.messageId !== messageId))) endNote()
          currentNote ??= { id: note.kind + ':' + ++noteNumber, kind: note.kind, messageId }
          return notes.push(currentNote.id, note.text, note.kind)
        }
        if (['agent_message_chunk', 'plan', 'tool_call', 'tool_call_update'].includes(update.sessionUpdate))
          endNote()
        if (update.sessionUpdate === 'plan' && Array.isArray(update.entries)) {
          const current = update.entries.find((entry: Frame) => entry?.status === 'in_progress')
          const note = typeof current?.content === 'string' ? current.content.trim() : ''
          if (note && note !== currentPlan)
            step({ id: 'plan-' + ++planNumber, kind: 'update', state: 'done', message: note })
          currentPlan = note
          return
        }
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          const kind = track(update)
          if (kind === 'think') {
            if (update.status !== 'completed' && update.status !== 'failed')
              job?.onActivity?.('正在思考')
            return
          }
          reply.boundary()
          const files = Array.isArray(update.locations)
            ? update.locations.map((v: Frame) => v?.path)
            : []
          if (Array.isArray(update.content))
            for (const part of update.content) if (part?.type === 'diff') files.push(part.path)
          const raw = update.rawOutput
          const input = update.rawInput ?? update.args
          const action = wimTool(update.title)
          const edits = Array.isArray(update.content)
            ? update.content.filter((part: Frame) => part?.type === 'diff')
              .map(({path, oldText, newText}: Frame) => ({path, oldText, newText}))
            : []
          const output = typeof raw === 'string'
            ? raw
            : [raw?.stdout, raw?.stderr].filter((v) => typeof v === 'string' && v).join('\n')
          const body = output || raw?.Output || raw?.output || raw?.content ||
            (Array.isArray(update.content)
              ? update.content.map((part: Frame) => part?.type === 'content' ? part.content : part)
              : raw?.error?.message)
          const content = publicText(body)
          // ACP completion acknowledges the tool call. The process may have
          // failed and the provider can interleave warnings before its output.
          const terminal = kind === 'execute' && typeof raw?.stdout !== 'string' &&
            typeof raw?.stderr !== 'string' &&
            /^Command exited with code (-?\d+)\.(?:$|\r?\n(?:\r?\n)?(?:Command output:\r?\n)?)/.exec(content)
          const exitCode = raw?.exitCode ?? raw?.ExitCode ?? raw?.exit_code ?? (terminal ? Number(terminal[1]) : undefined)
          const structured = raw?.structuredContent ??
            (raw && typeof raw === 'object' && !content ? raw : edits.length ? edits : undefined)
          const progress = update.progress?.message ?? update.progressMessage ?? input?.toolSummary
          const title = typeof update.title === 'string' ? update.title : ''
          step({
            id: update.toolCallId,
            name: action ?? update.name ?? (/^MCP Tool [\w.-]+$/.test(title) ? title.slice(9) : undefined),
            kind: Object.hasOwn(kinds, update.kind) ? kinds[update.kind] :
              update.sessionUpdate === 'tool_call' ? 'tool' : undefined,
            files,
            input: toolInput(action, input),
            structured,
            message: typeof progress === 'string' ? progress : undefined,
            durationMs: update.durationMs ?? raw?.durationMs ?? raw?.duration_ms,
            state:
              update.status === 'completed'
                ? 'done'
                : update.status === 'failed'
                  ? 'failed'
                  : update.status === 'cancelled' ? 'stopped' : 'running',
            exitCode,
            output:terminal ? content.slice(terminal[0].length) : content,
          })
          job?.onActivity?.(
            update.status === 'completed' || update.status === 'failed'
              ? '正在整理结果'
              : Object.hasOwn(activity, update.kind)
                ? activity[update.kind]!
                : '正在使用工具',
          )
        }
        if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
          answer += update.content.text
          job?.onActivity?.('正在回复')
          reply.push(update.content.text)
        }
        return
      }
      if (!received(id)) return
      if (id === promptId) {
        streaming = false
        questions.close()
      }
      if (error && id===2 && resume) job?.onResumeRejected?.()
      if (error)
        return wire.fail(
          error.code === -32000
            ? '请先在终端登录该 ACP 程序'
            : 'ACP 请求失败（' + error.code + '），请检查模型和会话',
        )
      if (id === 1) {
        if (result.protocolVersion !== 1) return wire.fail('需要 ACP v1')
        nativeThinking = antigravity && result.agentInfo?.name === 'Antigravity ACP Server'
        const capabilities = result.agentCapabilities
        if (capabilities?.sessionCapabilities?.resume) restore = 'session/resume'
        else if (capabilities?.loadSession === true) restore = 'session/load'
        if (!job) {
          info = [
            result.agentInfo?.name,
            result.agentInfo?.version,
            'ACP v1',
            restore ? '可继续上次聊天' : '每次单独处理',
          ]
            .filter(Boolean)
            .join(' · ')
          // Providers with an auth handshake can require login even after a
          // successful initialize. Only open a probe session if it can be closed.
          const canCheck =
            result.authMethods?.length && result.agentCapabilities?.sessionCapabilities?.close
          if (!canCheck) return wire.finish(info)
          return request(6, 'session/new', { cwd: wire.cwd, mcpServers: [] })
        }
        if (resume && !restore) { job.onResumeRejected?.(); return wire.fail('当前 ACP 程序不再支持会话续接') }
        request(2, resume && restore ? restore : 'session/new', {
          sessionId: resume || undefined,
          cwd: job.cwd,
          mcpServers: job.mcp ? [{ name: 'wim', ...job.mcp, env: [] }] : [],
        })
      } else if (id === 6 && !job) {
        if (!result.sessionId) return wire.fail('ACP 未创建探测会话')
        request(7, 'session/close', { sessionId: result.sessionId })
      } else if (id === 7 && !job) {
        wire.finish(info)
      } else if (id === 2 && job) {
        if (resume && result.sessionId !== undefined && resume !== result.sessionId)
          return wire.fail('ACP 未恢复指定会话，消息未发送')
        sessionId = resume || result.sessionId
        if (!sessionId) return wire.fail('ACP 缺少会话标识')
        if (restore) job.onSession?.(sessionId)
        configured(result, 2)
      } else if (id === 3 || id === 8 || id === 9) {
        configured(result, id)
      } else if (id === promptId) {
        endNote()
        pendingInput.clear()
        if (
          result.stopReason === 'end_turn' &&
          Array.from(tools.values()).some((t) => t.launch || !t.finished)
        ) {
          job?.onNative?.({ state: 'unconfirmed' })
          return wire.fail('ACP 回合已结束，但缺少工具或子任务最终状态，请在原程序核对。')
        }
        // ACP serializes prompts even on clients without session/resume.
        // Release the form first, then append on this same live connection.
        if (followUps.length && ['end_turn', 'cancelled'].includes(result.stopReason)) {
          const prompt = followUps.splice(0).map(text => ({ type: 'text', text }))
          tools.clear()
          streaming = true
          promptId = crypto.randomUUID()
          if (answer) { answer += '\n\n'; reply.push('\n\n') }
          return request(promptId, 'session/prompt', { sessionId, prompt })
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
        reportUsage(job, 'turn', result.usage?.inputTokens, result.usage?.cachedReadTokens, result.usage)
        wire.finish(reply.finish(answer), sessionId ? { sessionId, model, nativeThinking } : undefined)
      }
    },
  }
}
