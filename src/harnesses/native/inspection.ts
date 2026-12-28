import { createHash } from 'node:crypto'
import type { Member } from '../../app/public.ts'
import { exchange, type Frame, type Protocol } from './stdio.ts'

// An account response can contain email and workspace names. Only an opaque,
// non-credential comparison hint is retained. Never open an auth file.
export function accountHint(result: Frame) {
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

export async function codexTurn(member: Member, threadId: string, turnId: string) {
  const check: Protocol = (wire) => {
    wire.send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'wim', version: '0.3.0' } },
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
