import type { Job } from '../../app/ports.ts'

type Id = number | string
type Prompt = { controller: AbortController; item?: string; withdraw: () => void }

// Each native turn owns its outstanding JSON-RPC questions. A resolution
// from the server needs no reply, but a superseded operation still does.
export function approvals(ask: Job['onPermission']) {
  const pending = new Map<Id, Prompt>()
  function resolved(id: Id) {
    const current = pending.get(id)
    pending.delete(id)
    current?.controller.abort()
  }
  return {
    resolved,
    withdraw(item: string) {
      if (!item) return
      for (const [id, prompt] of pending)
        if (prompt.item === item) {
          resolved(id)
          prompt.withdraw()
        }
    },
    present(
      id: Id,
      item: string | undefined,
      description: string,
      answer: (allow: boolean) => void,
      withdraw = () => answer(false),
    ) {
      if (!ask) return withdraw()
      if (pending.has(id)) return
      const controller = new AbortController()
      pending.set(id, { controller, item, withdraw })
      const finish = (allow: boolean) => {
        if (controller.signal.aborted) return
        pending.delete(id)
        answer(allow)
      }
      void ask(description, controller.signal).then(finish, () => finish(false))
    },
  }
}
