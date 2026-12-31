import { test, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { testRoom } from '../fixtures/agents.ts'
import { NotePanel } from '../src/ui/NotePanel.tsx'
import { chatSubmission, updateDraft } from '../src/ui/drafts.ts'
import { merge } from '../src/ui/live.ts'

test('置顶红线和共识独立显示，手机只读', () => {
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
})

test('原生提问随运行状态恢复，只关闭指定的请求', () => {
  const request = {
    type: 'userInput' as const,
    entryId: 'turn',
    requestId: 'second',
    prompt: { questions: [{ id: 'date', question: '何时交付？' }] },
  }
  const asked = merge({}, request)
  expect(asked.userInput).toEqual(request)
  const resumed = merge(asked, { type: 'resume', entryId: 'turn', text: '计划', steps: [] })
  const closed = { type: 'inputClosed' as const, entryId: 'turn', requestId: 'first' }
  expect(merge(resumed, closed).userInput).toEqual(request)
  const result = merge(resumed, { ...closed, requestId: 'second' })
  expect(result.userInput).toBeUndefined()
  expect(result.text).toBe('计划')
  // A phone may reconnect after the other device has already answered.
  const permission = merge(resumed, {
    type: 'permission', entryId: 'turn', requestId: 'permit', description: '允许修改吗？',
  })
  expect(permission.userInput).toBeUndefined()
  expect(merge(permission, request).permission).toBeUndefined()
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
