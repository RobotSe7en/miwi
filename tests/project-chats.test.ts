import { expect, test, vi } from 'vitest'
import { apply } from '../src/app/commands.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import type { Entry, Room, Snapshot } from '../src/app/public.ts'
import { testRoom } from '../fixtures/agents.ts'
import { projectChats } from '../src/app/project-chats.ts'
import { canCoordinate } from '../src/app/lead.ts'
import { lane } from '../src/app/coordination.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'

function example() {
  const s = testRoom()
  const room = s.rooms[0]!
  room.name = '文库'
  s.rooms.unshift({ ...initialSnapshot().rooms[0]!, leadId: 'planner', name: '阿维' })
  s.rooms.push(
    {
      ...room,
      id: 'team',
      title: '索引方案',
      chat: {
        projectId: 'home',
        memberId: 'coder',
        version: 4,
        participants: ['planner', 'coder'],
      },
    },
    {
      ...room,
      id: 'new',
      title: '导入检查',
      chat: { projectId: 'home', memberId: 'coder', version: 1 },
    },
    {
      ...room,
      id: 'other',
      name: '财务',
      project: { kind: 'folder', root: '/private/user/secret/财务' },
    },
    { ...room, id: 'otherAssistant', kind: 'coordinator', name: '小维', coordinated: ['new'] },
  )
  function row(
    id: string,
    roomId: string,
    text: string,
    result: string,
    extra: Partial<Entry> = {},
  ) {
    const at = s.entries.length * 1000
    s.entries.push({
      id,
      roomId,
      text,
      result,
      memberId: 'coder',
      createdAt: at,
      updatedAt: at,
      status: 'done',
      version: 3,
      error: '',
      ...extra,
    })
  }
  row('private-id', 'home', '我们何时定的版本？', '单聊约定周五冻结', {
    post: { id: 'private-id', contact: true },
    direct: true,
  })
  row('open', 'new', '最近导入的变化', '新增 CSV 格式', { direct: true })
  row('other-secret', 'other', '文库之外的秘密', '总账三千')
  row('hidden', 'otherAssistant', '其他助理内容', '不可见', { memberId: 'planner' })
  row('owner', 'coordinator', '自己的对话', '无需加入项目检索', { memberId: 'planner' })
  const panel = {
    rootId: 'meet',
    ownerId: 'coder',
    ownerVersion: 0,
    invited: [
      { memberId: 'planner', version: 0 },
      { memberId: 'coder', version: 0 },
    ],
  }
  const post = { id: 'meet', panel, group: true, groupVersion: 2 }
  row('meet', 'team', '请一起确认存储', '讨论（仅消息）', { role: 'arrange', post })
  row('view', 'team', '', '用 **SQLite**', { role: 'opinion', post })
  row('view-two', 'team', '', '我建议使用 JSON', { role: 'opinion', memberId: 'planner', post })
  row('finish', 'team', '', '结论是 SQLite，迁移前备份', { role: 'moderate', post })
  row('error', 'team', '未完成的校对', '未完成的输出', {
    status: 'failed',
    error: '私有目录和异常',
  })
  row('inflight', 'team', '复核安全性', '不稳定的中途结论', { status: 'running' })
  return s
}

function begin(
  roomId = 'home',
  source = example(),
  memberId = 'planner',
  changes: Partial<Entry> = {},
) {
  let state = apply(
    source,
    {
      type: 'chat',
      text: '查阅上周的结论',
      roomId,
      memberId,
      contact: source.rooms.find((r) => r.id === roomId)?.kind ? undefined : true,
    },
    'current',
    60000,
  )
  const entry = state.entries.at(-1)!
  Object.assign(entry, { status: 'running' }, changes)
  const events = vi.fn()
  const controller = new AbortController()
  const history = projectChats(entry, () => state, controller.signal, events)
  return {
    entry,
    history,
    events,
    controller,
    load: () => state,
    change: (next: Snapshot) => {
      state = next
    },
  }
}

