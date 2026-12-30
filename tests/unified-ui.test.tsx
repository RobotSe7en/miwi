import { test, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { testRoom } from '../fixtures/agents.ts'
import { NotePanel } from '../src/ui/NotePanel.tsx'
import { QuestionReply } from '../src/ui/QuestionReply.tsx'
import { messageEntry } from '../src/core/chat.ts'
import { chatSubmission, updateDraft } from '../src/ui/drafts.ts'

test('置顶红线和共识独立显示，手机只读，提问可直接答复', () => {
  const state = testRoom()
  const room = state.rooms[0]!
  room.note = { locked: '不得提交', body: '测试覆盖', version: 1, updatedBy: 'user', updatedAt: 2 }
  const dispatch = async () => 'sent'
  for (const mobile of [false, true]) {
    const html = renderToStaticMarkup(<NotePanel room={room} mobile={mobile} dispatch={dispatch} />)
    expect(html).toContain('不得提交')
    expect(html).toContain('测试覆盖')
    expect(html.includes('保存笔记')).toBe(!mobile)
  }
  const entry = messageEntry(room, state.members[0]!, 'q', '继续吗', 1, [], { waitingUser: true })
  expect(
    renderToStaticMarkup(
      <QuestionReply entry={entry} question={entry.text} sender="甲" dispatch={dispatch} />,
    ),
  ).toContain('回复甲')
})
test('多人写入开关不留给单人或后续消息', () => {
  const s = testRoom()
  const mentions = s.members.map((m, i) => ({
    memberId: m.id,
    version: 0,
    start: i * 2,
    end: i * 2 + 1,
  }))
  const send = (n: number) =>
    chatSubmission(s.rooms[0]!, s.members[0], {
      text: '@ @ test',
      mentions: mentions.slice(0, n),
      allowWrite: true,
    })
  expect(send(1)?.allowWrite).toBeUndefined()
  expect(send(2)?.allowWrite).toBe(true)
})

test('允许修改只对确认过的名单和角色版本有效', () => {
  const s = testRoom()
  const mentions = s.members.map((m, i) => ({
    memberId: m.id,
    version: 0,
    start: i * 2,
    end: i * 2 + 1,
  }))
  const draft = { text: '@ @ test', mentions, allowWrite: true }
  const state = { drafts: { k: draft }, addresses: {} }
  const update = (tokens: typeof mentions) =>
    updateDraft(state, s.rooms[0]!, 'k', s.members[0], { ...draft, mentions: tokens }).drafts.k
      ?.allowWrite
  expect(update(mentions)).toBe(true)
  expect(update(mentions.slice(0, 1))).toBeFalsy()
  expect(update(mentions.map((m) => ({ ...m, version: 1 })))).toBeFalsy()
})
