import { ToolInputError, type WimTools } from '../../app/ports.ts'
import { collaborationAction } from '../../app/public.ts'
function failure(error: unknown) {
  return error instanceof ToolInputError
    ? error.message
    : '操作未完成，请核对协作进度和当前分工。不要重复投递。'
}
export function leadActions(tools?: WimTools) {
  return (
    tools?.definitions.map((def) => ({
      ...def,
      failure,
      async run(args: unknown) {
        try {
          return await tools.call(def.name, args)
        } catch (error) {
          throw new ToolInputError(failure(error))
        }
      },
    })) ?? []
  )
}

export function permissionLabel(tools: WimTools | undefined, name: string, input: unknown) {
  return (
    tools?.describeCall?.(name, input) ??
    (collaborationAction(name) ?? '协作操作') + '（' + name + '）'
  )
}
