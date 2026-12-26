import { createHash } from 'node:crypto'
import type { Member } from '../../app/public.ts'
import { exchange, requests, type Frame, type Protocol } from './stdio.ts'

// An account response can contain email and workspace names. Only an opaque,
// non-credential comparison hint is retained. Never open an auth file.
function accountHint(result: Frame) {
  const { account, userId } = result
  if (!account) return result.requiresOpenaiAuth === false ? '自定义提供方' : undefined
  if (!userId && !account.email) return String(account.type)
  const key = [userId || account.email, account.workspaceName].join('/')
  return account.type + ' · ' + createHash('sha256').update(key).digest('hex').slice(0, 16)
}

export function codexArgs(member: Member) {
  const args = [...(member.args ?? [])]
  if (!args.includes('app-server')) args.push('app-server')
  return [...args, '-c', 'analytics.enabled=false']
}

export const approvals = { approvalPolicy: 'on-request', approvalsReviewer: 'user' }
export function confirmedPolicy(result: Frame, write: boolean) {
  // Older App Servers do not report the reviewer. An explicit override must
  // never route approvals to a different reviewer than the one we requested.
  return (
    result.sandbox?.type === (write ? 'workspaceWrite' : 'readOnly') &&
    result.sandbox.networkAccess !== true &&
    (!result.approvalsReviewer || result.approvalsReviewer === approvals.approvalsReviewer) &&
    (!result.approvalPolicy || result.approvalPolicy === approvals.approvalPolicy)
  )
}

function toolHint(data: Frame[] = []) {
  const names = data.flatMap((server) => [server.name, ...Object.keys(server.tools ?? {})]).join(' ')
  const hints = [
    /chrome|chromium/i.test(names) ? 'Chrome' : '',
    /browser/i.test(names) ? 'Browser' : '',
    /computer[-_ ]?use/i.test(names) ? 'Computer Use' : '',
  ].filter(Boolean)
  return hints.length ? 'MCP 目录有 ' + hints.join('、') + ' 相关工具。' : '未发现桌面操作工具。'
}

type Capability = {
  identity: string
  summary: string
  detail: string
  available: boolean
  writable: boolean
  coordinate: boolean
}
const profiles = new Map<
  string,
  { key: string; account?: string; version: string; model?: string; profile: Capability }
>()
export function sameCodexAccount(member: Member, result: Frame, version: string) {
  const account = accountHint(result)
  const prior = profiles.get(member.id)
  return !!account && (!prior || (prior.account === account && prior.version === version))
}
export function sameCodexModel(member: Member, model?: string) {
  const expected = profiles.get(member.id)?.model
  return !expected || model === expected
}

// A short-lived, empty thread checks the negotiated policy without starting a
// model turn. Repeat only when installation, account, model or policy changes.
export async function codexProfile(
  member: Member,
  stamp: string,
  signal?: AbortSignal,
): Promise<Capability> {
  let profile: Capability
  const check: Protocol = (wire) => {
    const { request, received } = requests(wire.send)
    request(1, 'initialize', { clientInfo: { name: 'miwi', version: '0.3.0' } })
    let version = '',
      key = '',
      account: string | undefined,
      model: string | undefined
    const accept = (extra: string) => {
      profile.detail += ' ' + extra + ' 官方内置 Browser 和 Computer Use 仍需在 Mac 实机单独确认。'
      if (!account?.includes(' · ')) profile.detail += ' 该提供方未返回可比较的账号标识。'
      profiles.set(member.id, { key, profile, account, version, model })
      wire.finish(profile.summary)
    }
    return {
      cancel() {},
      receive({ id, error, result: r, method }) {
        if (method || !received(id)) return
        if (id === 1) {
          if (error) return wire.fail('Codex App Server 握手失败')
          version = r.userAgent?.split(' ')[0].split('/').pop() || '未知版本'
          wire.send({ method: 'initialized', params: {} })
          return request(2, 'account/read', { refreshToken: false })
        }
        if (id === 2) {
          if (error) return wire.fail('无法查询 Codex 账号状态')
          account = accountHint(r)
          const identity = [stamp, version, account, member.canWrite ? 'write' : 'chat'].join('|')
          const prior = profiles.get(member.id)
          key = identity
          if (prior?.key === key) {
            profile = prior.profile
            return wire.finish(profile.summary)
          }
          const summary = 'Codex ' + version + ' · App Server · ' + (account ?? '未登录')
          profile = {
            identity,
            summary,
            available: false,
            writable: false,
            coordinate: false,
            detail: '请先在官方程序登录。',
          }
          if (!account) {
            profiles.delete(member.id)
            return wire.finish(summary)
          }
          return request(3, 'thread/start', {
            ephemeral: true,
            cwd: wire.cwd,
            sandbox: member.canWrite ? 'workspace-write' : 'read-only',
            model: member.model || undefined,
            ...approvals,
            config: { mcp_servers: {}, web_search: 'disabled' },
          })
        }
        if (id === 3) {
          if (error || !confirmedPolicy(r, member.canWrite)) {
            profile.detail = 'Codex 没有确认所需沙箱或审批策略，请检查 CLI 版本与系统权限。'
            return wire.finish(profile.summary)
          }
          profile.available = true
          model = r.model
          profile.writable = member.canWrite
          profile.coordinate = true
          profile.summary += ' · ' + (r.model || member.model || '默认模型')
          profile.identity += '|' + (r.model || member.model || 'default')
          profile.detail = member.canWrite
            ? '临时会话已确认工作区写入策略，任务启动时再次检查。'
            : '临时会话已确认只读策略。'
          return request(4, 'mcpServerStatus/list', {
            threadId: r.thread.id,
            detail: 'toolsAndAuthOnly',
          })
        }
        if (id === 4) return accept(error ? '当前版本无法查询本次工具目录。' : toolHint(r.data))
      },
    }
  }
  await exchange(member.executable!, codexArgs(member), check, member, undefined, signal)
  return profile!
}

// Read the status of the exact recorded turn. Do not resume or replay it and
// do not hydrate the conversation, patch, or model messages during recovery.
export async function codexTurn(member: Member, threadId: string, turnId: string) {
  const check: Protocol = (wire) => {
    wire.send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'miwi', version: '0.3.0' } },
    })
    return {
      cancel() {},
      receive({ id, result, error, method }) {
        if (method) return
        if (error) return wire.finish('unknown')
        if (id === 1) {
          wire.send({ method: 'initialized', params: {} })
          return wire.send({
            id: 2,
            method: 'thread/turns/list',
            params: { threadId, limit: 20, sortDirection: 'desc', itemsView: 'notLoaded' },
          })
        }
        if (id === 2) {
          const turn = result.data?.find((item: Frame) => item.id === turnId)
          wire.finish(turn?.status || 'unknown')
        }
      },
    }
  }
  return exchange(
    member.executable!,
    codexArgs(member),
    check,
    member,
    undefined,
    AbortSignal.timeout(10000),
  )
}