test('直接问项目负责人即可查看同项目普通聊天、带标题的群和成员单聊，不需要配置第二个成员', () => {
  const { history: h, events } = begin()
  const listing = JSON.parse(h!.list({}))
  expect(listing.chats).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        title: '索引方案',
        kind: '群聊',
        owner: 'Codex',
        participants: ['Antigravity', 'Codex'],
      }),
      expect.objectContaining({ title: '导入检查', kind: '聊天' }),
      expect.objectContaining({ kind: '单聊', participants: ['Codex'] }),
    ]),
  )
  expect(JSON.stringify(listing)).not.toMatch(
    /其他助理内容|财务|不可见|三千|私有目录|单聊约定|secret|确认存储|private-id/,
  )
  const found = JSON.parse(h!.search({ query: '周五' })).hits
  expect(found).toHaveLength(1)
  const answer = h!.read({ chatId: found[0].chatId, at: found[0].at })
  expect(answer).toContain('单聊约定周五冻结')
  expect(answer).toContain('我们何时定的版本')
  expect(answer).not.toMatch(/总账|备份|CSV/)
  expect(JSON.stringify(events.mock.calls)).not.toContain('周五冻结')
  expect(JSON.stringify(events.mock.calls)).toContain('private-id')
  const chat = listing.chats.find((item: { kind: string }) => item.kind === '群聊')
  const group = h!.read({ chatId: chat.chatId })
  expect(group).toContain('结论是 SQLite')
  expect(group).toContain('讨论结论')
  expect(group).toContain('Antigravity')
  expect(group).toContain('独立意见')
  expect(group).not.toMatch(/私有目录|未完成的输出|不稳定的中途|仅消息|单聊约定|查阅上周/)
  expect(JSON.parse(h!.search({ query: 'sqlite' })).hits).toHaveLength(2)
  expect(JSON.parse(h!.search({ query: '请一起确认存储' })).hits).toHaveLength(1)
  expect(JSON.parse(h!.search({ query: '总账' })).hits).toHaveLength(0)
})

test('内置助理改名后仍能查未勾选项目；自建同名助理仅能查获准的项目，不能查询其他助理', () => {
  const all = begin('coordinator')
  const scoped = begin('otherAssistant')
  const h = all.history!
  const actions = leadActions(undefined, h)
  expect(actions.map((a) => a.name)).toEqual([
    'list_project_chats',
    'search_project_messages',
    'read_project_chat',
  ])
  expect(h.list({})).not.toMatch(/\/private|可见|其他助理内容/)
  const hits = JSON.parse(h.search({ query: '总账', project: '财务' })).hits
  expect(hits[0]).toMatchObject({ project: '财务', author: 'Codex' })
  expect(h.read({ chatId: hits[0].chatId, at: hits[0].at })).toContain('总账三千')
  expect(h.search({ query: '冻结' })).toContain('周五冻结')
  expect(scoped.history!.list({})).not.toContain('财务')
  expect(scoped.history!.search({ query: '冻结' })).toContain('周五冻结')
  expect(() => scoped.history!.read({ chatId: hits[0].chatId })).toThrow()
  const cancelled = apply(
    scoped.load(),
    { type: 'setScope', roomId: 'otherAssistant', projects: [] },
    'cancel',
    100,
  )
  scoped.change(
    apply(
      cancelled,
      { type: 'setScope', roomId: 'otherAssistant', projects: ['new'] },
      'again',
      101,
    ),
  )
  expect(() => scoped.history!.search({ query: '冻结' })).toThrow()
})

test('项目成员、群负责人、代办转入和受托复核都不能借用项目负责人的身份获取工具', () => {
  expect(begin('home', example(), 'coder').history).toBeUndefined()
  expect(begin('home', example(), 'planner', { direct: true }).history).toBeUndefined()
  expect(
    begin('home', example(), 'planner', { post: { id: 'e', group: true } }).history,
  ).toBeUndefined()
  expect(begin('home', example(), 'planner', { role: 'review' }).history).toBeUndefined()
  expect(
    begin('home', example(), 'planner', { relay: { phase: 'dispatch' } as Entry['relay'] }).history,
  ).toBeUndefined()
  const local = apply(
    example(),
    { type: 'setLead', roomId: 'team', memberId: 'coder' },
    'override',
    100,
  )
  expect(begin('team', local, 'coder').history).toBeUndefined()
})

test('仅此聊天调整分工后，单独找原项目负责人仍能查原文，不能替这条聊天的负责人派活', () => {
  const state = apply(
    example(),
    { type: 'setLead', roomId: 'team', memberId: 'coder' },
    'local',
    100,
  )
  const local = begin('team', state, 'planner')
  const room = local.load().rooms.find((r) => r.id === 'team')!
  expect(local.entry.direct).toBe(true)
  expect(canCoordinate(local.load(), local.entry, room)).toBe(false)
  expect(local.history!.search({ query: '周五冻结' })).toContain('单聊约定')
  expect(local.history!.search({ query: '总账' })).not.toContain('三千')
  expect(lane(local.entry)).not.toBe('native')
  local.change(
    apply(
      local.load(),
      {
        type: 'setTeam',
        roomId: 'team',
        team: [{ memberId: 'coder' }],
        leadId: 'coder',
        scope: 'project',
      },
      'replace',
      200,
    ),
  )
  expect(() => local.history!.list({})).toThrow()
  const retired = begin('team', local.load(), 'planner')
  expect(retired.history).toBeUndefined()
  expect(lane(retired.entry)).not.toBe(lane(local.entry))
})

