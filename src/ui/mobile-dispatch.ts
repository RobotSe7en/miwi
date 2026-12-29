import type { Command, Request, RoomAPI, Entry } from '../app/public'

// An HTTP response may be lost after the host has committed the command.
// Each private composer can have its own unconfirmed message. Retain the ID
// in this pairing only. Receiving an event never sends another command.
type Echo = Pick<Entry, 'id' | 'roomId' | 'post'>
type Pending = { request: Request; echo?: Echo; accept?: () => void }

export function mobileDispatch(post: (request: Request) => Promise<unknown>) {
  const pending = new Map<string, Pending>()
  // The event stream and the HTTP response can arrive in either order.
  // An echo confirms the exact request, including when it created the group.
  function observe(entries: Echo[]) {
    for (const task of pending.values()) {
      const { requestId, command } = task.request
      if (command.type !== 'chat' || task.echo) continue
      const echo = entries.find((e) => e.id === requestId && e.roomId === command.roomId)
      if (!echo) continue
      task.echo = echo
      task.accept?.()
    }
  }
  function retry(command: Command, task?: Pending) {
    if (!task) return
    const { command: previous } = task.request
    for (const key of Object.keys({ ...previous, ...command })) {
      if (key === 'quote' && previous.type === 'chat' && command.type === 'chat') {
        if (
          previous.quote?.entryId !== command.quote?.entryId ||
          previous.quote?.version !== command.quote?.version ||
          previous.quote?.part !== command.quote?.part ||
          previous.quote?.text !== command.quote?.text
        )
          return
        continue
      }
      if (key === 'mentions' && previous.type === 'chat' && command.type === 'chat') {
        const next = command.mentions
        if (
          previous.mentions?.length !== next?.length ||
          previous.mentions?.some(
            (target, i) =>
              target.memberId !== next?.[i]?.memberId ||
              target.version !== next?.[i]?.version ||
              target.start !== next?.[i]?.start,
          )
        )
          return
        continue
      }
      if (command.type === 'chat' && previous.type === 'chat') {
        if(key==='refs'||key==='boardRefs'){
          if(previous[key]?.length!==command[key]?.length || previous[key]?.some((id,i)=>command[key]?.[i]!==id)) return
          continue
        }
        if (
          key === 'groupVersion' &&
          task.echo?.post?.groupVersion !== undefined &&
          command.groupVersion === task.echo.post.groupVersion
        )
          continue
      }
      if (Reflect.get(previous, key) !== Reflect.get(command, key)) return
    }
    return task
  }
  const dispatch: RoomAPI['dispatch'] = async (command, id) => {
    const slot =
      command.type === 'chat'
        ? [command.roomId, command.contact ? 'contact' : 'chat', command.memberId].join('\0')
        : command.type
    const prior = id === undefined ? retry(command, pending.get(slot)) : undefined
    if (prior?.echo) {
      pending.delete(slot)
      return prior.request.requestId
    }
    const request = prior?.request ?? { requestId: id ?? crypto.randomUUID(), command }
    const task: Pending = { request }
    pending.set(slot, task)
    try {
      const confirmation =
        command.type === 'chat' &&
        new Promise<void>((resolve) => {
          task.accept = resolve
        })
      const response = post(request)
      await (confirmation ? Promise.race([confirmation, response]) : response)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError)
        throw Error(
          command.type === 'chat'
            ? '暂未确认送达，连接恢复后可原样重试'
            : '暂未确认操作结果，请在重新连接后核对',
        )
      if (pending.get(slot) === task) pending.delete(slot)
      throw error
    }
    if (pending.get(slot) === task) pending.delete(slot)
    return request.requestId
  }
  return Object.assign(dispatch, { observe })
}
