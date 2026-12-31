import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import type { Member, Quotation } from '../src/app/public.ts'
import {
  reconcileAddress,
  clearSubmitted,
  forgetChat,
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
  focusRecipient,
  chatSubmission,
  hasMessage,
} from '../src/ui/drafts.ts'
import { insertMention } from '../src/ui/mentions.ts'
import { commandSchema } from '../src/app/requests.ts'

const fixture = testRoom()

test('删除聊天只清除对应的草稿和失效的引用，保留其他聊天的收件人和草稿文字', () => {
  const main = draftKey('room','')
  const dm = draftKey('dm','')
  const other = draftKey('other','')
  const state:ComposeState = {
    addresses:{dm:{focus:'coder'},room:{selected:'lead'}},
    drafts:{
      [main]:{text:'待删除'},
      [dm]:{text:'仍在编辑',quote:{entryId:'old',part:'text',text:'原文',version:1}},
      [other]:{text:'另一个项目'},
    },
  }
  const cleared = forgetChat(state,new Set(['room']),new Set(['old']))
  expect(cleared.drafts).toEqual({[dm]:{text:'仍在编辑'},[other]:state.drafts[other]})
  expect(cleared.addresses).toEqual({dm:state.addresses.dm})
  const project = forgetChat(state,new Set(['room','dm']),new Set())
  expect(project.drafts).toEqual({[other]:state.drafts[other]})
  expect(project.addresses).toEqual({})
})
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

test('从消息继续编辑时只提交显式选中的内容，不继承之前的会话选项', () => {
  const draft = { text: '继续看看', quote, unused: true }
  const command = chatSubmission(room, lead, draft)
  expect(command).toMatchObject({ text: draft.text, quote })
  expect(command).not.toHaveProperty('unused')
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
  const command = commandSchema.parse(chatSubmission(room, lead, prepared.drafts[pm]!))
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
  const master = { ...room, kind:'assistant' as const }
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
    kind:'group' as const,chatVersion:1,participants:[lead.id, 'another'],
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
    kind:'group' as const,chatVersion:2,participants:[lead.id, dev.id],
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
  expect.soft(chatSubmission(group, dev, other, true)?.chatVersion).toBe(0)
  const confirmed = confirmDraftVersions(other, group, dev, [lead, dev], true)
  expect(draftProblem(confirmed, group, dev, [lead, dev], true)).toBeUndefined()
  expect(chatSubmission(group, dev, confirmed, true)?.chatVersion).toBe(2)
})