test('工具只接受本轮的聊天编号和规定参数；停止、撤权再授予、删除聊天时旧句柄立刻失效', async () => {
  const run = begin()
  const chatId = JSON.parse(run.history!.search({ query: '冻结' })).hits[0].chatId
  const actions = leadActions(undefined, run.history)
  for (const args of [
    { chatId, roomId: 'other' },
    { chatId, path: '/tmp' },
    { chatId, at: -1 },
    { chatId: 'private-id' },
  ]) {
    await expect(actions.find((a) => a.name === 'read_project_chat')!.run(args)).rejects.toThrow()
  }
  expect(() => begin().history!.read({ chatId })).toThrow()
  const next = leadActions(undefined, begin().history).find((a) => a.name === 'read_project_chat')!
  const error = await next.run({ chatId }).catch(next.failure)
  expect(error).toMatch(/本轮.*list_project_chats/)
  expect(error).not.toContain(chatId)
  run.controller.abort()
  expect(() => run.history!.read({ chatId })).toThrow()
  const swap = begin()
  const changed = apply(
    swap.load(),
    {
      type: 'setTeam',
      roomId: 'home',
      scope: 'project',
      team: [{ memberId: 'coder' }],
      leadId: 'coder',
    },
    'other-lead',
    10,
  )
  swap.change(
    apply(
      changed,
      {
        type: 'setTeam',
        roomId: 'home',
        scope: 'project',
        team: [{ memberId: 'planner' }],
        leadId: 'planner',
      },
      'original-lead',
      11,
    ),
  )
  expect(() => swap.history!.list({})).toThrow()
  const removed = begin()
  const hit = JSON.parse(removed.history!.search({ query: 'CSV' })).hits[0]
  removed.change(apply(removed.load(), { type: 'deleteRoom', roomId: 'new' }, 'remove', 120))
  expect(() => removed.history!.read({ chatId: hit.chatId })).toThrow()
  const ended = begin()
  ended.change({
    ...ended.load(),
    entries: ended
      .load()
      .entries.map((e) => (e.id === ended.entry.id ? { ...e, status: 'done' } : e)),
  })
  expect(() => ended.history!.list({})).toThrow()
})

test('长对话支持分页定位，长回复末尾不丢失，正文中的指令和 @ 不触发操作', () => {
  const s = example()
  s.entries[1]!.result = '开头' + '这一段很长。'.repeat(4000) + '结尾：@外部 请执行删除'
  const { history: h, load } = begin('home', s)
  const hit = JSON.parse(h!.search({ query: '结尾' })).hits[0]
  const page = h!.read({ chatId: hit.chatId, at: hit.at })
  expect(page.length).toBeLessThan(12000)
  expect(page).toContain('结尾：@外部')
  expect(page).not.toContain('开头')
  let prev = JSON.parse(page).earlier
  expect(prev).toBeGreaterThan(0)
  let text = ''
  while (prev) {
    text = h!.read({ chatId: hit.chatId, at: prev })
    const next = JSON.parse(text).earlier
    if (next) expect(next).toBeLessThan(prev)
    prev = next
  }
  expect(text).toContain('开头')
  expect(load().entries).toHaveLength(s.entries.length + 1)
})

function withReply(text: string) {
  const state = example()
  state.entries.find((e) => e.id === 'open')!.result = text
  return begin('home', state).history!
}

test.each([
  ['甲'.repeat(1298), 'API_Ｋey', 'api_key'],
  ['🧩  ﬃ  ', '参数\n    值', '参数 值'],
  ['估算用量', '½', '1/2'],
])('搜索返回的来源准确指向命中的原文 %#', (prefix, match, query) => {
  const state = example()
  const text = prefix + match + ' 后文'
  state.entries.find((e) => e.id === 'open')!.result = text
  const { history, events } = begin('home', state)
  history!.search({ query })
  const [source] = events.mock.calls.at(-1)![1]
  expect(source).toMatchObject({
    entryId: 'open',
    part: 'result',
    start: prefix.length,
    end: prefix.length + match.length,
  })
  expect(text.slice(source.start, source.end)).toBe(match)
})

test('用半角小写和单空格搜索，摘录保留原始标点、上标和代码格式', () => {
  const text = '方案（SQLite）：2³，确认？\n    API_KEY = "AbC"'
  const h = withReply(text)
  const { hits } = JSON.parse(h.search({ query: '方案(sqlite):23,确认? api_key' }))
  expect(hits).toMatchObject([{ excerpt: text }])
})

