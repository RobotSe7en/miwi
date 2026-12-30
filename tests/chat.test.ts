import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { actorSession } from '../src/core/group-memory.ts'
import { lane, queueReport } from '../src/app/coordination.ts'
import { commandSchema } from '../src/app/requests.ts'
import type { Command, Entry, Snapshot, GroupPlan } from '../src/app/public.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { nextReady } from '../src/core/scheduling.ts'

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
  room.team = [
    { memberId: 'planner' },
    { memberId: 'coder' },
    { memberId: 'design' },
  ]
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
  const first = {...chat,newChatId,memberId:'design',recipientVersion:2}
  try {
    const initial = db.transact('init',s=>({...project(),revision:s.revision+1}))
    const submit = (command: Command, requestId = 'first') => db.transact(requestId,s=>({
      ...send(s,command,requestId),revision:s.revision+1,
    }),command)
    expect(()=>submit({...first,recipientVersion:1})).toThrow()
    expect(db.load()).toEqual(initial)
    const state = submit(first)
    expect(state.rooms).toHaveLength(2)
    expect(state.rooms[1]).toMatchObject({id:newChatId,leadId:'planner',team:initial.rooms[0]!.team,
      project:initial.rooms[0]!.project,chat:{memberId:'design',version:1}})
    expect(state.entries).toMatchObject([{roomId:newChatId,memberId:'design',id:'first'}])
    expect(submit(first)).toEqual(state)
    expect(()=>submit(first,'different')).toThrow(/已存在/)
  } finally { db.close() }
})

test('无目录项目可以直接建群，首次点名也只创建一个独立聊天', () => {
  const newChatId = crypto.randomUUID()
  for (const command of [{...invite,newChatId,version:1,participants:[...invite.participants]},{...chat,newChatId,mentions:[coder]}]) {
    const state = send(testRoom(),command)
    expect(state.rooms).toHaveLength(2)
    expect(state.rooms[0]?.chat).toBeUndefined()
    expect(state.rooms[1]).toMatchObject({id:newChatId,chat:{projectId:'home',version:2,participants:['planner','coder']}})
  }
})

test('在新聊天从成员入口首次私发，保留单聊标识，点名另一人仍能建群', () => {
  const newChatId = crypto.randomUUID()
  const first = {...chat,newChatId,memberId:'coder',contact:true as const}
  const privateChat = send(project(),first)
  expect(privateChat.entries[0]).toMatchObject({roomId:newChatId,memberId:'coder',post:{contact:true}})
  const group = send(project(),{...first,mentions:[coder,design]})
  expect(group.rooms[1]?.chat).toMatchObject({
    memberId: 'planner',
    participants: ['planner', 'coder', 'design'],
  })
  expect(group.entries[0]?.post?.group).toBe(true)
  expect(group.entries[0]?.post?.contact).toBeUndefined()
})

test('只标记手动点名的文字，正文中同名样例不亮起。位置错位时不能投递', () => {
  const text = '参考 @Codex，最终请 @Codex 评估'
  const start = text.lastIndexOf('@')
  const message = { ...chat, text, mentions: [{ ...coder, start }] }
  const state = send(project(), message)
  expect(state.entries[0]?.post?.mentions).toEqual([{ start, end: start + 6 }])
  expect(() => send(project(), { ...message, mentions: [{ ...coder, start: 1 }] })).toThrow()
})

test('尚未指派项目负责人也可以开新聊天，停用的非项目角色不会继续被选为收件人', () => {
  const state = project()
  const room = state.rooms[0]!
  room.leadId = ''
  room.team = undefined
  const next = apply(
    state,
    { type: 'createRoom', fromRoomId: room.id, name: '新聊天' },
    'new',
    5,
    room.project,
  )
  expect(next.rooms[1]!.chat).toMatchObject({ memberId: '', version: 1 })
  const selected = send(next, { type: 'setChat', roomId: 'new', version: 1, memberId: 'coder' })
  const archived = send(selected, { type: 'archive', version: 0, memberId: 'coder' })
  expect(archived.rooms[1]!.chat?.memberId).toEqual('')
})

