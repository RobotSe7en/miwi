import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import type { Entry, Member, Quotation } from '../src/app/public.ts'
import {
  reconcileAddress,
  clearSubmitted,
  confirmDraftVersions,
  destination,
  draftKey,
  draftProblem,
  draftIndicators,
  draftSlots,
  draftRoomIds,
  editDraft,
  pickRecipient,
  resumeDraft,
  updateDraft,
  type ComposeState,
  restoreDrafts,
  storeDrafts,
  chatSubmission,
  hasMessage,
} from '../src/ui/drafts.ts'
import { insertMention } from '../src/ui/mentions.ts'
import { storedDraftsSchema, commandSchema } from '../src/app/requests.ts'

const fixture = testRoom()
const room = { ...fixture.rooms[0]!, team: fixture.members.map((m) => ({ memberId: m.id })) }
const version = (member: Member, version: number) => ({
  ...member,
  persona: { version, originalName: member.name, instructions: '核对' },
})
const lead = fixture.members[0]!
const dev = version(fixture.members[1]!, 2)
const quote: Quotation = { entryId: 'reply', version: 2, part: 'result', text: '答复' }
const original = { text: '开发旧稿', quote, recipientVersion: 1, recipientId: dev.id }
const pm = draftKey(room.id, '')
const slot = draftKey(room.id, dev.id)
const state: ComposeState = { addresses: {}, drafts: { [slot]: original } }

test('旧群草稿恢复正文和引用，不再暗中另开会话或仅凭旧选项显示草稿', () => {
  const saved = storedDraftsSchema.parse({
    [pm]: { text: '继续看看', refs: ['M1'], context: 'independent' },
    [slot]: { text: '', context: 'fresh' },
  })
  const drafts = restoreDrafts(saved, [room], [])
  expect(drafts[slot]).toBeUndefined()
  expect(drafts[pm]).toEqual({ text: '继续看看', refs: ['M1'] })
  expect(chatSubmission(room, lead, false, saved[pm]!)).not.toHaveProperty('context')
})

test('下方选角色保持草稿和引用，@ 只绑定输入中的文字，不替换草稿或默认对象', () => {
  const d = updateDraft(state, room, pm, lead, { text: '之前 @', quote })
  const bound = insertMention(d.drafts[pm]!, { start: 3, end: 4 }, dev)
  const prepared = updateDraft(d, room, pm, lead, {
    ...d.drafts[pm]!,
    text: bound.text + '请确认',
    mentions: bound.mentions,
  })
  expect(destination(room, prepared.addresses.home)).toEqual({
    id: lead.id,
    key: pm,
    direct: false,
  })
  expect(prepared.drafts[slot]).toBe(original)
  const command = commandSchema.parse(chatSubmission(room, lead, false, prepared.drafts[pm]!))
  expect(command).toMatchObject({
    text: '之前 @Codex 请确认',
    memberId: lead.id,
    mentions: [{ memberId: dev.id, version: 2 }],
    quote,
  })
  expect(command).not.toHaveProperty('reviewerId')
  const chosen = pickRecipient(d, room, dev)
  expect(destination(room, chosen.addresses.home)).toMatchObject({ id: dev.id, key: pm })
  expect(chosen.drafts[pm]).toMatchObject({ text: '之前 @', recipientVersion: 2, quote })
  expect(chosen.drafts[slot]).toBe(original)
  const sent = clearSubmitted(prepared, room, {}, prepared.drafts[pm]!)
  expect(sent.drafts[slot]).toBe(original)
  expect(sent.drafts[pm]).toBeUndefined()
  expect(clearSubmitted(prepared, room, {}, d.drafts[pm]!)).toBe(prepared)
})

