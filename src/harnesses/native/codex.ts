import { lstatSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { requests, type Protocol, type Frame } from './stdio.ts'
import { prompts } from './prompts.ts'
import { accountHint } from './inspection.ts'
import { reportUsage } from '../shared/usage.ts'
import { publicNotes } from '../shared/notes.ts'
import { stepsFor } from '../shared/steps.ts'
import { leadActions, permissionLabel } from '../shared/lead-tools.ts'
import type { StepUpdate } from '../../app/ports.ts'
import { validApproval } from '../../app/public.ts'

const kinds: Record<string, StepUpdate['kind']> = {
  commandExecution: 'command',
  fileChange: 'edit',
  webSearch: 'search',
  mcpToolCall: 'tool',
  dynamicToolCall: 'tool',
  collabAgentToolCall: 'delegate',
  imageView: 'read',
  imageGeneration: 'tool',
  functionCallOutput: 'tool',
  sleep: 'tool',
}

const userQuestions = z.array(z.object({
  id: z.string().min(1),
  header: z.string().optional(),
  question: z.string().min(1),
  isSecret: z.literal(false).optional(),
  isOther: z.boolean().optional(),
  options: z.array(z.object({ label: z.string().min(1), description: z.string().optional() })).nullish(),
})).min(1).refine(qs => new Set(qs.map(q => q.id)).size === qs.length)

// A requestApproval frame alone does not identify the files being edited.
function targets(
  root: string,
  changes: { path: string; kind: { type: string; move_path?: string; movePath?: string } }[],
) {
  const names: string[] = []
  for (const { path, kind } of changes) {
    if (!['add', 'update', 'delete'].includes(kind.type) || kind.move_path || kind.movePath) return
    const name = relative(root, resolve(root, path))
    const parts = name.split(sep)
    if (!name || parts.includes('..') || parts.some((p) => p.toLowerCase() === '.git')) return
    let cursor = root
    for (const part of parts) {
      cursor = resolve(cursor, part)
      if (lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink()) return
    }
    names.push(name)
  }
  if (names.length) return names.join('、')
}

// Codex App Server uses JSON-RPC semantics without a jsonrpc field.
export const codex: Protocol = (wire, member, job) => {
  const resume = job?.sessionId
  const approval = job?.approval
  const full = approval === 'full_access'
  const policy = full ? { approvalPolicy: 'never' }
    : approval ? { approvalPolicy: 'on-request', approvalsReviewer: approval } : undefined
  // A reviewer by itself does not constrain a previously unrestricted thread.
  // Set both parts of the preset once, then keep the server's resolved roots
  // and network settings on turn/start.
  const sandbox = job?.readOnly ? 'read-only' : full ? 'danger-full-access' : 'workspace-write'
  const { request, received } = requests(wire.send)
  let threadId: string | undefined
  let model: string | undefined
  let turnId: string | undefined
  let version = ''
  let latest = ''
  let buffer = ''
  let streamingId: string | undefined
  const progress = new Set<string>()
  const step = stepsFor(job)
  const notes = publicNotes(step)
  let planNumber = 0
  let detailed = !!job?.publicActivity
  function reportTool(item: Frame, running: boolean) {
    const kind = Object.hasOwn(kinds, item.type) ? kinds[item.type] : undefined
    if (!kind) return
    const actions: Frame[] = Array.isArray(item.commandActions) ? item.commandActions : []
    const changes: Frame[] = Array.isArray(item.changes) ? item.changes : []
    const read = actions.length && actions.every(a => ['read', 'listFiles'].includes(a.type))
    const search = !item.command && actions.length && actions.every(a => a.type === 'search')
    const files = changes.length
      ? changes.flatMap(change => [change.path, change.kind?.move_path ?? change.kind?.movePath])
      : [item.path, item.savedPath, ...actions.map(a => a.path)]
    const error = typeof item.error === 'string' ? item.error : item.error?.message ?? item.failure?.message
    const outcome = ['declined', 'cancelled', 'interrupted'].includes(item.status)
      ? 'stopped' : item.status === 'failed' || item.success === false || item.error || item.failure
        ? 'failed' : 'done'
    let input = item.arguments
    let output = error
    let structured: unknown
    switch (item.type) {
      case 'commandExecution':
        input = { command: item.command, cwd: item.cwd }
        output = item.aggregatedOutput || error
        break
      case 'mcpToolCall':
        output = error || item.result?.content
        structured = item.result?.structuredContent
        break
      case 'dynamicToolCall':
        output = error || item.contentItems
        break
      case 'functionCallOutput':
        output = item.output
        break
      case 'fileChange':
        if (!running && item.status)
          structured = { status: item.status, files: changes.map(change => ({ path: change.path })) }
        if (changes.length) input = { changes: changes.map(change => ({
          path: change.path, action: change.kind?.type,
          destination_path: change.kind?.move_path ?? change.kind?.movePath, diff: change.diff,
        })) }
        break
      case 'webSearch':
        input = { query: item.query, action: item.action }
        structured = item.results
        break
      case 'imageView': input = {path:item.path}; break
      case 'imageGeneration':
        input = { revisedPrompt: item.revisedPrompt, transparentBackground: item.transparentBackground }
        if (item.savedPath) structured = { path: item.savedPath }
        break
      case 'sleep': input = { durationMs: item.durationMs }; break
    }
    step({
      id: item.id, kind: read ? 'read' : search ? 'search' : kind,
      name: item.tool ?? item.name ?? item.type, server: item.server ?? item.namespace,
      command: item.command, files, input, output, structured,
      state: running ? 'running' : outcome,
      durationMs: item.durationMs, exitCode: item.exitCode,
    })
  }
  const started = (id: string) => {
    if (!id || turnId || id === wire.attached?.lastTurnId) return
    turnId = id
    wire.ready()
    job?.onNative?.({ turnId: id })
  }
  const pendingFiles = new Map<string, { names?: string }>()
  const questions = prompts(job)
  const steering = new Map<string | number, { id: string; item: string }>()
  function requestInput(id: string | number, p: Frame) {
    if (steering.has(id)) return
    const answer = (answers: Record<string, string[]> = {}) => wire.send({
      id, result: { answers: Object.fromEntries(
        Object.entries(answers).map(([key, values]) => [key, { answers: values }]),
      ) },
    })
    if (!job?.onUserInput || !turnId || p?.threadId !== threadId || p.turnId !== turnId ||
        typeof p.itemId !== 'string' || !p.itemId) return answer()
    const parsed = userQuestions.safeParse(p.questions)
    if (!parsed.success) return answer()
    questions.input(id, p.itemId, {
      canSteer: true,
      questions: parsed.data.map(({ id, header, question, options, isOther }) => ({
        id, header, question, options: options ?? undefined, allowText: !options?.length || !!isOther,
      })),
    }, reply => {
      if (reply.kind !== 'text') return answer(reply.kind === 'answers' ? reply.answers : {})
      // Keep the tool pending until the new message reaches this exact turn.
      const requestId = crypto.randomUUID()
      steering.set(id, { id: requestId, item: p.itemId })
      wire.send({ id: requestId, method: 'turn/steer', params: {
        threadId, expectedTurnId: turnId, input: [{ type: 'text', text: reply.text, text_elements: [] }],
      } })
    })
  }
  function begin(id: string, name?: string) {
    if (!job || !id || (resume && id !== resume)) return wire.fail('Codex 未恢复指定会话')
    if (member.model && member.model !== name)
      return wire.fail('Codex 返回的模型与所选模型不符，消息未发送')
    threadId = id
    model = name
    job.onNative?.({ sessionId: id, state: 'inProgress' })
    job.onSession?.(id)
    if (model) job.onModel?.(model)
    startTurn()
  }
  function startTurn() {
    if (!job) return
    request(4, 'turn/start', {
      ...(detailed && { summary: 'detailed' }),
      ...policy, threadId, cwd: job.cwd,
      ...(job.effort && { effort: job.effort }),
      input: [{ type: 'text', text: job.text, text_elements: [] }],
    })
  }
  if (wire.attached) begin(wire.attached.sessionId, wire.attached.model)
  else request(1, 'initialize', { clientInfo: { name: 'wim', version: '0.3.0' } })
  return {
    cancel() {
      questions.close()
      steering.clear()
      if (!threadId) return
      const interrupt = () => request(5, 'turn/interrupt', { threadId, turnId })
      if (turnId) interrupt()
      return ({ id, method, result, params, error }) => {
        // A stop can arrive between turn/start and its acknowledgement.
        if (!turnId) {
          if (id === 4 && !method && error) {
            job?.onNative?.({ state: 'failed' })
            return true
          }
          if (id === 4 && !method) started(result?.turn?.id)
          if (method === 'turn/started' && params.threadId === threadId) started(params.turn?.id)
          if (turnId) interrupt()
          return false
        }
        if (
          method !== 'turn/completed' ||
          params.threadId !== threadId ||
          params.turn.id !== turnId
        )
          return false
        const state = params.turn.status
        if (!['interrupted', 'failed', 'completed'].includes(state)) return false
        job?.onNative?.({ state })
        return true
      }
    },
    receive({ method, id, error, params: p, result: r }) {
      if (method && id != null) {
        if (method === 'item/tool/requestUserInput') return requestInput(id, p)
        const decide = (allow: boolean) =>
          wire.send({ id, result: { decision: allow ? 'accept' : 'decline' } })
        if (method === 'item/commandExecution/requestApproval') {
          if (
            !job?.onPermission ||
            !p.command ||
            !turnId ||
            p.threadId !== threadId ||
            p.turnId !== turnId
          )
            return decide(false)
          const question = ['Codex 请求在沙箱外执行命令', p.command, p.cwd, p.reason]
            .filter(Boolean)
            .join('\n')
          questions.present(id,p.itemId,question,decide)
          return
        }
        if (method === 'mcpServer/elicitation/request') {
          const answer = (allow: boolean) => wire.send({
            id, result: allow ? { action: 'accept', content: {} } : { action: 'decline' },
          })
          const schema = p?.requestedSchema
          const meta = p?._meta
          // Only one-shot approvals for a locally mounted tool. Never handle
          // an external form, a URL or a request for credentials here.
          if (!job?.mcp || !job.onPermission || !turnId || p?.threadId !== threadId ||
            p.turnId !== turnId || p.serverName !== 'wim' || p.mode !== 'form' ||
            meta?.codex_approval_kind !== 'mcp_tool_call' || schema?.type !== 'object' ||
            !schema.properties || typeof schema.properties !== 'object' ||
            Array.isArray(schema.properties) || Object.keys(schema.properties).length ||
            Object.keys(schema).some(k => k !== 'type' && k !== 'properties')) return answer(false)
          const action = leadActions(job.tools).find(t => t.name === meta.tool_name)
          const input = action?.input.safeParse(meta.tool_params)
          if (!action || !input?.success) return answer(false)
          const label = permissionLabel(job.tools, action.name, input.data)
          questions.present(id,p.itemId,label,answer)
          return
        }
        // Never grant generic filesystem or network capabilities.
        if (method === 'item/permissions/requestApproval')
          return wire.send({ id, result: { permissions: {}, scope: 'turn' } })
        if (method === 'item/fileChange/requestApproval') {
          const patch = pendingFiles.get(p.itemId)
          if (
            !patch?.names ||
            !turnId ||
            !job?.onPermission ||
            p.grantRoot ||
            p.threadId !== threadId ||
            turnId !== p.turnId
          )
            return decide(false)
          // Replacing or completing an item invalidates the displayed prompt.
          questions.present(id,p.itemId,'允许 Codex 在本次工作区更改这些文件吗？ ' + patch.names,
            (allowed) => {
              if (pendingFiles.get(p.itemId) !== patch) return decide(false)
              pendingFiles.delete(p.itemId)
              decide(allowed)
            },
            () => decide(false),
          )
          return
        }
        return wire.send({ id, error: { code: -32601, message: 'Unsupported request' } })
      }
      if (!method && typeof id === 'string')
        for (const [requestId, steer] of steering) {
          if (steer.id !== id) continue
          steering.delete(requestId)
          if (error || r?.turnId !== turnId) {
            questions.close()
            steering.clear()
            return wire.fail('Codex 未确认本回合的追加消息，请核对执行情况')
          }
          return wire.send({ id: requestId, result: { answers: {} } })
        }
      if (!method && !received(id)) return
      // Retry only an explicit parameter rejection before any turn was started.
      if (error?.code === -32602 && id === 4 && !turnId && detailed && /summar/i.test(error.message)) {
        detailed = false
        return startTurn()
      }
      if (error && id === 3 && resume) job?.onResumeRejected?.()
      if (error && id === 4) job?.onNative?.({ state: 'failed' })
      if (error?.message?.includes('sandbox helper failed'))
        return wire.fail('当前系统无法启动 Codex 沙箱，尚未执行')
      if (error)
        return wire.fail('Codex 请求失败（' + error.code + '），请检查登录、模型和工作区权限')
      if (id === 1) {
        version = r.userAgent?.split(' ')[0].split('/').pop() || '未知版本'
        wire.send({ method: 'initialized', params: {} })
        return request(2, 'account/read', { refreshToken: false })
      } else if (id === 2) {
        if (!job)
          return wire.finish(
            'Codex ' + version + ' · App Server · ' + (r.account ? '已登录' : '未登录'),
          )
        const account = accountHint(r)
        if (!account) return wire.fail('请先在 Codex 登录')
        try {
          job.onIdentity?.(account)
        } catch {
          return wire.fail('Codex 登录账号已变更，请先核对账号')
        }
        if (approval && !validApproval('codex', approval))
          return wire.fail('Codex 不支持所选审批方式，消息未发送')
        return request(3, resume ? 'thread/resume' : 'thread/start', {
          ...policy,
          ...((policy || job.readOnly) && { sandbox }),
          ...(resume ? { threadId: resume, excludeTurns: true } : {}),
          cwd: job.cwd,
          model: member.model || undefined,
          ...((job.mcp || job.onUserInput) && { config: {
            ...(job.mcp && { mcp_servers: { wim: job.mcp } }),
            ...(job.onUserInput && { 'features.default_mode_request_user_input': true }),
          } }),
        })
      } else if (id === 3 && job) {
        if (job.readOnly && r.sandbox?.type!=='readOnly') return wire.fail('Codex 未采用只读工作区，未发送讨论请求')
        if (policy && (
          r.approvalPolicy !== policy.approvalPolicy ||
          r.sandbox?.type !== (job.readOnly?'readOnly':full ? 'dangerFullAccess' : 'workspaceWrite') ||
          (policy.approvalsReviewer !== undefined && r.approvalsReviewer !== policy.approvalsReviewer)
        )) return wire.fail('Codex 未采用所选审批方式，消息未发送')
        if (r.thread.status?.type === 'active') return wire.fail('Codex 会话仍在运行，消息未发送')
        begin(r.thread.id, r.model)
      } else if (id === 4) {
        const next = r?.turn?.id
        if (typeof next !== 'string' || !next || next === wire.attached?.lastTurnId ||
            (turnId && next !== turnId))
          return wire.fail('Codex 未确认本次回合编号，请核对执行情况')
        started(next)
      } else if (threadId && p?.threadId === threadId) {
        if (method === 'serverRequest/resolved') {
          if (p.turnId != null && p.turnId !== turnId) return
          steering.delete(p.requestId)
          questions.resolved(p.requestId)
          return
        }
        if (method === 'turn/started') started(p.turn.id)
        if (method === 'turn/completed' && turnId && p.turn.id === turnId) {
          questions.close()
          steering.clear()
          notes.flush()
          job?.onNative?.({ state: p.turn.status })
          if (p.turn.status !== 'completed')
            return wire.fail('Codex 未完成回合（' + p.turn.status + '）')
          return wire.finish(latest || buffer, { sessionId: threadId, model, lastTurnId: turnId })
        }
        if (!turnId || p.turnId !== turnId) return
        if (method === 'thread/tokenUsage/updated') {
          const last = p.tokenUsage?.last
          return reportUsage(job, 'last', last?.inputTokens, last?.cachedInputTokens)
        }
        if (method === 'item/commandExecution/outputDelta' || method === 'item/fileChange/outputDelta')
          return step({ id: p.itemId, state: 'running', outputDelta: p.delta })
        if (method === 'item/mcpToolCall/progress')
          return step({ id: p.itemId, state: 'running', message: p.message })
        // Summary deltas and finalized public summaries are the only reasoning inputs.
        if (method === 'item/reasoning/summaryTextDelta')
          return notes.push(p.itemId, p.delta, 'summary', p.summaryIndex)
        if (method === 'item/plan/delta') return notes.push(p.itemId, p.delta, 'update')
        if (method === 'turn/plan/updated' && Array.isArray(p.plan)) {
          const lines = p.plan.map((item: Frame) =>
            (item.status === 'completed' ? '✓ ' : item.status === 'inProgress' ? '→ ' : '· ') + item.step)
          return notes.finish('plan:' + ++planNumber, [p.explanation, ...lines].filter(Boolean).join('\n'), 'update')
        }
        if (method === 'item/started' || method === 'item/completed') {
          const item = p.item
          if (item.type === 'reasoning' && method === 'item/completed') {
            const final = Array.isArray(item.summary)
              ? item.summary.filter((part: unknown) => typeof part === 'string').join('\n')
              : undefined
            return notes.finish(item.id, final)
          }
          if (item.type === 'plan' && method === 'item/completed')
            return notes.finish(item.id, item.text, 'update')
          if (item.type === 'agentMessage' &&
              (item.phase === 'commentary' || progress.has(item.id))) {
            progress.add(item.id)
            if (method === 'item/completed') {
              if (streamingId === item.id && buffer) {
                buffer = ''
                job?.onText?.('', true)
              }
              notes.finish(item.id, item.text, 'update')
            }
            return
          }
          reportTool(item, method === 'item/started')
        }
        if (method === 'item/started') {
          const activity: Record<string, string> = {
            commandExecution: '正在运行命令',
            fileChange: '正在编辑文件',
            webSearch: '正在搜索',
            mcpToolCall: '正在使用工具',
            agentMessage: '正在回复',
            reasoning: '正在思考',
          }
          if (Object.hasOwn(activity, p.item.type)) job?.onActivity?.(activity[p.item.type]!)
        }
        if (job?.cwd && method === 'item/started' && p.item.type === 'fileChange')
          pendingFiles.set(p.item.id, { names: targets(job.cwd, p.item.changes) })
        if (job?.cwd && method === 'item/fileChange/patchUpdated') {
          questions.withdraw(p.itemId)
          if (job.publicActivity) reportTool({ type:'fileChange', id:p.itemId, changes:p.changes }, true)
          pendingFiles.set(p.itemId, { names: targets(job.cwd, p.changes) })
        }
        if (method === 'item/completed') {
          for (const [requestId, steer] of steering)
            if (steer.item === p.item.id) steering.delete(requestId)
          questions.withdraw(p.item.id)
          pendingFiles.delete(p.item.id)
        }
        if (method === 'item/agentMessage/delta') {
          if (progress.has(p.itemId)) {
            if (job?.publicActivity) notes.push(p.itemId, p.delta, 'update')
            return
          }
          streamingId = p.itemId
          buffer += p.delta
          job?.onText?.(p.delta)
        }
        if (method === 'item/completed' && p.item?.type === 'agentMessage') latest = p.item.text
      }
    },
  }
}