test('双人群中一人停用后恢复单聊，剩余成员仍可切换收件人或重新组群', () => {
  const state = project()
  state.rooms[0]!.team = undefined
  const group = send(state, { ...invite, participants: [...invite.participants] })
  const archived = send(group, { type: 'archive', version: 0, memberId: 'coder' })
  const single = archived.rooms[0]!.chat!
  expect(single).toEqual({ memberId: 'planner', version: 2 })
  const chosen = send(archived, {
    type: 'setChat',
    roomId: 'home',
    memberId: 'design',
    version: single.version,
  })
  expect(chosen.rooms[0]!.chat).toEqual({ memberId: 'design', version: 3 })
  const again = send(chosen, {
    ...chat,
    memberId: 'design',
    mentions: [{ memberId: 'planner', version: 0 }],
  })
  expect(again.rooms[0]!.chat?.participants).toEqual(['design', 'planner'])
})

test('停用未被点名的群成员也会更新群范围，旧安排和排队发言不能继续执行', () => {
  const initial = project()
  initial.members.push({ ...initial.members[0]!, id: 'guest', name: '访客' })
  const group = send(initial, {
    ...invite,
    memberId: 'planner',
    participants: ['planner', 'coder', 'design', 'guest'],
  })
  const pending = send(group, mention)
  const archive = { type: 'archive', version: 0, memberId: 'guest' } as const
  expect(send(pending, archive).entries[0]?.status).toBe('stopped')
  const underway = chosen(pending, 'sent', jointly)
  expect(send(underway, archive).entries.map((e) => e.status)).toEqual([
    'done',
    'stopped',
    'stopped',
  ])
})

test('负责人没有被点名，换了模型后也需先确认群聊草稿', () => {
  const group = send(project(), {
    ...invite,
    participants: ['coder', 'planner', 'design'],
    memberId: 'planner',
  })
  const draft = { ...mention, memberId: 'coder', groupVersion: 1 }
  const changed = send(group, {
    type: 'savePersona',
    version: 0,
    memberId: 'planner',
    name: 'Antigravity',
    mode: 'edit',
    instructions: '',
    model: 'changed',
  })
  expect(() => send(changed, draft)).toThrow(/负责人/)
  expect(send(changed, { ...draft, groupVersion: 2 }).entries[0]?.memberId).toBe('planner')
})

test('已有群只保留一位成员后回到单聊。历史保留，旧群不能继续投递，重新组群不续接旧群上下文', () => {
  const group = send(project(), { ...chat, text: '@Codex 请看', mentions: [coder] })
  const single = send(
    group,
    { type: 'setChat', roomId: 'home', version: 1, memberId: 'coder', participants: ['coder'] },
    'single',
  )
  expect(single.rooms[0]?.chat).toEqual({ memberId: 'coder', version: 2 })
  const history = single.entries[0]!
  expect(history).toMatchObject({ text: '@Codex 请看', status: 'stopped' })
  expect(() =>
    send(single, { type: 'retry', roomId: 'home', entryId: history.id, version: history.version }),
  ).toThrow()
  const direct = send(single, { ...chat, memberId: 'coder' }, 'direct')
  expect(lane(direct.entries.at(-1)!)).toBe('native')
  const recreated = send(direct, { ...chat, text: '@Codex 一起聊', mentions: [coder] }, 'new')
  expect(recreated.rooms[0]?.chat).toMatchObject({ memberId: 'planner', version: 3 })
  expect(lane(history)).not.toBe(lane(recreated.entries.at(-1)!))
  for (const invalid of [{ memberId: 'coder', participants: ['planner'] }])
    expect(() => send(group, { type: 'setChat', roomId: 'home', version: 1, ...invalid })).toThrow()
  expect(() =>
    send(project(), {
      type: 'setChat',
      roomId: 'home',
      version: 0,
      memberId: 'coder',
      participants: ['coder'],
    }),
  ).toThrow()
})

test('同一项目的新聊天有独立收件人和上下文，不改变项目负责人，不复制上个群或草稿', () => {
  const state = send(project(), { ...invite, participants: [...invite.participants] })
  const created = apply(
    state,
    { type: 'createRoom', fromRoomId: 'home', name: '新聊天', memberId: 'design' },
    'side',
    3,
    state.rooms[0]!.project,
  )
  const room = created.rooms[1]!
  expect(room).toMatchObject({
    leadId: 'planner',
    chat: { memberId: 'design' },
    team: state.rooms[0]!.team,
  })
  expect(room.chat?.participants).toBeUndefined()
  const direct = send(created, { ...chat, roomId: room.id, memberId: 'design' })
  expect(direct.entries[0]).toMatchObject({ roomId: 'side', memberId: 'design', direct: true })
  expect(direct.rooms[0]!.chat).toEqual(state.rooms[0]!.chat)
  expect(direct.entries[0]?.grant).toBeUndefined()
})