test('主体不同的直聊、普通聊天与小维草稿分开，版本改变后不能静默转发', () => {
  const master = { ...room, kind: 'coordinator' as const }
  expect(destination(master, { focus: dev.id, selected: dev.id })).toEqual({
    id: lead.id,
    key: draftKey(room.id, lead.id),
    direct: false,
  })
  const focused = { focus: dev.id }
  expect(destination(room, focused)).toEqual({ id: dev.id, key: slot, direct: true })
  const newer = editDraft(room, dev, { ...original, text: '改字' })
  expect(draftProblem(newer, room, dev)).toMatch(/已更新/)
  expect(draftProblem(confirmDraftVersions(newer, room, dev), room, dev)).toBeUndefined()
  const other = { ...room, leadId: dev.id }
  const main = updateDraft(state, room, pm, lead, { text: '只发给原项目负责人' })
  expect(reconcileAddress(room, other, [lead, dev], main.drafts, {})).toMatchObject({
    selected: lead.id,
  })
  const retired = { ...room, team: [{ memberId: lead.id }] }
  expect(reconcileAddress(room, retired, [lead, dev], {}, focused).focus).toBeUndefined()
  expect(reconcileAddress(room, retired, [lead, dev], state.drafts, focused).focus).toBe(dev.id)
  expect(draftProblem({ ...newer, assigned: true }, retired, dev)).toMatch(/移出/)
  expect(draftProblem(newer, room, undefined)).toMatch(/不可用/)
  expect(resumeDraft(main, room, dev, { text: '不要覆盖' })).toBe(main)
})

test('私聊下方切换联系人打开对方自己的草稿，不移交当前选段或点名', () => {
  const group = {
    ...room,
    chat: { memberId: lead.id, version: 1, participants: [lead.id, 'another'] },
  }
  const initial: ComposeState = {
    addresses: { home: { focus: dev.id } },
    drafts: { [slot]: original, [pm]: { text: '留在群中' } },
  }
  const focused = pickRecipient(initial, group, lead)
  expect(destination(group, focused.addresses.home)).toEqual({
    key: draftKey(room.id, lead.id),
    id: lead.id,
    direct: false,
  })
  expect(focused.drafts).toBe(initial.drafts)
  expect(pickRecipient(focused, group, dev).drafts[slot]).toBe(original)
  expect(draftProblem(editDraft(group, dev, { text: '草稿' }), group, dev, [lead, dev])).toMatch(
    /群聊成员/,
  )
  expect(
    draftProblem(editDraft(group, dev, { text: '私聊' }), group, dev, [lead, dev], true),
  ).toBeUndefined()
})

test('私聊点名他人时标记目标群的版本，群聊变化后需要确认，继续私聊不受影响', () => {
  const base = { ...state, addresses: { home: { focus: dev.id } } }
  const group = {
    ...room,
    chat: { memberId: lead.id, version: 2, participants: [lead.id, dev.id] },
  }
  const makeDraft = (m: Member) =>
    updateDraft(base, room, slot, dev, {
      text: '@' + m.name + ' 请核对',
      quote,
      mentions: [
        { memberId: m.id, start: 0, end: m.name.length + 1, version: m.persona?.version ?? 0 },
      ],
    }).drafts[slot]!
  const self = makeDraft(dev)
  expect(draftProblem(self, group, dev, [lead, dev], true)).toBeUndefined()
  const other = makeDraft(lead)
  expect.soft(draftProblem(other, group, dev, [lead, dev], true)).toMatch(/群/)
  expect.soft(chatSubmission(group, dev, true, other, true)?.groupVersion).toBe(0)
  const confirmed = confirmDraftVersions(other, group, dev, [lead, dev], true)
  expect(draftProblem(confirmed, group, dev, [lead, dev], true)).toBeUndefined()
  expect(chatSubmission(group, dev, true, confirmed, true)?.groupVersion).toBe(2)
})

