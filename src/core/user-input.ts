import type { Entry, Member, Room } from './model.ts'

export type NativeQuestion = {
  id: string
  question: string
  header?: string
  options?: { label: string; description?: string }[]
  multiple?: boolean
  allowText?: boolean
  required?: boolean
}
export type UserInputPrompt = {
  message?: string
  questions: NativeQuestion[]
  canSteer?: boolean
}
export type UserInputReply =
  | { kind: 'answers'; answers: Record<string, string[]> }
  | { kind: 'text'; text: string }
  | { kind: 'decline' }
  | { kind: 'cancel' }

export type UserInputEvent = {
  type: 'userInput'
  entryId: string
  requestId: string
  prompt: UserInputPrompt
}

export function pendingUserInput(
  entries: Entry[],
  room: Room,
  recipients: Member[],
  live: Record<string, { userInput?: UserInputEvent }>,
  selectedApproval?: string,
) {
  if (recipients.length !== 1) return
  const member = recipients[0]!
  const active = entries.findLast(
    (e) => e.roomId === room.id && e.memberId === member.id && e.status === 'running',
  )
  if (!active) return
  const request = live[active.id]?.userInput
  if (!request) return
  const approval = active.actor?.approval
  // A changed approval cannot apply to an existing turn. Keep the request
  // visible so the composer cannot silently send a second message instead.
  return {
    request,
    approval,
    approvalChanged: selectedApproval != null && selectedApproval !== approval,
  }
}

export function checkAnswers(prompt: UserInputPrompt, answers: Record<string, string[]>) {
  const { questions } = prompt
  if (Object.keys(answers).some(id => !questions.some(q => q.id === id)))
    throw Error('问题已更新，请重新答复')
  for (const q of questions) {
    const values = Object.hasOwn(answers, q.id) ? answers[q.id]! : []
    if (q.required !== false && !values.length) throw Error('请回答所有必填问题')
    if (!q.multiple && values.length > 1) throw Error('每题只能选择一项')
    if (q.options?.length && !q.allowText &&
        values.some(value => !q.options!.some(option => option.label === value)))
      throw Error('请选择有效选项')
  }
}

export function answeredInputs(prompt: UserInputPrompt, reply: UserInputReply) {
  const { message, questions } = prompt
  if (reply.kind === 'text') {
    const question = [message, ...questions.map(q => q.question)].filter(Boolean).join('\n')
    return [{ question, answer: reply.text }]
  }
  if (reply.kind !== 'answers') return []
  return questions.flatMap(q => {
    const values = Object.hasOwn(reply.answers, q.id) && reply.answers[q.id]
    if (!values || !values.length) return []
    const question = message ? message + '\n' + q.question : q.question
    return [{ question, answer: values.join('、') }]
  })
}