const jointly: GroupPlan = { mode: 'discuss', workspace: true }
const separately: GroupPlan = { mode: 'separate', workspace: true }
const messageOnly: GroupPlan = { ...jointly, workspace: false }
const answersOnly: GroupPlan = { ...separately, workspace: false }
function chosen(state: Snapshot, id = 'sent', answer: GroupPlan | string = separately) {
  const entries = state.entries.map((e) =>
    e.id === id
      ? {
          ...e,
          status: 'done' as const,
          ...(typeof answer === 'string' ? { result: answer } : { plan: answer }),
        }
      : e,
  )
  return queueReport(
    { ...state, entries },
    entries.find((e) => e.id === id)!,
    6,
  )
}

test('多人消息交给群负责人选择协作方式，只有受邀者按点名顺序去重并参加，工作区冲突仍由调度模块处理', () => {
  const initial = send(project(), mention)
  expect(initial.rooms[0]).toMatchObject({
    leadId: 'planner',
    chat: { memberId: 'planner', participants: ['planner', 'coder', 'design'] },
  })
  expect(initial.entries).toHaveLength(1)
  expect(initial.entries[0]).toMatchObject({ role: 'arrange', memberId: 'planner', direct: true })
  expect(initial.entries[0]?.grant).toBeUndefined()
  expect(initial.entries[0]?.project).toBeUndefined()
  const s = chosen(initial)
  expect(s.entries.slice(1).map((e) => e.memberId)).toEqual(['coder', 'design'])
  const [, first, second] = s.entries
  for (const entry of s.entries.slice(1)) {
    expect(entry).toMatchObject({
      role: 'individual',
      direct: true,
      post: { id: 'sent', group: true },
    })
    expect(entry.grant).toBeUndefined()
    expect(lane(entry)).not.toBe('native')
    expect(lane(entry)).not.toBe('group')
  }
  expect(nextReady([{ ...first!, status: 'running' }, second!], s.members)).toBeUndefined()
  expect(send(s, chat, 'followup').entries.at(-1)).toMatchObject({
    memberId: 'planner',
    direct: true,
    post: { group: true },
  })
})

test('纯文字问题不用占用项目，同一项目的两位开发可以同时回答。重试也不获得额外的工作区', () => {
  for (const result of [answersOnly, messageOnly]) {
    const s = chosen(send(project(), mention), 'sent', result)
    const [, first, second] = s.entries
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    expect(first?.project).toBeUndefined()
    expect(second?.project).toBeUndefined()
    expect(nextReady([{ ...first!, status: 'running' }, second!], s.members)).toBe(second)
    const failed = { ...first!, status: 'failed' as const }
    const next = send(
      { ...s, entries: [s.entries[0]!, failed, second!] },
      {
        type: 'retry',
        roomId: 'home',
        entryId: failed.id,
        version: 1,
      },
      'retry',
    )
    expect(next.entries.at(-1)?.project).toBeUndefined()
  }
})

test.each([answersOnly, messageOnly])(
  '一次点名很多人时限制同时启动的程序，释放后按次序补位且不耽误无关聊天 %s',
  (choice) => {
    const state = project()
    const readers = Array.from({ length: 12 }, (_, i) => ({
      ...state.members[1]!,
      id: 'reader-' + i,
      name: '成员' + i,
    }))
    state.members.push(...readers)
    const many = chosen(
      send(state, { ...chat, mentions: readers.map((m) => ({ memberId: m.id, version: 0 })) }),
      'sent',
      choice,
    )
    const queue = many.entries.slice(1)
    expect(queue).toHaveLength(readers.length)
    const take = () => {
      const active = nextReady(queue, many.members)
      if (active) active.status = 'running'
      return active?.memberId
    }
    expect([take(), take(), take(), take()]).toEqual(readers.slice(0, 4).map((m) => m.id))
    expect(take()).toBeUndefined()
    const normal = send(state, chat, 'separate').entries.at(-1)!
    expect(nextReady([...queue, normal], many.members)).toBe(normal)
    queue[1]!.status = 'stopping'
    expect(take()).toBeUndefined()
    queue[1]!.status = 'stopped'
    expect(take()).toEqual(readers[4]?.id)
  },
)

