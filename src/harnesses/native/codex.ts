import { lstatSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import type { Protocol } from './stdio.ts'
import { sameCodexAccount, sameCodexModel } from './inspection.ts'
import { TestCommands } from './evidence.ts'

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
  const write = job?.kind === 'task'
  const resume = !write && job?.sessionId
  const request = (id: number, method: string, params: object) => wire.send({ id, method, params })
  let threadId: string | undefined
  let turnId: string | undefined
  let version = ''
  let latest = ''
  let buffer = ''
  let active = false
  const commands = new TestCommands()
  const started = (id: string) => {
    if (!id || turnId) return
    turnId = id
    job?.onNative?.({ turnId: id })
  }
  const pendingFiles = new Map<string, string | undefined>()
  request(1, 'initialize', { clientInfo: { name: 'miwi', version: '0.3.0' } })
  return {
    cancel() {
      if (threadId && turnId) request(5, 'turn/interrupt', { threadId, turnId })
    },
    receive({ method, id, error, params: p, result: r }) {
      if (method && id != null) {
        const decide = (allow: boolean) =>
          wire.send({ id, result: { decision: allow ? 'accept' : 'decline' } })
        // A command approval can unsandbox its execution. Never grant escalation,
        // extra roots, network or persisted permissions via this dialog.
        if (method === 'item/commandExecution/requestApproval') return decide(false)
        if (method === 'item/permissions/requestApproval')
          return wire.send({ id, result: { permissions: {}, scope: 'turn' } })
        if (method === 'item/fileChange/requestApproval') {
          const files = pendingFiles.get(p.itemId)
          pendingFiles.delete(p.itemId)
          if (
            !files ||
            !write ||
            !active ||
            !job.onPermission ||
            p.grantRoot ||
            p.threadId !== threadId ||
            (turnId && turnId !== p.turnId)
          )
            return decide(false)
          void job
            .onPermission('允许 Codex 在本次工作区更改这些文件吗？ ' + files)
            .then(decide, () => decide(false))
          return
        }
        return wire.send({ id, error: { code: -32601, message: 'Unsupported request' } })
      }
      if (error && id === 4) job?.onNative?.({ state: 'failed' })
      if (error?.message?.includes('sandbox helper failed'))
        return wire.fail('当前系统无法启动 Codex 沙箱，任务未执行')
      if (error) return wire.fail('Codex 请求失败（' + error.code + '），请检查登录、模型和工作区权限')
      if (id === 1) {
        version = r.userAgent?.split(' ')[0].split('/').pop() || '未知版本'
        wire.send({ method: 'initialized', params: {} })
        return request(2, 'account/read', { refreshToken: false })
      } else if (id === 2) {
        if (!job)
          return wire.finish('Codex ' + version + ' · App Server · ' + (r.account ? '已登录' : '未登录'))
        if (!sameCodexAccount(member, r, version))
          return wire.fail('Codex 版本、账号已变化或未登录，本轮尚未发送')
        request(3, resume ? 'thread/resume' : 'thread/start', {
          threadId: resume || undefined,
          cwd: job.cwd,
          model: member.model || undefined,
          sandbox: write ? 'workspace-write' : 'read-only',
          approvalPolicy: 'on-request',
          config: { mcp_servers: job.mcp ? { miwi: job.mcp } : {}, web_search: 'disabled' },
        })
      } else if (id === 3 && job) {
        if (!sameCodexModel(member, r.model)) return wire.fail('Codex 模型已变化，本轮尚未发送')
        if (
          r.sandbox?.type !== (write ? 'workspaceWrite' : 'readOnly') ||
          r.sandbox?.networkAccess === true
        )
          return wire.fail('Codex 未确认指定的沙箱权限')
        threadId = r.thread.id
        if (resume && resume !== threadId) return wire.fail('Codex 未恢复指定会话')
        job.onNative?.({ sessionId: r.thread.id, state: 'inProgress' })
        if (!write) job.onSession?.(r.thread.id)
        wire.ready()
        active = true
        const sandboxPolicy = write
          ? {
              type: 'workspaceWrite',
              writableRoots: [job.cwd],
              networkAccess: false,
              excludeSlashTmp: true,
              excludeTmpdirEnvVar: true,
            }
          : { type: 'readOnly', networkAccess: false }
        request(4, 'turn/start', {
          threadId,
          cwd: job.cwd,
          sandboxPolicy,
          approvalPolicy: 'on-request',
          input: [{ type: 'text', text: job.text, text_elements: [] }],
        })
      } else if (id === 4) started(r.turn.id)
      else if (active && p?.threadId === threadId) {
        if (method === 'turn/started') started(p.turn.id)
        if (method === 'turn/completed' && turnId && p.turn.id === turnId) {
          job?.onNative?.({ state: p.turn.status })
          if (p.turn.status !== 'completed')
            return wire.fail('Codex 未完成回合（' + p.turn.status + '）')
          return wire.finish(latest || buffer)
        }
        if (turnId && p.turnId !== turnId) return
        if (write && job?.cwd && turnId && method === 'item/started' && p.item.type === 'fileChange')
          pendingFiles.set(p.item.id, targets(job.cwd, p.item.changes))
        if (write && job?.cwd && turnId && method === 'item/fileChange/patchUpdated')
          pendingFiles.set(p.itemId, targets(job.cwd, p.changes))
        if (method === 'item/completed') {
          pendingFiles.delete(p.item.id)
          const tests = commands.record(p.item)
          if (tests) job?.onNative?.({ tests })
        }
        if (method === 'item/agentMessage/delta') {
          buffer += p.delta
          job?.onText?.(p.delta)
        }
        if (method === 'item/completed' && p.item?.type === 'agentMessage') latest = p.item.text
      }
    },
  }
}