test('在群聊所在项目里编辑失败的私信，仍然定位到该成员的私信草稿', () => {
  const group = {
    ...room,
    kind:'group' as const,chatVersion:1,participants:[lead.id, dev.id],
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
  const cmd = chatSubmission(room, lead, draft)!
  expect(commandSchema.parse(cmd)).toMatchObject({ memberId: lead.id, chatVersion: 0 })
  expect(cmd).not.toHaveProperty('replyMode')
  expect(
    chatSubmission(room, lead, { ...draft, mentions: mentions.slice(0, 1) }),
  ).not.toHaveProperty('replyMode')
  expect(chatSubmission(room, lead, { ...draft, text: '@甲 @乙 ' })).toBeUndefined()
  expect(chatSubmission(room, lead, { ...draft, text: '@甲 @乙 ', quote })).toBeDefined()
})

test('群负责人变更后，单人点名、多人点名和普通的群草稿都需要确认新的负责人', () => {
  const members = [lead, dev]
  const group = {
    ...room,
    kind:'group' as const,chatVersion:1,participants:[lead.id, dev.id],
  }
  const other = { ...group, leadId:dev.id,chatVersion:2 }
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
  expect(chatSubmission(other, lead, confirmed)?.chatVersion).toBe(2)
  expect(
    draftProblem({ ...draft, mentions: draft.mentions?.slice(0, 1) }, other, lead, members),
  ).toContain('群负责人')
  const unaddressed = editDraft(group, lead, { text: '继续之前的方案' })
  expect(draftProblem(unaddressed, other, dev, members)).toContain('群负责人')
  expect(destination(other, { selected: lead.id }).id).toBe(dev.id)
  expect(destination(other, { focus: lead.id }).id).toBe(lead.id)
})

test('旧草稿只点名被移除的人时，需要明确确认加回群，继续编辑仍然有效', () => {
  const third = { ...dev, id: 'third', name: '设计' }
  const members = [lead, dev, third]
  const group = {
    ...room,
    kind:'group' as const,chatVersion:1,participants:[lead.id, dev.id, third.id],
  }
  const smaller = {
    ...room,
    kind:'group' as const,participants: [lead.id, dev.id], chatVersion: 2,
  }
  const draft = editDraft(group, lead, {
    text: '@设计 核对',
    mentions: [{ memberId: 'third', start: 0, end: 3, version: 2 }],
  })
  const edited = editDraft(smaller, lead, { ...draft, text: draft.text + '时间' })
  expect(chatSubmission(smaller, lead, edited)?.chatVersion).toBe(1)
  expect(draftProblem(edited, smaller, lead, members)).toMatch(/加入群/)
  const confirmed = confirmDraftVersions(edited, smaller, lead, members)
  expect(draftProblem(confirmed, smaller, lead, members)).toBeUndefined()
  expect(chatSubmission(smaller, lead, confirmed)?.chatVersion).toBe(2)
})

test('切回草稿时保留点名和引用，已移除或改名的收件人不能误发', () => {
  const draft = {
    text: '@Codex 确认',
    mentions: [{ start: 0, end: 6, memberId: dev.id, version: 2 }],
    quote,
  }
  const group = updateDraft(state, room, pm, lead, draft)
  const contact = focusRecipient(group, room, dev)
  const back = focusRecipient(contact, room)
  const restored = back.drafts[destination(room, back.addresses[room.id]).key]!
  expect(restored).toMatchObject(draft)
  expect(draftProblem(restored, room, lead, [lead])).toMatch(/点名/)
  expect(draftProblem(restored, room, lead, [lead, { ...dev, name: '新名字' }])).toMatch(/点名/)
  expect(draftProblem(restored, room, lead, [lead, version(dev, 3)])).toMatch(/更新/)
  expect(draftProblem(restored, room, lead, [lead, dev])).toBeUndefined()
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

test('发送多人草稿时保留点名、正文和选段', () => {
  const first = insertMention({ text: '@An' }, { start: 0, end: 3 }, lead)
  const { text, mentions } = insertMention(first, { start: first.caret, end: first.caret }, dev)
  expect(hasMessage({ text, mentions })).toBe(false)
  const typed = { text: text + '再算一次', mentions, quote }
  const command = commandSchema.parse(chatSubmission(room, lead, typed))
  expect(command).toMatchObject({
    text: typed.text,
    quote,
    mentions: [
      { memberId: lead.id, start: 0 },
      { memberId: dev.id, start: 13 },
    ],
  })
})

test('尚未设置项目负责人时仍可点名单个收件人，转为群聊需先指定负责人', () => {
  const empty = { ...room, leadId: '' }
  const mention = { memberId: dev.id, version: 2, start: 0, end: dev.name.length + 1 }
  const draft = { text: '@' + dev.name + ' 请检查', mentions: [mention] }
  expect(draftProblem(draft, empty, undefined, [dev])).toBeUndefined()
  expect(chatSubmission(empty, undefined, draft)?.memberId).toBe(dev.id)
  expect(draftProblem(draft, empty, lead, [dev, lead])).toContain('项目负责人')
})

test('新草稿首次点名群外角色也须确认加入，换人后重新确认', () => {
  const third = { ...dev, id: 'third', name: '设计' }
  const fourth = { ...dev, id: 'fourth', name: '开发' }
  const members = [lead, dev, third, fourth]
  const group = { ...room, kind: 'group' as const, participants: [lead.id, dev.id], chatVersion: 1 }
  const draft = editDraft(group, lead, {
    text: '@设计 看看',
    mentions: [{ memberId: third.id, start: 0, end: 3, version: 2 }],
  })
  expect(draftProblem(draft, group, lead, members)).toMatch(/设计.*加入群/)
  const confirmed = confirmDraftVersions(draft, group, lead, members)
  expect(draftProblem(confirmed, group, lead, members)).toBeUndefined()
  const other = {
    ...confirmed,
    text: '@开发 看看',
    mentions: [{ memberId: fourth.id, start: 0, end: 3, version: 2 }],
  }
  expect(draftProblem(other, group, lead, members)).toMatch(/开发.*加入群/)
})