test('在群聊所在项目里编辑失败的私信，仍然定位到该成员的私信草稿', () => {
  const group = {
    ...room,
    chat: { memberId: lead.id, version: 1, participants: [lead.id, dev.id] },
  }
  const result = resumeDraft(
    { addresses: {}, drafts: {} },
    group,
    dev,
    { text: '修改后续发', quote },
    true,
  )
  expect(result.addresses.home?.focus).toBe(dev.id)
  expect(result.drafts[slot]).toMatchObject({ text: '修改后续发', quote })
  expect(result.drafts[pm]).toBeUndefined()
})

test('点名多人无须选择回复方式，保留建群时的收件人，只有名字时不误发', () => {
  const text = '@甲 @乙 请看'
  const mentions = [
    { memberId: lead.id, start: 0, end: 2, version: 0 },
    { memberId: dev.id, start: 3, end: 5, version: 2 },
  ]
  const draft = { text, mentions }
  const cmd = chatSubmission(room, lead, false, draft)!
  expect(commandSchema.parse(cmd)).toMatchObject({ memberId: lead.id, groupVersion: 0 })
  expect(cmd).not.toHaveProperty('replyMode')
  expect(
    chatSubmission(room, lead, false, { ...draft, mentions: mentions.slice(0, 1) }),
  ).not.toHaveProperty('replyMode')
  expect(chatSubmission(room, lead, false, { ...draft, text: '@甲 @乙 ' })).toBeUndefined()
  expect(chatSubmission(room, lead, false, { ...draft, text: '@甲 @乙 ', quote })).toBeDefined()
})

test('群负责人变更后，单人点名、多人点名和普通的群草稿都需要确认新的负责人', () => {
  const members = [lead, dev]
  const group = {
    ...room,
    chat: {
      memberId: lead.id,
      participants: [lead.id, dev.id],
      version: 1,
    },
  }
  const other = { ...room, chat: { ...group.chat, memberId: dev.id, version: 2 } }
  const draft = editDraft(group, lead, {
    text: '@' + lead.name + ' @' + dev.name + ' 核对',
    mentions: [
      { memberId: lead.id, start: 0, end: lead.name.length + 1, version: 0 },
      {
        memberId: dev.id,
        start: lead.name.length + 2,
        end: lead.name.length + 3 + dev.name.length,
        version: 2,
      },
    ],
  })
  expect(draftProblem(draft, other, lead, members)).toContain('群负责人')
  const confirmed = confirmDraftVersions(draft, other, lead, members)
  expect(draftProblem(confirmed, other, lead, members)).toBeUndefined()
  expect(chatSubmission(other, lead, false, confirmed)?.groupVersion).toBe(2)
  expect(
    draftProblem({ ...draft, mentions: draft.mentions?.slice(0, 1) }, other, lead, members),
  ).toContain('群负责人')
  const unaddressed = editDraft(group, lead, { text: '继续之前的方案' })
  expect(draftProblem(unaddressed, other, dev, members)).toContain('群负责人')
  expect(destination(other, { selected: lead.id }).id).toBe(dev.id)
  expect(destination(other, { focus: lead.id }).id).toBe(lead.id)
})

test('旧草稿只点名被移除的人时，需要明确确认加回群，继续编辑或重开仍然有效', () => {
  const third = { ...dev, id: 'third', name: '设计' }
  const members = [lead, dev, third]
  const group = {
    ...room,
    chat: {
      memberId: lead.id,
      participants: [lead.id, dev.id, third.id],
      version: 1,
    },
  }
  const smaller = {
    ...room,
    chat: { ...group.chat, participants: [lead.id, dev.id], version: 2 },
  }
  const draft = editDraft(group, lead, {
    text: '@设计 核对',
    mentions: [{ memberId: 'third', start: 0, end: 3, version: 2 }],
  })
  const edited = editDraft(smaller, lead, { ...draft, text: draft.text + '时间' })
  expect(chatSubmission(smaller, lead, false, edited)?.groupVersion).toBe(1)
  expect(draftProblem(edited, smaller, lead, members)).toMatch(/加入群/)
  const confirmed = confirmDraftVersions(edited, smaller, lead, members)
  expect(draftProblem(confirmed, smaller, lead, members)).toBeUndefined()
  expect(chatSubmission(smaller, lead, false, confirmed)?.groupVersion).toBe(2)
})