test('项目讨论的追问沿用发言人原工作区并遵守调度，纯文字、换目录与重新构思不能获得新目录', () => {
  for (const mode of ['same', 'text', 'moved', 'alternative'] as const) {
    let s = chosen(send(project(), mention), 'sent', mode === 'text' ? messageOnly : jointly)
    const [, first, second] = s.entries
    s = chosen(chosen(s, first!.id, '方案甲'), second!.id, '方案乙')
    const host = s.entries.at(-1)!
    if (mode === 'moved') s.rooms[0]!.project = { kind: 'folder', root: '/elsewhere' }
    host.status = 'done'
    const next = queueReport(
      s,
      host,
      7,
      mode === 'alternative'
        ? { kind: 'alternative', memberId: 'coder' }
        : {
            kind: 'question',
            memberId: 'coder',
            text: '可以吗',
            quote: { entryId: second!.id, part: 'result', text: '方案乙', version: 2 },
          },
    )
    const answer = next.entries.at(-1)!
    const room = next.rooms[0]!
    if (mode === 'same') {
      expect(answer.project?.root).toBe('/repo')
      const queue = [{ ...second!, status: 'running' as const }, answer]
      expect(nextReady(queue, s.members)).toBeUndefined()
      expect(nextReady(queue, s.members, ['codex'])).toBe(answer)
    } else expect(answer.project).toBeUndefined()
    const previous = actorSession(first!, room, s.members[1]!, next.entries)
    const session = actorSession(answer, room, s.members[1]!, next.entries)
    if (mode === 'same' || mode === 'text')
      expect(session).toMatchObject({ key: previous!.key, append: true })
    else expect(session?.append).toBeFalsy()
    expect(answer.grant).toBeUndefined()
  }
})

test('整轮停止同时取消等待项目的后续发言，分别回答可以只停一个，其他消息不受影响', () => {
  for (const choice of [jointly, separately]) {
    const state = chosen(send(project(), mention), 'sent', choice)
    const first = state.entries[1]!
    first.status = 'running'
    const unrelated = send(state, { ...chat, text: '新的话题' }, 'other')
    const next = send(unrelated, {
      type: 'stop',
      entryId: first.id,
      roomId: 'home',
      version: first.version,
    })
    expect(next.entries.map((e) => e.status)).toEqual([
      'done',
      'stopping',
      choice === jointly ? 'stopped' : 'queued',
      'queued',
    ])
  }
})

test('群里只设一位负责人。未点名和点名本人直接由其回复，点名别人先交接，换负责人撤销旧安排', () => {
  const group = send(project(), {
    ...invite,
    memberId: 'planner',
    participants: ['planner', 'coder', 'design'],
  })
  expect(group.rooms[0]!.leadId).toBe('planner')
  expect(send(group, chat).entries[0]?.memberId).toBe('planner')
  expect(
    send(group, { ...chat, mentions: [{ memberId: 'planner', version: 0 }] }).entries[0]?.role,
  ).toBeUndefined()
  const before = send(group, { ...mention, mentions: [coder, coder], groupVersion: 1 })
  expect(before.entries[0]).toMatchObject({
    memberId: 'planner',
    role: 'arrange',
    post: { panel: { invited: [coder] } },
  })
  const after = send(before, { type: 'setLead', roomId: 'home', memberId: 'coder' })
  expect(after.entries[0]?.status).toBe('stopped')
  expect(() => send(after, { ...mention, groupVersion: 1 })).toThrow(/群/)
  expect(() =>
    send(after, { ...invite, participants: ['planner', 'coder'], memberId: 'design', version: 2 }),
  ).toThrow(/群/)
  expect(() =>
    send(after, { type: 'setChat', memberId: 'planner', version: 2, roomId: 'home' }),
  ).toThrow(/群/)
  expect(send(after, { ...mention, groupVersion: 2 }, 'fresh').entries.at(-1)?.memberId).toBe(
    'coder',
  )
})

