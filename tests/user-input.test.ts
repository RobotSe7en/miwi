import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { parseUserInputReply } from '../src/app/requests.ts'
import { apply } from '../src/app/commands.ts'
import { pendingUserInput, type LiveEvent, type UserInputPrompt } from '../src/app/public.ts'
import { Interactions } from '../src/host/interactions.ts'

const prompt: UserInputPrompt = {
  questions: [{ id: 'day', question: '哪天发版？', options: [{ label: '周五' }, { label: '周六' }] }],
}
const choice = { kind: 'answers' as const, answers: { day: ['周五'] } }

test('输入框只匹配当前聊天、单个明确收件人和兼容的审批方式', () => {
  const state = apply(testRoom(), { type: 'chat', roomId: 'home', memberId: 'coder', text: '安排发版' }, 'job', 1)
  const [lead, coder] = state.members
  const room = state.rooms[0]!
  const running = { ...state.entries[0]!, status: 'running' as const }
  const input = { type: 'userInput' as const, entryId: running.id, requestId: 'q', prompt }
  const live = { job: { userInput: input } }
  const match = { request: input, approval: running.actor!.approval, approvalChanged: false }
  expect(pendingUserInput([running], room, [coder!], live)).toEqual(match)
  const delegated = { ...running, sender: { memberId: lead!.id, entryId: 'lead', name: lead!.name } }
  expect(pendingUserInput([delegated], room, [coder!], live, match.approval)).toEqual(match)
  expect(pendingUserInput([delegated], room, [lead!], live)).toBeUndefined()
  expect(pendingUserInput([running], room, [lead!], live)).toBeUndefined()
  expect(pendingUserInput([running], room, state.members, live)).toBeUndefined()
  expect(pendingUserInput([running], { ...room, id: 'other' }, [coder!], live)).toBeUndefined()
  expect(pendingUserInput([running], room, [coder!], live, 'full_access')).toEqual({
    ...match,
    approvalChanged: true,
  })
  expect(pendingUserInput([{ ...running, status: 'done' }], room, [coder!], live)).toBeUndefined()
})

test('原生提问支持重连和撤回，旧答复不能落实到其他请求或授予权限', async () => {
  const events: LiveEvent[] = []
  const requests = new Interactions(e => events.push(e))
  const { signal } = new AbortController()
  const first = requests.input('e', prompt, signal)
  const second = requests.ask('e', '允许执行命令吗？', signal)
  const current = events.at(-1)!
  if (current.type !== 'userInput') throw Error('未显示问题')
  requests.replay()
  expect(events.at(-1)).toEqual(current)
  const { requestId } = current
  expect(() => requests.answer('e', true, requestId)).toThrow()
  expect(() => requests.respond('other', choice, requestId)).toThrow()
  const invalid: Record<string, string[]>[] = [
    { day: ['别的选项'] }, { day: ['周五','周六'] }, { unknown: ['周五'] }, {},
  ]
  for (const answers of invalid) {
    expect(() => requests.respond('e', { kind: 'answers', answers }, requestId)).toThrow()
  }
  requests.respond('e', choice, requestId)
  expect(await first).toEqual(choice)
  expect(events.at(-2)).toEqual({ type: 'inputClosed', entryId: 'e', requestId })
  const permission = events.at(-1)!
  if (permission.type !== 'permission') throw Error()
  expect(() => requests.respond('e', choice, permission.requestId)).toThrow()
  requests.answer('e', false, permission.requestId)
  expect(await second).toBe(false)
  const controller = new AbortController()
  const third = requests.input('e', prompt, signal, controller.signal)
  expect(() => requests.respond('e', choice, requestId)).toThrow()
  controller.abort()
  expect(await third).toEqual({ kind: 'cancel' })
  expect(events.at(-1)?.type).toBe('inputClosed')
})

test('拒绝混入授权、空白和非法结构的原生答复', () => {
  expect(parseUserInputReply(choice)).toEqual(choice)
  for (const raw of [
    { kind: 'text', text: '   ' }, { ...choice, allow: true },
    { kind: 'answers', answers: { day: '周五' } }, { kind: 'answers', answers: { day: [''] } },
    { kind: 'unknown' }, { kind: 'text', text: 'x'.repeat(120001) },
  ]) expect(() => parseUserInputReply(raw)).toThrow()
})
