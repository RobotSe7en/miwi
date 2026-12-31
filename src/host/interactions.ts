import type { LiveEvent, PermissionPrompt, UserInputPrompt, UserInputReply } from '../app/public.ts'
import { checkAnswers } from '../core/user-input.ts'

type Question =
  | { type: 'permission'; prompt: PermissionPrompt; resolve: (allow: boolean) => void }
  | { type: 'userInput'; prompt: UserInputPrompt; resolve: (reply: UserInputReply) => void }
type Request = Question & { requestId: string; detach: () => void }
type Inbox = { items: Request[]; detach: () => void }

export class Interactions {
  private requests = new Map<string, Inbox>()
  constructor(private emit: (event: LiveEvent) => void) {}

  ask(entryId: string, prompt: string | PermissionPrompt, signal: AbortSignal, revoked?: AbortSignal) {
    return new Promise<boolean>(resolve => {
      const permission = typeof prompt === 'string' ? { description: prompt } : prompt
      this.enqueue(entryId, { type: 'permission', prompt: permission, resolve }, signal, revoked)
    })
  }

  input(entryId: string, prompt: UserInputPrompt, signal: AbortSignal, revoked?: AbortSignal) {
    return new Promise<UserInputReply>(resolve => {
      this.enqueue(entryId, { type: 'userInput', prompt, resolve }, signal, revoked)
    })
  }

  private enqueue(entryId: string, question: Question, signal: AbortSignal, revoked?: AbortSignal) {
    if (signal.aborted || revoked?.aborted) return this.dismiss(question)
    let inbox = this.requests.get(entryId)
    if (!inbox) {
      const stop = () => this.cancel(entryId)
      signal.addEventListener('abort', stop, { once: true })
      inbox = { items: [], detach: () => signal.removeEventListener('abort', stop) }
      this.requests.set(entryId, inbox)
    }
    const request: Request = {
      ...question,
      requestId: crypto.randomUUID(),
      detach: () => revoked?.removeEventListener('abort', withdraw),
    }
    const withdraw = () => {
      this.dismiss(request)
      this.finish(entryId, request)
    }
    revoked?.addEventListener('abort', withdraw, { once: true })
    inbox.items.push(request)
    if (inbox.items.length === 1) this.show(entryId, request)
  }

  private dismiss(request: Question) {
    if (request.type === 'permission') request.resolve(false)
    else request.resolve({ kind: 'cancel' })
  }

  private finish(entryId: string, request: Request) {
    const inbox = this.requests.get(entryId)!
    const index = inbox.items.indexOf(request)
    request.detach()
    inbox.items.splice(index, 1)
    if (index !== 0) return
    this.hide(entryId, request)
    if (inbox.items.length) this.show(entryId, inbox.items[0]!)
    else {
      inbox.detach()
      this.requests.delete(entryId)
    }
  }

  private show(entryId: string, { type, prompt, requestId }: Request) {
    if (type === 'permission') this.emit({ ...prompt, type, entryId, requestId })
    else this.emit({ type, entryId, requestId, prompt })
  }

  private hide(entryId: string, request: Request) {
    if (request.type === 'permission') this.emit({ type: 'answered', entryId })
    else this.emit({ type: 'inputClosed', entryId, requestId: request.requestId })
  }

  cancel(entryId: string) {
    const inbox = this.requests.get(entryId)
    if (!inbox) return
    this.requests.delete(entryId)
    inbox.detach()
    for (const pending of inbox.items) {
      pending.detach()
      this.dismiss(pending)
    }
    this.hide(entryId, inbox.items[0]!)
  }

  answer(entryId: string, allow: boolean, requestId: string) {
    const request = this.requests.get(entryId)?.items[0]
    if (request?.type !== 'permission' || request.requestId !== requestId)
      throw Error('此授权请求已结束')
    request.resolve(allow)
    this.finish(entryId, request)
  }

  respond(entryId: string, reply: UserInputReply, requestId: string) {
    const request = this.requests.get(entryId)?.items[0]
    if (request?.type !== 'userInput' || request.requestId !== requestId)
      throw Error('此问题已结束')
    if (reply.kind === 'text' && !request.prompt.canSteer) {
      const [field] = request.prompt.questions
      if (!field || request.prompt.questions.length !== 1) throw Error('请逐项答复')
      reply = { kind: 'answers', answers: { [field.id]: [reply.text] } }
    }
    if (reply.kind === 'answers') checkAnswers(request.prompt, reply.answers)
    request.resolve(reply)
    this.finish(entryId, request)
  }

  replay() {
    for (const [entryId, inbox] of this.requests) this.show(entryId, inbox.items[0]!)
  }
}
