import { approvalLabel, approvalProvider, staticApprovals, validApproval, type ApprovalOption, type ModelCatalog, type ModelOption } from '../../app/public.ts'
import { requests, type Frame, type Protocol } from './stdio.ts'

function rows(value: unknown): Frame[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : []
}
const valid = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= 160 && !/[\r\n]/.test(v)
const level = (v: unknown): v is string => valid(v) && /^[a-zA-Z0-9_.-]{1,32}$/.test(v)

export function codexModels(data: Frame[], requirements?: Frame, profiles?: Set<string>): ModelCatalog {
  const models: ModelOption[] = []
  let current: string | undefined
  for (const entry of rows(data)) {
    const id = entry.model || entry.id
    if (!valid(id) || entry.hidden) continue
    if (entry.isDefault) current = id
    const efforts = rows(entry.supportedReasoningEfforts)
      .map((e) => e.reasoningEffort)
      .filter(level)
    models.push({
      id,
      label: valid(entry.displayName) ? entry.displayName : id,
      efforts,
      preferred: efforts.includes(entry.defaultReasoningEffort)
        ? entry.defaultReasoningEffort
        : undefined,
    })
  }
  const allowed = (list: unknown, value: string) => list == null || (Array.isArray(list) && list.includes(value))
  const approvals = staticApprovals('codex')!.filter(({id}) => {
    const full = id === 'full_access'
    return (!profiles || profiles.has(full ? ':danger-full-access' : ':workspace')) &&
      allowed(requirements?.allowedSandboxModes,full ? 'danger-full-access':'workspace-write') &&
      allowed(requirements?.allowedApprovalPolicies,full ? 'never':'on-request') &&
      (full || allowed(requirements?.allowedApprovalsReviewers,id))
  })
  return { current, models, approvals }
}

export function modelOption(result?: Frame) {
  return rows(result?.configOptions).find((o) => o.category === 'model' || o.id === 'model')
}
export function effortOption(result?: Frame) {
  return rows(result?.configOptions).find(
    (o) =>
      o.category === 'thought_level' ||
      ['thought_level', 'reasoning_effort', 'effort'].includes(o.id),
  )
}
export function choices(option?: Frame) {
  return rows(option?.options)
    .flatMap((row) => (Array.isArray(row.options) ? rows(row.options) : [row]))
    .filter((row) => valid(row.value))
}

// "mode" can mean the active agent (e.g. Build / Plan). Only treat it as
// an approval selector when the adapter or the server identifies it as one.
export function modeOption(result: Frame, antigravity: boolean, expectedId?: string) {
  const options = rows(result.configOptions).filter(o=>valid(o.id))
  if (expectedId) return options.find(o=>o.id===expectedId)
  if (antigravity) return options.find(o=>o.id==='mode')
  const permission = /^(?:permissions?|approvals?)(?:[_-]?(?:mode|policy))?$/i
  return options.find(o=>permission.test(o.id) || permission.test(o.category)) ??
    options.find(o=>(o.id==='mode' || o.category==='mode') &&
      /\b(?:permissions?|approvals?)\b|权限|审批/i.test([o.name,o.description].filter(valid).join(' ')))
}

export function modeChoices(config?: Frame): ApprovalOption[] {
  return choices(config)
    .filter(({ value }) => valid(value) && validApproval('acp', value))
    .map(({ value: id, name }) => ({ id, label: approvalLabel('acp', id, valid(name) ? name : undefined) }))
}