test('新成员通过点名加入，不改变群负责人或现有成员的会话代次', () => {
  const group = send(project(), { ...invite, participants: ['planner', 'coder'] })
  expect(() =>
    send(group, { ...invite, memberId: 'planner', participants: ['planner', 'coder'] }),
  ).toThrow(/更新/)
  const expanded = send(group, { ...chat, mentions: [design], text: '@设计 请来看' })
  expect(expanded.entries[0]).toMatchObject({ memberId: 'planner', role: 'arrange' })
  expect(expanded.rooms[0]!.chat).toMatchObject({
    memberId: 'planner',
    version: 2,
    joined: { planner: 1, coder: 1, design: 2 },
  })
})

test('从群聊点击项目联系人仍是私聊，不继承群工具、收件人或上下文', () => {
  const group = send(project(), { ...invite, participants: [...invite.participants] })
  for (const memberId of ['planner', 'coder', 'design']) {
    const next = send(group, { ...chat, memberId, contact: true })
    expect(next.rooms[0]?.chat).toBe(group.rooms[0]!.chat)
    expect(next.entries[0]!.post?.group).toBeFalsy()
    expect(next.entries[0]!.post?.contact).toBe(true)
    const entry = next.entries[0]!
    expect(lane(entry)).not.toBe(lane({ ...entry, post: undefined }))
    expect(next.entries[0]?.memberId).toBe(memberId)
  }
  const mentioned = send(group, {
    ...mention,
    contact: true,
    memberId: 'design',
    mentions: [coder],
  })
  expect(mentioned.rooms[0]!.chat?.memberId).toBe('planner')
  expect(mentioned.rooms[0]!.chat?.participants).toContain('design')
  expect(mentioned.entries.map((e) => e.memberId)).toEqual(['planner'])
})

test('在联系人私聊里重复点名本人，不会把私信和引用转进已有的群或扩大成员范围', () => {
  const group = send(project(), { ...invite, participants: [...invite.participants] })
  for (const member of [coder, design]) {
    const contact = { ...chat, memberId: member.memberId, contact: true as const }
    const source = send(group, { ...contact, text: '仅供私下核对' }, 'source')
    const next = send(source, {
      ...contact,
      text: '请只看这一段',
      mentions: [member, member],
      quote: { entryId: 'source', version: 1, part: 'text', text: '私下核对' },
    })
    const entry = next.entries.at(-1)!
    expect.soft(next.rooms[0]?.chat).toBe(group.rooms[0]!.chat)
    expect.soft(entry.post?.contact).toBe(true)
    expect.soft(entry.post?.group).toBeFalsy()
    expect.soft(lane(entry)).toBe(lane(source.entries.at(-1)!))
    expect(entry.post?.quote?.text).toBe('私下核对')
    expect(() => send(source, { ...contact, mentions: [{ ...member, version: 999 }] })).toThrow(
      /已更新/,
    )
  }
  expect(() => send(group, { ...chat, contact: true, mentions: [coder], groupVersion: 0 })).toThrow(
    /群/,
  )
})

test.each([undefined, true] as const)(
  '普通聊天和单聊共享重试规则，旧尝试不会二次投递（单聊 %s）',
  (contact) => {
    const first = send(project(), { ...chat, contact }, 'first')
    const entry = first.entries[0]!
    entry.status = 'failed'
    const retry = {
      type: 'retry' as const,
      roomId: 'home',
      entryId: 'first',
      version: entry.version,
    }
    const next = send(first, retry, 'retry')
    expect(() => send(next, retry, 'again')).toThrow(/已重试/)
    next.entries[1]!.status = 'failed'
    expect(send(next, { ...retry, entryId: 'retry' }, 'next').entries).toHaveLength(3)
  },
)

test('群里移除的第三人不能被只点名此人的旧草稿重新加入', () => {
  const group = send(project(), { ...invite, participants: ['planner', 'coder', 'design'] })
  const original = group.rooms[0]!.chat!
  const one = { ...chat, mentions: [design], groupVersion: original.version }
  const updated = send(group, {
    ...invite,
    version: original.version,
    participants: ['planner', 'coder'],
  })
  expect(() => send(updated, one)).toThrow(/群/)
  expect(
    send(updated, { ...one, groupVersion: updated.rooms[0]!.chat!.version }).entries[0]!.memberId,
  ).toBe('planner')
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
  expect(state.rooms[0]!.chat).toBeUndefined()
  expect(state.entries).toHaveLength(0)
  const master = { ...state, rooms: [{ ...state.rooms[0]!, kind: 'coordinator' as const }] }
  expect(() => send(master, mention)).toThrow(/跨项目/)
  expect(() => send(master, { ...invite, participants: [...invite.participants] })).toThrow(
    /跨项目/,
  )
})

