import type { Command, Request, RoomAPI } from '../app/public'

// An HTTP response may be lost after the host has committed the command.
// Keep just the uncertain request in memory. Never resend automatically.
export function mobileDispatch(post: (request: Request) => Promise<unknown>): RoomAPI['dispatch'] {
  let uncertain: Request | undefined
  function retryId(command: Command) {
    if (!uncertain) return
    const previous = uncertain.command
    // All phone command fields are scalar.
    for (const key of Object.keys({ ...previous, ...command })) {
      if (Reflect.get(previous, key) !== Reflect.get(command, key)) return
    }
    return uncertain.requestId
  }
  return async (command, requestId = retryId(command) ?? crypto.randomUUID()) => {
    const request = { requestId, command }
    uncertain = undefined
    try {
      await post(request)
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError) uncertain = request
      throw error
    }
    return requestId
  }
}
