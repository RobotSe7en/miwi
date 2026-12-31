import type { LiveEvent, PermissionPrompt } from '../app/public.ts'

type Request = {
  prompt: PermissionPrompt
  requestId: string
  resolve: (answer: boolean) => void
}
type Inbox = { items: Request[]; detach: () => void }

// One visible native question per turn. A request belongs to its original
// caller and can't be answered with the ID of another question or after stop.
export class Permissions {
  private requests = new Map<string, Inbox>()
  constructor(private emit: (event: LiveEvent) => void) {}

  ask(
    entryId: string,
    prompt: string | PermissionPrompt,
    signal: AbortSignal,
    revoked?: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted || revoked?.aborted) return Promise.resolve(false)
    return new Promise((resolve) => {
      let inbox = this.requests.get(entryId)
      if (!inbox) {
        const stop = () => this.cancel(entryId)
        signal.addEventListener('abort', stop, { once: true })
        inbox = { items: [], detach: () => signal.removeEventListener('abort', stop) }
        this.requests.set(entryId, inbox)
      }
      const request: Request = {
        prompt: typeof prompt === 'string' ? { description: prompt } : prompt,
        requestId: crypto.randomUUID(),
        resolve(allow) {
          revoked?.removeEventListener('abort', withdraw)
          resolve(allow)
        },
      }
      const withdraw = () => this.finish(entryId, request, false)
      revoked?.addEventListener('abort', withdraw, { once: true })
      inbox.items.push(request)
      if (inbox.items.length === 1) this.show(entryId, request)
    })
  }

  // The native client owns the lifetime of a prompt. It may resolve a
  // request elsewhere even while that request is behind another in the UI.
  private finish(entryId: string, request: Request, allow: boolean) {
    const inbox = this.requests.get(entryId)
    if (!inbox) return
    const index = inbox.items.indexOf(request)
    if (index < 0) return
    inbox.items.splice(index, 1)
    request.resolve(allow)
    if (index !== 0) return
    if (inbox.items.length) this.show(entryId, inbox.items[0]!)
    else this.cancel(entryId)
  }

  private show(entryId: string, { prompt, requestId }: Request) {
    this.emit({ ...prompt, entryId, type: 'permission', requestId })
  }

  cancel(entryId: string) {
    const inbox = this.requests.get(entryId)
    if (!inbox) return
    inbox.detach()
    this.requests.delete(entryId)
    for (const pending of inbox.items) pending.resolve(false)
    this.emit({ type: 'answered', entryId })
  }

  answer(entryId: string, allow: boolean, requestId: string) {
    const inbox = this.requests.get(entryId)
    if (!inbox || inbox.items[0]?.requestId !== requestId) throw Error('此授权请求已结束')
    this.finish(entryId, inbox.items[0]!, allow)
  }

  waiting() {
    return Object.fromEntries([...this.requests.keys()].map((id) => [id, { permission: true }]))
  }

  replay() {
    for (const [entryId, inbox] of this.requests) this.show(entryId, inbox.items[0]!)
  }
}
