import type { Job } from '../../app/ports.ts'
import type { UserInputPrompt, UserInputReply } from '../../app/public.ts'

type Id = number | string
type Prompt = { controller: AbortController; item?: string; withdraw: () => void; timer?: NodeJS.Timeout }

// Dialogs without a secret field cannot safely collect credentials.
export const sensitive = /password|passwd|passphrase|secret|credential|token|(?:api|private|access)[ _-]?key|recovery[ _-]?code|card[ _-]?number|密码|密钥|私钥|令牌|验证码|银行卡号/i

// Approvals and questions share the RPC request lifetime, but have different
// callbacks and responses. A server resolution needs no reply.
export function prompts(job?: Job) {
  const pending = new Map<Id, Prompt>()
  function resolved(id: Id) {
    const current = pending.get(id)
    pending.delete(id)
    clearTimeout(current?.timer)
    current?.controller.abort()
    return current
  }
  function cancel(id: Id) {
    resolved(id)?.withdraw()
  }
  function show<T>(
    id: Id,
    item: string | undefined,
    ask: (signal: AbortSignal) => Promise<T>,
    answer: (value: T) => void,
    withdraw: () => void,
    timeout?: number,
  ) {
    if (pending.has(id)) return
    const controller = new AbortController()
    const timer = timeout ? setTimeout(() => resolved(id), timeout) : undefined
    timer?.unref()
    pending.set(id, { controller, item, withdraw, timer })
    void ask(controller.signal).then(value => {
      if (controller.signal.aborted) return
      clearTimeout(timer)
      pending.delete(id)
      answer(value)
    }, () => {
      if (!controller.signal.aborted) cancel(id)
    })
  }
  return {
    resolved,
    cancel,
    close() {
      for (const id of pending.keys()) resolved(id)
    },
    cancelAll() {
      for (const id of pending.keys()) cancel(id)
    },
    withdraw(item: string) {
      if (!item) return
      for (const [id, prompt] of pending)
        if (prompt.item === item) cancel(id)
    },
    present(
      id: Id,
      item: string | undefined,
      description: string,
      answer: (allow: boolean) => void,
      withdraw = () => answer(false),
    ) {
      const ask = job?.onPermission
      if (!ask) return withdraw()
      show(id, item, signal => ask(description, signal), answer, withdraw)
    },
    input(
      id: Id,
      item: string | undefined,
      prompt: UserInputPrompt,
      answer: (reply: UserInputReply) => void,
      timeout?: number,
    ) {
      const ask = job?.onUserInput
      const withdraw = () => answer({ kind: 'cancel' })
      if (!ask) return withdraw()
      show(id, item, signal => ask(prompt, signal), answer, withdraw, timeout)
    },
  }
}