test('引用只保存所选的原话，支持用户原文、回答中跨加粗的可见选区；拒绝伪造、过时和跨聊天引用', () => {
  const state = send(project(), { ...chat, text: '私信。请核对标点。' }, 'source')
  const parent = state.entries[0]!
  parent.status = 'done'
  parent.result = '不应外传。\n\n只用**浅灰**按钮。\n\n另一条私信'
  const quote = { entryId: 'source', version: 1, part: 'result' as const, text: '只用浅灰按钮' }
  const result = send(state, { ...mention, quote })
  for (const e of result.entries.slice(1)) {
    expect(e.post?.quote).toEqual(quote)
    expect(JSON.stringify(e)).not.toContain('私信')
  }
  const q = { ...quote, part: 'text' as const, text: '核对标点' }
  expect(send(state, { ...chat, quote: q }).entries.at(-1)?.post?.quote).toEqual(q)
  for (const bad of [
    { ...q, text: parent.result },
    { ...quote, version: 2 },
    { ...quote, text: '伪造的内容' },
  ])
    expect(() => send(state, { ...chat, quote: bad })).toThrow(/引用|更新/)
  const other = apply(state, { type: 'createRoom', name: '其他' }, 'other', 2)
  expect(() => send(other, { ...chat, roomId: 'other', quote })).toThrow()
})

test('群聊成员和引用随同一事务保存，消息去重、单人重试和删除互不影响', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wim-chat-'))
  const file = join(dir, 'data')
  let db = new SQLiteStore(file)
  try {
    const state = send(project(), chat, 'before')
    state.entries[0]!.status = 'done'
    const cmd = {
      ...mention,
      quote: { entryId: 'before', version: 1, part: 'text' as const, text: '普通' },
    }
    db.transact('start', (s) => ({
      ...state,
      rooms: [...s.rooms, ...state.rooms],
      revision: s.revision + 1,
    }))
    const commit = () =>
      db.transact('sent', (s) => ({ ...send(s, cmd), revision: s.revision + 1 }), cmd)
    commit()
    const initial = db.transact('arrange', (s) => ({ ...chosen(s), revision: s.revision + 1 }))
    db.close()
    db = new SQLiteStore(file)
    expect(db.load()).toEqual(initial)
    expect(commit().entries).toHaveLength(4)
    expect(() => db.received('sent', { ...cmd, mentions: [coder] })).toThrow(/编号/)
    expect(() =>
      db.received('sent', { ...cmd, quote: { ...cmd.quote, text: '普通消息' } }),
    ).toThrow(/编号/)
    const disk = new DatabaseSync(file, { readOnly: true })
    try {
      const receipt = disk.prepare('SELECT operation FROM receipts WHERE id=?').get('sent')
      expect(receipt?.operation).not.toContain(cmd.quote.text)
    } finally {
      disk.close()
    }
    const failed = { ...initial.entries[3]!, status: 'failed' } as Entry
    const retry = send(
      { ...initial, entries: [...initial.entries.slice(0, 3), failed] },
      { type: 'retry', roomId: 'home', entryId: failed.id, version: 1 },
      'retry',
    )
    expect(retry.entries).toHaveLength(5)
    expect(retry.entries.at(-1)).toMatchObject({
      memberId: 'design',
      post: { id: 'sent', quote: cmd.quote },
    })
    db.transact('remove', (s) => {
      const idle = { ...s, entries: s.entries.map((e) => ({ ...e, status: 'stopped' as const })) }
      return {
        ...apply(idle, { type: 'deleteRoom', roomId: 'home' }, 'remove', 7),
        revision: s.revision + 1,
      }
    })
    db.close()
    db = new SQLiteStore(file)
    expect(db.load().entries).toEqual([])
    expect(db.load().rooms[0]?.chat).toBeUndefined()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