export function acpModels(result: Frame, provider: 'acp' | 'agy' | 'grok' = 'acp'): ModelCatalog {
  const mode = provider === 'grok' ? undefined : modeOption(result, provider==='agy')
  const modes = modeChoices(mode)
  const approvals = provider === 'grok' ? staticApprovals('grok')! : provider === 'agy' ? staticApprovals('agy')!.filter(o =>
    o.id === 'turbo' || modes.some(m=>m.id===o.id)) : modes
  const approvalCurrent = mode?.currentValue
  const model = modelOption(result)
  const effort = effortOption(result)
  const options = choices(model)
  const levels = choices(effort)
    .map((row) => row.value)
    .filter(level)
  // Some providers publish both independent switches and the exact combined
  // model IDs. Only restrict levels when the provider supplied that matrix.
  const combined = new Set(rows(result.models?.availableModels).map((row) => row.modelId))
  const matrix = options.some((m) => levels.some((e) => combined.has(m.value + '-' + e)))
  const current = model?.currentValue
  const models = options
    .filter((m) => valid(m.value))
    .map(({ value: id, name }) => {
      const efforts = matrix ? levels.filter((e) => combined.has(id + '-' + e)) : levels
      return {
        id,
        label: valid(name) ? name : id,
        efforts,
        preferred:
          current === id && efforts.includes(effort?.currentValue)
            ? effort?.currentValue
            : undefined,
      }
    })
  return {
    models,
    current: valid(current) ? current : undefined,
    efforts: models.length ? undefined : levels,
    ...(approvals.length && { approvals }),
    ...(approvals.some(o => o.id === approvalCurrent) && { approvalCurrent }),
  }
}

// A metadata request never reads a repository, starts a turn or receives any
// of the collaboration tools. ACP advertises options on a short-lived session.
export function modelProtocol(
  driver: 'codex' | 'acp',
  accept: (catalog: ModelCatalog) => void,
): Protocol {
  return (wire,member) => {
    const codex = driver === 'codex'
    const { request, received } = requests((frame) =>
      wire.send(codex ? frame : { jsonrpc: '2.0', ...frame }),
    )
    const clientInfo = { name: 'wim', version: '0.3.0' }
    request(
      1,
      'initialize',
      codex ? { clientInfo } : { protocolVersion: 1, clientInfo, clientCapabilities: {} },
    )
    let canClose = false
    const data: Frame[] = []
    const seen = new Set<string>()
    let reading: 'models' | 'requirements' | 'profiles' = 'models'
    let requirements: Frame | undefined
    const profiles = new Set<string>()
    let sequence = 1
    return {
      cancel() {},
      receive({ id, result, error, method }) {
        if (method || !received(id)) return
        if (error || !result) return wire.fail('未能读取程序的模型列表')
        if (id === 1) {
          if (codex) {
            wire.send({ method: 'initialized', params: {} })
            return request(++sequence, 'model/list', { limit: 100 })
          }
          if (result.protocolVersion !== 1) return wire.fail('不支持该 ACP 版本')
          canClose = !!result.agentCapabilities?.sessionCapabilities?.close
          return request(2, 'session/new', { cwd: wire.cwd, mcpServers: [] })
        }
        if (codex && reading === 'requirements') {
          requirements = result.requirements ?? undefined
          reading = 'profiles'
          seen.clear()
          return request(++sequence, 'permissionProfile/list', { limit: 100 })
        }
        if (codex) {
          if (reading === 'profiles') {
            for (const row of rows(result.data)) if (row.allowed === true) profiles.add(row.id)
          } else data.push(...rows(result.data))
          const cursor = result.nextCursor
          if (typeof cursor === 'string' && cursor && !seen.has(cursor)) {
            seen.add(cursor)
            return request(++sequence, reading==='profiles' ? 'permissionProfile/list' : 'model/list', { limit: 100, cursor })
          }
          if (reading === 'models') {
            reading = 'requirements'
            return request(++sequence, 'configRequirements/read', null)
          }
          accept(codexModels(data,requirements,profiles))
        } else if (id === 2) {
          const provider=approvalProvider(member)
          accept(acpModels(result,provider==='agy' || provider==='grok' ? provider : 'acp'))
          if (canClose && result.sessionId)
            return request(3, 'session/close', { sessionId: result.sessionId })
        }
        wire.finish('已读取模型')
      },
    }
  }
}