test('加密草稿保留点名坐标、目标版本和明确选择的原话，失效引用与改名不能误发', () => {
  const saved = {
    [pm]: {
      text: '@Codex 确认',
      mentions: [{ start: 0, end: 6, memberId: dev.id, version: 2 }],
      quote,
    },
  }
  expect(storedDraftsSchema.parse(saved)).toEqual(saved)
  const source = {
    id: 'reply',
    roomId: room.id,
    status: 'done',
    result: '答复。私有内容',
    version: 2,
  } as Entry
  const valid = restoreDrafts(saved, [room], [source])
  expect(storeDrafts(valid)).toEqual(saved)
  const stale = restoreDrafts(saved, [room], [])[pm]!
  expect(draftProblem(stale, room, lead)).toMatch(/引用/)
  expect(chatSubmission(room, lead, false, stale)).toBeUndefined()
  expect(draftProblem(valid[pm]!, room, lead, [lead])).toMatch(/点名/)
  expect(draftProblem(valid[pm]!, room, lead, [lead, version(dev, 3)])).toMatch(/更新/)
  expect(draftProblem(valid[pm]!, room, lead, [lead, dev])).toBeUndefined()
  expect(storeDrafts({ [pm]: stale })).toEqual(saved)
})
test('仅正文变化时复用草稿房间集合', () => {
  const rooms = draftRoomIds(state.drafts)
  expect(draftRoomIds({ [slot]: { text: '改字' }, [pm]: original }, rooms)).toBe(rooms)
  expect(draftRoomIds({ [draftKey('other', dev.id)]: original }, rooms)).toEqual(['other'])
})

test('草稿标记只携带归属，排除正在编辑的槽位，保留同项目其他成员与其他会话', () => {
  const drafts = {
    [pm]: original,
    [draftKey('home', dev.id)]: { text: '', quote },
    [draftKey('other', lead.id)]: original,
    [draftKey('empty', dev.id)]: { text: '' },
  }
  const marks = draftIndicators(draftSlots(drafts), pm)
  expect(marks.hasSlotDraft('home', lead.id)).toBe(false)
  expect(marks.hasSlotDraft('home', dev.id)).toBe(true)
  expect(marks.hasProjectDraft([{ room: { id: 'home' } }])).toBe(true)
  expect(marks.hasProjectDraft([{ room: { id: 'empty' } }])).toBe(false)
  expect(marks.hasSlotDraft('other', lead.id)).toBe(true)
  expect(draftIndicators(draftSlots({ [pm]: original }), pm).draftRooms).toEqual([])
  expect([...draftSlots(drafts)]).toEqual([
    pm,
    draftKey('home', dev.id),
    draftKey('other', lead.id),
  ])
})

test('合并连续输入，关闭刷写最新版本，写入和清空失败均阻止关闭', async () => {
  const { DraftWriter } = await import('../src/ui/useDrafts.ts')
  let saved = false
  const writes: number[] = []
  const writer = new DraftWriter(async (seq) => {
    writes.push(seq)
    return { saved }
  })
  writer.change({ [pm]: { text: '一' } })
  writer.change({ [pm]: { text: '一二' } })
  expect(writes).toEqual([])
  expect(await writer.flush()).toBe(false)
  expect(writes).toHaveLength(1)
  saved = true
  expect(await writer.flush()).toBe(true)
  await writer.flush()
  expect(writes).toEqual([1, 2])
  saved = false
  writer.change({})
  expect(writes).toEqual([1, 2, 3])
  expect(await writer.flush()).toBe(false)
  expect(await writer.flush()).toBe(false)
  saved = true
  expect(await writer.flush()).toBe(true)
})

