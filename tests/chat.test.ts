import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { commandSchema } from '../src/app/requests.ts'
import type { Command, Snapshot } from '../src/app/public.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

function project() {
  const state = testRoom()
  state.members.push({
    ...state.members[1]!,
    id: 'design',
    name: '设计',
    persona: { instructions: '', version: 2, originalName: '设计' },
  })
  const room = state.rooms[0]!
  room.project = { kind: 'folder', root: '/repo' }
  room.team = [{ memberId: 'planner' }, { memberId: 'coder' }, { memberId: 'design' }]
  return state
}
const chat = { type: 'chat', roomId: 'home', memberId: 'planner', text: '普通消息' } as const
const coder = { memberId: 'coder', version: 0 }
const design = { memberId: 'design', version: 2 }
const mention = {
  ...chat,
  text: '请 @Codex 和 @设计 分别评估，@Codex 先看',
  mentions: [coder, design, coder],
}
const send = (s: Snapshot, c: Command, id = 'sent') => apply(s, commandSchema.parse(c), id, 5)
const invite = {
  type: 'setChat',
  roomId: 'home',
  memberId: 'planner',
  participants: ['planner', 'coder'],
  version: 0,
} as const

test('首条消息和新聊天一起保存，失败或重放不会留下空聊天或重复消息', () => {
  const db = new SQLiteStore(':memory:')
  const newChatId = crypto.randomUUID()
  const first = { ...chat, newChatId, memberId: 'design', recipientVersion: 2 }
  try {
    const initial = db.transact('init', (s) => ({ ...project(), revision: s.revision + 1 }))
    const submit = (command: Command, requestId = 'first') =>
      db.transact(
        requestId,
        (s) => ({
          ...send(s, command, requestId),
          revision: s.revision + 1,
        }),
        command,
      )
    expect(() => submit({ ...first, recipientVersion: 1 })).toThrow()
    expect(db.load()).toEqual(initial)
    const state = submit(first)
    expect(state.rooms).toHaveLength(2)
    expect(state.rooms[1]).toMatchObject({
      id: newChatId,
      leadId: 'planner',
      team: initial.rooms[0]!.team,
      project: initial.rooms[0]!.project,
      kind: 'dm',
      dmMemberId: 'design',
      chatVersion: 1,
    })
    expect(state.entries).toMatchObject([{ roomId: newChatId, memberId: 'design', id: 'first' }])
    expect(submit(first)).toEqual(state)
    expect(() => submit(first, 'different')).toThrow(/已存在/)
  } finally {
    db.close()
  }
})

test('只标记手动点名的文字，正文中同名样例不亮起。位置错位时不能投递', () => {
  const text = '参考 @Codex，最终请 @Codex 评估'
  const start = text.lastIndexOf('@')
  const message = { ...chat, text, mentions: [{ ...coder, start }] }
  const state = send(project(), message)
  expect(state.entries[0]?.mentions).toEqual([{ start, end: start + 6 }])
  expect(() => send(project(), { ...message, mentions: [{ ...coder, start: 1 }] })).toThrow()
})

test('正文、复制片段或转义文字本身没有派发权，过时或未确认的收件人整条回滚', () => {
  const state = project()
  expect(send(state, { ...chat, text: mention.text }).entries.map((e) => e.memberId)).toEqual([
    'planner',
  ])
  expect(() => send(state, { ...mention, mentions: [coder, { ...design, version: 1 }] })).toThrow(
    /角色已更新/,
  )
  expect(() =>
    send(state, { ...mention, mentions: [{ memberId: 'missing', version: 0 }] }),
  ).toThrow(/成员/)
  expect(commandSchema.safeParse({ ...chat, reviewerId: 'designer' }).success).toBe(false)
  expect(commandSchema.safeParse({ ...chat, mentions: [] }).success).toBe(false)
  expect(state.rooms[0]!.participants).toBeUndefined()
  expect(state.entries).toHaveLength(0)
  const master = { ...state, rooms: [{ ...state.rooms[0]!, kind: 'assistant' as const }] }
  expect(() => send(master, mention)).toThrow(/助理/)
  expect(() => send(master, { ...invite, participants: [...invite.participants] })).toThrow(/助理/)
})

test('引用只保存所选的原话，支持用户原文、回答中跨加粗的可见选区；拒绝伪造、过时和跨聊天引用', () => {
  const state = send(project(), { ...chat, text: '私信。请核对标点。' }, 'source')
  const parent = state.entries[0]!
  parent.status = 'done'
  parent.result = '不应外传。\n\n只用**浅灰**按钮。\n\n另一条私信'
  const quote = { entryId: 'source', version: 1, part: 'result' as const, text: '只用浅灰按钮' }
  const result = send(state, { ...mention, quote })
  for (const e of result.entries.slice(1)) {
    expect(e.quote).toEqual(quote)
    expect(JSON.stringify(e)).not.toContain('私信')
  }
  const q = { ...quote, part: 'text' as const, text: '核对标点' }
  expect(send(state, { ...chat, quote: q }).entries.at(-1)?.quote).toEqual(q)
  for (const bad of [
    { ...q, text: parent.result },
    { ...quote, version: 2 },
    { ...quote, text: '伪造的内容' },
  ])
    expect(() => send(state, { ...chat, quote: bad })).toThrow(/引用|更新/)
  const other = apply(state, { type: 'createRoom', name: '其他' }, 'other', 2)
  expect(() => send(other, { ...chat, roomId: 'other', quote })).toThrow()
})
