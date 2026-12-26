import { z } from 'zod'
import type { LeadTools } from '../../app/ports.ts'

const id = z.string().trim().min(1).max(100)
const text = z.string().trim().min(1).max(120000)
const proposal = z.strictObject({
  text,
  memberId: id.optional(),
  role: z.enum(['design', 'execute', 'review']).optional(),
  criteria: z.string().trim().max(12000).optional(),
})

function action<T extends z.ZodObject>(
  name: string,
  description: string,
  input: T,
  perform: (args: z.output<T>) => string | Promise<string>,
) {
  return {
    name,
    description,
    input,
    async run(args: unknown) {
      return perform(input.parse(args))
    },
  }
}

// Only the host chooses a room, sender and authority. All transports share this allowlist.
export function leadActions(tools: LeadTools) {
  return [
    action(
      'propose_task',
      '每次创建一张待用户批准的草稿，立即返回任务 ID。按角色或具体成员分派。design 和 review 只读，execute 可提议修改。每个接收者单独提案，禁止代为批准。\n' +
        tools.roster,
      proposal,
      (args) => tools.propose(args),
    ),
    action(
      'ask_user',
      '向用户提出一个需要澄清的问题并返回编号。请等待用户答复。',
      z.strictObject({ question: text }),
      (args) => tools.ask(args.question),
    ),
    action(
      'read_task',
      '按任务 ID 查询可见的状态和获准分享的统计。省略 ID 查看最近的授权记录。',
      z.strictObject({ taskId: id.optional() }),
      (args) => tools.read(args.taskId),
    ),
  ]
}