test('旧保存晚于清空回执时关闭无需丢失警告', async () => {
  const { DraftWriter } = await import('../src/ui/useDrafts.ts')
  let finish!: (r: { saved: boolean }) => void
  const first = new Promise<{ saved: boolean }>((resolve) => {
    finish = resolve
  })
  const writer = new DraftWriter(async (seq) => (seq === 1 ? first : { saved: true }))
  writer.change({ [slot]: original })
  const closing = writer.flush()
  writer.change({})
  await writer.flush()
  finish({ saved: false })
  expect(await closing).toBe(true)
})
test('部分删除失败也要阻止关闭', async () => {
  const { DraftWriter } = await import('../src/ui/useDrafts.ts')
  const writer = new DraftWriter(async (seq) => ({ saved: seq === 1 }))
  writer.change({ [slot]: original, [pm]: { text: '另一位' } })
  expect(await writer.flush()).toBe(true)
  writer.change({ [slot]: original }, true)
  expect(await writer.flush()).toBe(false)
})
test('从未保存的输入又清空，关闭无需警告', async () => {
  const { DraftWriter } = await import('../src/ui/useDrafts.ts')
  const writer = new DraftWriter(async () => ({ saved: false }))
  writer.change({ [pm]: { text: '临时' } })
  writer.change({})
  expect(await writer.flush()).toBe(true)
})

test('读取暂败仍可编辑，原地重试保留新输入和主动清空，仅恢复未触碰原稿并写回', async () => {
  const { connectDrafts } = await import('../src/ui/useDrafts.ts')
  const extra = draftKey(room.id, lead.id)
  let current: ComposeState = { addresses: {}, drafts: {} }
  let failed = false,
    attempts = 0
  let flush!: () => Promise<boolean>
  const writes: unknown[] = []
  const data = {
    [pm]: { text: '项目负责人稿' },
    [slot]: { text: '开发稿' },
    [extra]: { text: '提案' },
  }
  const session = connectDrafts(
    {
      async load() {
        if (++attempts === 1) throw Error('暂时不可读')
        return attempts === 2 ? { failed: true, data: {}, seq: 7 } : { failed: false, data, seq: 7 }
      },
      async save(seq, drafts) {
        writes.push([seq, drafts])
        return { saved: true }
      },
      onFlush(handler) {
        flush = handler
        return () => {}
      },
    },
    () => ({ rooms: [room], entries: [], ...current }),
    (next) => {
      current = next
    },
    (value) => {
      failed = value
    },
  )
  await flush()
  expect(failed).toBe(true)
  const edit = (key: string, text: string) => {
    const previous = current.drafts
    current = updateDraft(current, room, key, key === pm ? lead : dev, { text })
    session.change(previous, current.drafts, !text, key)
  }
  edit(slot, '临时')
  edit(slot, '')
  await session.retryDraftLoad()
  expect(failed).toBe(true)
  expect(writes).toEqual([])
  const pending = session.retryDraftLoad()
  edit(pm, '新输入')
  await pending
  expect(failed).toBe(false)
  expect(await flush()).toBe(true)
  expect(current.drafts[pm]?.text).toBe('新输入')
  expect(current.drafts[slot]).toBeUndefined()
  expect(current.drafts[extra]?.text).toBe('提案')
  expect(writes).toEqual([[8, current.drafts]])
  session.dispose()
})

test('多人草稿恢复后保留点名、正文和选段', () => {
  const first = insertMention({ text: '@An' }, { start: 0, end: 3 }, lead)
  const { text, mentions } = insertMention(first, { start: first.caret, end: first.caret }, dev)
  expect(hasMessage({ text, mentions })).toBe(false)
  const typed = { text: text + '再算一次', mentions, quote }
  const data = storedDraftsSchema.parse(storeDrafts({ [pm]: typed }))
  const command = commandSchema.parse(chatSubmission(room, lead, false, data[pm]!))
  expect(command).toMatchObject({
    text: typed.text,
    quote,
    mentions: [
      { memberId: lead.id, start: 0 },
      { memberId: dev.id, start: 13 },
    ],
  })
})