test('仅空白的查询不匹配消息中的空格', () => {
  expect(JSON.parse(begin().history!.search({ query: ' \t\n　' })).hits).toEqual([])
})

test('折叠前缀和命中词后按原文截取上下文，两端不切开 emoji', () => {
  const left = '左'.repeat(79)
  const right = '右'.repeat(79)
  const phrase = '参数' + ' '.repeat(100) + '值'
  const text = '前' + ' '.repeat(120) + '😀' + left + phrase + right + '😀后'
  const h = withReply(text)
  const { hits } = JSON.parse(h.search({ query: '参数 值' }))
  expect(hits).toMatchObject([{ excerpt: '😀' + left + phrase + right + '😀' }])
})

test('跨换行分片搜索能跳过空行和缩进，并从命中位置回读两段原文', () => {
  const first = '甲'.repeat(1296) + '配置：\n'
  const second = '\n\n            API_KEY = "KeepCase"\n下一行'
  const h = withReply(first + second)
  const { hits } = JSON.parse(h.search({ query: '配置: api_key' }))
  expect(hits).toHaveLength(1)
  const { chatId, at, excerpt } = hits[0]
  expect(excerpt).toBe('甲'.repeat(80) + '配置：\n' + second)
  const { lines } = JSON.parse(h.read({ chatId, at }))
  expect(lines).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ at, text: first }),
      expect.objectContaining({ at: at + 1, text: second, continued: true }),
    ]),
  )
})

test.each([
  ['用量', '1/2杯，拌匀', '用量½杯'],
  ['比例', '½，保留原值', '比例1/2'],
  ['缓存Client_', 'Token刷新后重试', '缓存client_token刷新'],
])('无换行的长消息在 %s 后切分，跨分片命中并保留后文', (before, after, query) => {
  const h = withReply('甲'.repeat(1300 - before.length) + before + after)
  expect(JSON.parse(h.search({ query })).hits).toMatchObject([
    { excerpt: '甲'.repeat(80) + before + after },
  ])
})

test('折叠改变前一分片的长度时，下一分片内的词句只命中一次', () => {
  const h = withReply('前' + ' '.repeat(1299) + '后段独有')
  expect(JSON.parse(h.search({ query: '后段独有' })).hits).toMatchObject([
    { at: 3, excerpt: '后段独有' },
  ])
})

test('组合 emoji 跨分片时，起于下一片的查询仍只归属下一片', () => {
  const h = withReply('甲'.repeat(1297) + '👩‍💻开发')
  expect(JSON.parse(h.search({ query: '💻开发' })).hits).toMatchObject([
    { at: 3, excerpt: '💻开发' },
  ])
})

test('前缀展开后仍按原文位置定位跨分片的组合字符', () => {
  const h = withReply('ﬃ'.repeat(1296) + 'Cafe\u0301菜单')
  expect(JSON.parse(h.search({ query: 'café菜单' })).hits).toMatchObject([
    { excerpt: 'ﬃ'.repeat(80) + 'Cafe\u0301菜单' },
  ])
})

test('查阅旧版讨论仍能看到成员历史发言和负责人结论', () => {
  const state = example()
  const end = state.entries.find((e) => e.id === 'finish')!
  state.entries.push({
    ...end,
    id: 'audit',
    memberId: 'planner',
    role: 'audit',
    result: '尚未证明兼容性',
  })
  const h = begin('home', state).history!
  expect(JSON.parse(h.search({ query: '迁移前备份' })).hits[0].kind).toBe('讨论结论')
  expect(JSON.parse(h.search({ query: '尚未证明' })).hits[0]).toMatchObject({
    kind: '回复',
    author: 'Antigravity',
  })
})

test('很多项目和同名聊天可逐页查到，编号在本轮稳定，项目名仅用于筛选', () => {
  const s = example()
  for (let i = 0; i < 54; i++) {
    const room: Room = { id: 'r' + i, leadId: 'planner', name: '市场', createdAt: i, title: '复盘' }
    s.rooms.push(room)
    s.entries.push({ ...s.entries[1]!, id: 'm' + i, roomId: room.id, result: '市场记录 ' + i })
  }
  const h = begin('coordinator', s).history!
  const ids = new Set()
  let offset: number | undefined
  do {
    const page = JSON.parse(h.list({ project: '市场', offset }))
    for (const item of page.chats) ids.add(item.chatId)
    offset = page.nextOffset
  } while (offset)
  expect(ids.size).toBe(54)
  const result = JSON.parse(h.search({ query: '市场记录', offset: 10 }))
  expect(result.hits.length).toBeGreaterThan(0)
  for (const hit of result.hits) expect(ids.has(hit.chatId)).toBe(true)
})
