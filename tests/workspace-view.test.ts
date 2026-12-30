import { errorMessage } from '../src/ui/controls.tsx'
import { draftKey, draftIndicators } from '../src/ui/drafts.ts'
import { testRoom } from '../fixtures/agents.ts'
import { expect, test } from 'vitest'
import type { Entry, Status } from '../src/app/public.ts'
import {
  discussionView,
  lastExchange,
  threadOption, scopeMatches,
  preferredThread, historyPage, projectContacts,
  prunePreferences,
  searchTargets,
  reconcileSearch,
  sidebarProjects,
  searchSidebar,
  recentTeam,
  threadGroups,
} from '../src/ui/workspace-view.ts'

test('仅为空白仓库提供最近可用分工，沿用范围只有人选，不带入原项目或消息', () => {
  const team = ['lead', 'dev', 'review'].map((id) => ({
    id,
    name: id,
    description: id,
    canWrite: true,
    driver: 'codex' as const,
  }))
  const current = {
    id: 'current',
    name: 'work',
    leadId: 'dev',
    createdAt: 100,
    project: { root: '/work', head: 'b', branch: 'main', dirty: false },
  }
  const source = {
    ...current,
    id: 'source',
    name: '不应复制的内容',
    leadId: 'lead',
    team: [{ memberId: 'lead' }, { memberId: 'dev', duty: '前端' }],
    project: { ...current.project, root: '/sample' },
  }
  const invalid = {
    ...source,
    id: 'invalid',
    createdAt: 102,
    team: [{ memberId: 'lead' }, { memberId: 'unavailable' }],
  }
  const old = {
    ...source,
    id: 'old',
    createdAt: 3,
    leadId: 'review',
    team: [{ memberId: 'review' }, { memberId: 'dev' }],
  }
  const groups = threadGroups([current, old, source, invalid], [])
  const members = team
  expect(recentTeam(current, groups, members)).toEqual({
    leadId: 'lead',
    team: [{ memberId: 'lead' }, { memberId: 'dev', duty: '前端' }],
  })
  expect(recentTeam({ ...current, team: source.team }, groups, members)).toBeUndefined()
  expect(recentTeam({ ...current, project: undefined }, groups, members)).toBeUndefined()
  expect(
    recentTeam(
      current,
      groups,
      team.filter((m) => m.id !== 'dev'),
    ),
  ).toBeUndefined()
  expect(
    recentTeam(
      current,
      threadGroups(
        [{ ...source, team: [{ memberId: 'lead' }, { memberId: 'lead' }] }],
        [],
      ),
      team,
    ),
  ).toBeUndefined()
})

test('侧栏查找项目、成员或模型，清空后恢复原有排列，不搜索本机配置', () => {
  const { members, rooms } = testRoom()
  const team = members.map((m) =>
    m.id === 'coder' ? { ...m, model: 'Code A', home: '/private' } : m,
  )
  expect(searchSidebar(rooms, team, ' 工作 ').projects).toEqual(rooms)
  expect(searchSidebar(rooms, team, 'coDEX').people).toEqual([team[1]])
  expect(searchSidebar(rooms, team, '@Cod').people).toEqual([team[1]])
  expect(searchSidebar(rooms, team, 'code a').people).toEqual([team[1]])
  const active = { ...rooms[0]!, team: [{ memberId: 'coder', duty: '移动端适配' }] }
  expect(searchSidebar(rooms, team, '移动端', active).people).toEqual([team[1]])
  expect(searchSidebar(rooms, team, '移动端').people).toEqual([])
  expect(searchSidebar(rooms, team, 'private')).toEqual({ people: [], projects: [] })
  expect(searchSidebar(rooms, team, ' ')).toEqual({ people: team, projects: rooms })
})

const item = (status: Status): Entry => ({
  id: status,
  roomId: 'home',
  memberId: 'coder',
  status,
  text: '',
  createdAt: 0,
  updatedAt: 0,
  version: 1,
  result: '',
  error: '',
})

function discussionRow(rootId: string, id: string, role: Entry['role'], extra?: Partial<Entry>): Entry {
  return {
    ...item('done'), id, role,
    post: { id: rootId, group: true, panel: {
      rootId, ownerId: 'planner', ownerVersion: 0,
      invited: [{ memberId: 'coder', version: 0 }, { memberId: 'planner', version: 0 }],
    } },
    ...extra,
  }
}

test('群发言按首次说话的时间排列，用户插话不会被挪到上一轮结论后面', () => {
  const root = discussionRow('a', 'a', 'arrange', {createdAt:1, plan: { mode: 'discuss', workspace: false } })
  const next = discussionRow('b', 'b', 'arrange', {createdAt:4, plan: { mode: 'separate', workspace: false } })
  const entries = [
    root,
    discussionRow('a', 'slow', 'opinion', {createdAt:2, updatedAt:7, result:'慢', inference:{firstTextAt:5}}),
    discussionRow('a', 'fast', 'opinion', {createdAt:2, updatedAt:8, result:'快', inference:{firstTextAt:3}}),
    next,
    discussionRow('a', 'proposal', 'moderate',{createdAt:8,updatedAt:9}),
    discussionRow('a', 'check', 'audit',{createdAt:9,updatedAt:10}),
    discussionRow('b', 'one', 'individual',{createdAt:11,updatedAt:12}),
  ]
  const view = discussionView(entries)
  expect(view.lines.map(line=>line.entry.id)).toEqual(['a','fast','b','slow','proposal','check','one'])
  expect(entries[1]!.id).toBe('slow')
  expect(view.links.get('a')).toEqual({ target: 'proposal' })
  expect(view.links.get('proposal')).toEqual({ target: 'a' })
})

test('每个仓库下面按最新消息展示会话，标题取自用户第一句话', () => {
  const room = testRoom().rooms[0]!
  const project = { root: '/repo', head: '1', branch: 'main', dirty: false }
  const groups = threadGroups(
    [
      { ...room, project },
      { ...room, id: 'two', project },
    ],
    [
      { ...item('done'), text: '权限模块', createdAt: 10, updatedAt: 10 },
      { ...item('running'), roomId: 'two', text: '导出', createdAt: 20, updatedAt: 20 },
    ],
  )
  expect(groups).toHaveLength(1)
  expect(groups[0]?.threads.map((x) => x.title)).toEqual(['导出', '权限模块'])
  expect(groups[0]?.threads[0]?.active).toBe('running')
})

test('重新打开仓库回到原项目，沿用明确的默认成员，保留自主点名', async () => {
  const { projectFor, defaultLead } = await import('../src/ui/workspace-view.ts')
  const members = [
    { id: 'one', name: '开发', driver: 'codex' as const, description: '', canWrite: true },
    { id: 'two', name: '设计', driver: 'pi' as const, description: '', canWrite: false },
  ]
  const project = { root: '/work/repo', branch: 'main', head: 'abc', dirty: false }
  const existing = { ...testRoom().rooms[0]!, project }
  expect(projectFor([existing], { ...project, head: 'updated' })).toBe(existing)
  expect(projectFor([existing], { ...project, root: '/other/repo' })).toBeUndefined()
  expect(defaultLead(members, 'planner')).toBe('one')
  expect(defaultLead(members, 'two')).toBe('two')
  expect(defaultLead(members, '')).toBe('')
})

test('保留用户给空会话指定的名称，打开同仓库回到最近使用的会话', async () => {
  const { projectFor } = await import('../src/ui/workspace-view.ts')
  const project = { root: '/work/sample', head: 'base', branch: 'main', dirty: false }
  const a = { ...testRoom().rooms[0]!, name: '报表工具', project }
  const b = { ...a, id: 'b', createdAt: 5 }
  expect(threadGroups([a], [])[0]?.threads[0]?.title).toBe('报表工具')
  expect(projectFor([a, b], project, [])).toBe(b)
  expect(projectFor([a, b], project, [{ ...item('done'), result:'已完成', updatedAt: 90 }])).toBe(a)
})

test('成员标识按接入工具展示，改名、共用 ACP不会误用其他产品标识', async () => {
  const { memberBrand } = await import('../src/ui/workspace-view.ts')
  const acp = { id: 'manually-added', driver: 'acp' as const, description: 'Antigravity' }
  expect(memberBrand(acp)).toBe('agy')
  expect(memberBrand({ ...acp, description: 'OpenCode' })).toBe('opencode')
  expect(memberBrand({ ...acp, description: '自定义 ACP' })).toBe('terminal')
  expect(memberBrand({ ...acp, description: '', id: 'installed-grok' })).toBe('grok')
  expect(memberBrand({ ...acp, driver: 'codex' })).toBe('codex')
})

test('侧栏同名仓库显示上一级目录', async () => {
  const { repositoryLabels } = await import('../src/ui/workspace-view.ts')
  const labels = repositoryLabels(['/home/client/site', '/home/client/api', '/dev/site'])
  expect([...labels.values()]).toEqual(['client/site', 'api', 'dev/site'])
})

test('自定会话名优先于首句，重命名不改项目名、历史或相邻会话', () => {
  const room = testRoom().rooms[0]!
  const original = room.name
  const project = { root: '/tmp/home', head: '1', branch: 'main', dirty: false }
  const groups = threadGroups(
    [
      { ...room, project, title:'角色权限回归' },
      { ...room, project, id: 'next' },
    ],
    [{ ...item('done'), text: '我们来做一个项目' }],
  )
  expect(groups[0]?.threads.map((t) => t.title)).toEqual(['角色权限回归', original])
  expect(groups[0]?.threads[0]?.room.name).toBe(original)
  expect(groups[0]?.threads[0]?.defaultTitle).toBe('我们来做一个项目')
})

test('配对前可以核对手机将使用的首句，同一仓库的本地改名互不干扰', () => {
  const room = testRoom().rooms[0]!
  const project = { root: '/tmp/home', head: '1', branch: 'main', dirty: false }
  const first = { ...room, name: 'home', project }
  const second = { ...first, id: 'another' }
  const entry = { ...item('done'), text: '权限测试。然后验收' }
  const groups = threadGroups([{ ...first, title:'我的私人备注' }, second], [entry])
  const byId = (id: string) => groups[0]?.threads.find((t) => t.room.id === id)
  expect(byId(first.id)).toMatchObject({ title: '我的私人备注', defaultTitle: '权限测试' })
  expect(byId(second.id)).toMatchObject({ title: '新聊天', defaultTitle: '' })
})

function cooperationChain() {
  const first = { ...item('done'), id: 'a' }
  const work = {
    ...first,
    id: 'b',
    memberId: 'planner',
    reportTo: first.memberId,
    originId: first.id,
    cooperation:{teamEpoch:0,leadId:first.memberId,workerId:'planner',workId:'b',rootId:first.id,phase:'work' as const},
  }
  const end = { ...first, id: 'c', originId: work.id, reportIds: [work.id],
    cooperation:{...work.cooperation,phase:'return' as const} }
  return {first,work,end}
}

test('协作导航只从实际相连的委托和回传生成，独立消息不挂上一次进度', async () => {
  const { handoffHistory } = await import('../src/ui/workspace-view.ts')
  const {first,work,end}=cooperationChain()
  expect(handoffHistory([first,{...work,cooperation:undefined}]).size).toBe(0)
  expect(handoffHistory([first]).size).toBe(0)
  expect(handoffHistory([first, work]).get('b')).toEqual([first, work])
  const history = handoffHistory([first, work, end, { ...first, id: 'd' }])
  expect(history.get('c')).toEqual([first, work, end])
  expect(history.has('b') || history.has('d')).toBe(false)

})

test('同一需求分别委托两人时，导航保留两条路径，各自的复核和回传紧跟原委托，后续发言不覆盖旧记录', async () => {
  const { handoffHistory } = await import('../src/ui/workspace-view.ts')
  const first = { ...item('done'), id: 'root' }
  const branch = (id: string) => ({
    ...first,
    id,
    memberId: id,
    reportTo: first.memberId,
    originId: first.id,
    cooperation: {
      teamEpoch: 0,
      rootId: first.id,
      workId: id,
      leadId: first.memberId,
      workerId: id,
      phase: 'work' as const,
    },
  })
  const a = branch('a'),
    b = branch('b')
  const back = (work: typeof a) => ({
    ...first,
    id: work.id + '-back',
    originId: work.id,
    reportIds: [work.id],
    cooperation: { ...work.cooperation, phase: 'return' as const },
  })
  const other = { ...first, id: 'other' }
  const chain = handoffHistory([first, a, b, back(b), back(a), other])
  expect([...chain.keys()]).toEqual(['a-back'])
  expect(chain.get('a-back')?.map((e) => e.id)).toEqual(['root', 'a', 'a-back', 'b', 'b-back'])
  expect(handoffHistory([first, { ...a, roomId: 'elsewhere' }, back(a)]).size).toBe(0)
  expect(handoffHistory([first, a, { ...back(b), originId: a.id }]).get('a')).toEqual([first, a])
})

test('展开历史可顺着委托找到执行和回传，引用、其他会话和独立直发不产生错误跳转', async () => {
  const { executionLinks } = await import('../src/ui/workspace-view.ts')
  const {first,work,end}=cooperationChain()
  expect(executionLinks([first,{...work,cooperation:undefined},{...end,cooperation:undefined}]).size).toBe(0)
  const quoted = { ...first, id:'q',originId:work.id }
  const other = { ...work, id: 'other', roomId: 'different' }
  const unrelated = { ...work, id: 'new', originId: undefined }
  const links = executionLinks([first, work, end, quoted, other, unrelated])
  expect(links.get(first.id)).toEqual([work])
  expect(links.get(work.id)).toEqual([end])
  expect(links.has(quoted.id)).toBe(false)
  expect(links.size).toBe(2)
})

test('默认标题只用用户首句，保留版本与文件中的点号。手工名称保持原样', () => {
  const room = testRoom().rooms[0]!
  for (const [text, title] of [
    ['请设计耗时展示规则。当前版本要支持毫秒。', '请设计耗时展示规则'],
    ['Fix elapsed.mjs for v1.2. Then run tests.', 'Fix elapsed.mjs for v1.2'],
    ['请问，为什么？请仔细看。', '请问，为什么？'],
    ['。', '。'],
    ['核对样式\n可以改为实色。', '核对样式'],
  ] as const) {
    const entry = { ...item('done'), text }
    expect(threadGroups([room], [entry])[0]!.threads[0]!.title).toBe(title)
    expect(threadGroups([{ ...room, title:'自定。保留' }], [entry])[0]!.threads[0]!.title).toBe(
      '自定。保留',
    )
  }
})

test('中文问叹号后紧跟英文也断句，首句内的组合表情完整保留，回传内容不抢占标题', () => {
  const room = testRoom().rooms[0]!
  const emoji = '👨‍👧‍👧'
  const title = (text: string) =>
    threadGroups(
      [room],
      [
        { ...item('done'), text: '内部进度', reportIds: ['delivery'] },
        { ...item('done'), text },
      ],
    )[0]!.threads[0]!.title
  expect(title(' \r\n  可以了吗？Please check.')).toBe('可以了吗？')
  expect(title('🔧 修复 v1.2！🎉 然后发布。')).toBe('🔧 修复 v1.2！')
  expect(title('a'.repeat(69) + emoji + 'abc')).toBe('a'.repeat(69) + emoji)
  expect(title('a'.repeat(69) + 'e\u0301\n下一句')).toBe('a'.repeat(69) + 'e\u0301')
  expect(title('检查 https://example.org/?page=1 的内容。继续。')).toBe(
    '检查 https://example.org/?page=1 的内容',
  )
})

test('协作记录清楚区分设计、复核、求助、续接和回传', async () => {
  const { handoffAction, handoffStage, turnHeading } = await import('../src/ui/workspace-view.ts')
  const base = { ...item('done'), reportTo: 'lead', cooperation: {
    teamEpoch: 0, rootId: 'a', workId: 'b', leadId: 'lead', workerId: 'd', phase: 'work' as const, duty: '设计',
  } }
  expect(handoffStage(base)).toBe('设计')
  expect(turnHeading(base)).toBe('设计')
  expect(turnHeading({ ...base, cooperation:{...base.cooperation,duty:undefined} })).toBe('受托执行')
  const help = {
    ...base,
    reportIds: ['x'],
    cooperation: { teamEpoch: 0, rootId: 'a', workId: 'b', leadId: 'c', workerId: 'd', phase: 'help' as const },
  }
  expect(handoffAction(help)).toBe('求助')
  expect(handoffStage(help)).toBe('处理求助')
  expect(turnHeading(help)).toBe('处理求助')
  expect(handoffStage({ ...help, cooperation: { ...help.cooperation, phase: 'resume' } })).toBe(
    '继续执行',
  )
  expect(handoffStage({ ...help, cooperation: { ...help.cooperation, phase: 'return' } })).toBe(
    '回传',
  )
})

test('按身份查看模型与强度，产品名和有效故障优先显示，不再用模型盖住失联状态', async () => {
  const { memberSubtitle, roleModel } = await import('../src/ui/workspace-view.ts')
  const m = {
    id: 'installed-agy',
    name: '设计',
    driver: 'acp' as const,
    canWrite: true,
    description: 'Antigravity',
    model: 'gemini-4-neon',
    executable: '/opt/agy',
    persona: { version: 1, originalName: 'Antigravity', instructions: '私有', effort: 'medium' },
  }
  expect(memberSubtitle(m, [{ executable: m.executable }], false)).toBe('Antigravity')
  expect(memberSubtitle(m, [], false)).toBe('扫描未找到此程序')
  expect(memberSubtitle(m, [], true)).toBe('Antigravity')
  expect(roleModel(m)).toBe('gemini-4-neon · 思考强度 中')
  expect(roleModel({ ...m, model: undefined })).toBe('默认模型 · 思考强度 中')
  expect(roleModel({ ...m, persona: undefined })).toBe('gemini-4-neon')
  expect(
    memberSubtitle(
      { ...m, name: 'Antigravity', persona: undefined, model: undefined },
      [{ executable: m.executable }],
      false,
    ),
  ).toBe('')
})

test('自动标题去除 Markdown 标题、列表和待办框。保留正文、手工改名、编号和数值', () => {
  const room = testRoom().rooms[0]!
  for (const [text, title] of [
    ['  ## 检查登录状态。刷新后复现', '检查登录状态'],
    ['- [x] 修复标题分组', '修复标题分组'],
    ['+ [ ] #42 核对 v1.2', '#42 核对 v1.2'],
    ['* 搜索 foo.ts', '搜索 foo.ts'],
    ['#42 需求讨论', '#42 需求讨论'],
    ['-15% 的折扣', '-15% 的折扣'],
    ['v1.2.3 发布', 'v1.2.3 发布'],
    ['- [ ]', room.name],
    ['######', room.name],
  ] as const) {
    const entry = { ...item('done'), text }
    expect(threadGroups([room], [entry])[0]!.threads[0]?.title).toBe(title)
    expect(threadGroups([{ ...room, title:text }], [entry])[0]!.threads[0]?.title).toBe(text)
    expect(entry.text).toBe(text)
  }
})

test('首行只有格式标记时用项目回退标题，委托正文不能变成用户会话标题', () => {
  const room = testRoom().rooms[0]!
  const start = { ...item('done'), text: '- [ ]' }
  const work = { ...start, reportTo: 'lead', text: '内部委托', originId: start.id }
  const thread = threadGroups([room], [start, work])[0]!.threads[0]!
  expect(thread.title).toBe(room.name)
  expect(thread.defaultTitle).toBe('')
})

test('只扩展仍有冲突的仓库名，等价路径共用标签，根目录保留斜杠', async () => {
  const { repositoryLabels } = await import('../src/ui/workspace-view.ts')
  const roots = [
    '/',
    '///',
    '/app',
    '/团队/a/app',
    '/a/app',
    '/小组/b/app',
    '/小组/b/app//',
    '/工作// 甲 / 日程 /',
  ]
  expect([...repositoryLabels(roots)]).toEqual(
    roots.map((r, i) => [
      r,
      ['/', '/', '/app', '团队/a/app', '/a/app', 'b/app', 'b/app', ' 日程 '][i],
    ]),
  )
})

test('项目显示项目负责人、执行者与其他身份，不受安装顺序影响', async () => {
  const { projectMembers } = await import('../src/ui/workspace-view.ts')
  const members = ['global', 'review', 'worker2', 'lead', 'worker1'].map((id) => ({
    id,
    name: id,
    description: id,
    driver: 'codex' as const,
    canWrite: true,
  }))
  const room = {
    ...testRoom().rooms[0]!,
    leadId: 'lead',
    team: [
      { memberId: 'worker1' },
      { memberId: 'lead' },
      { memberId: 'worker2' },
    ],
  }
  expect(projectMembers(members, room).map((m) => m.id)).toEqual([
    'lead',
    'worker1',
    'worker2',
    'global',
    'review',
  ])
  expect(projectMembers(members, undefined)).toBe(members)
  expect(projectMembers(members, { ...room, team: undefined })).toBe(members)
})

test('更换项目负责人只允许挑选当前身份已完成的公开讨论，摘要不预填空模板或拼接私聊与自动转交', async () => {
  const { handoverSources, handoverText } = await import('../src/ui/workspace-view.ts')
  const { rooms, members } = testRoom()
  const original = {
    ...item('done'),
    memberId: 'planner',
    id: 'start',
    text: '讨论导出',
    result: '保留中文',
  }
  const other = { ...original, id: 'another', text: '其他', result: '不可自动带走' }
  const latest = { ...original, id: 'proposal', text: '整理方案', result: '按日期分组' }
  const entries = [
    original,
    latest,
    { ...other, memberId: 'coder' },
    { ...other, direct: true },
    { ...other, question: true },
    { ...other, status: 'failed' as const },
    { ...other, reportIds: ['123'] },
    { ...other, originId: original.id },
    { ...other, roomId: 'elsewhere' },
    { ...other, reportTo: 'coder' },
    {
      ...other,
      cooperation: {
        teamEpoch: 0,
        rootId: 'a',
        workId: 'b',
        phase: 'work' as const,
        workerId: 'planner',
        leadId: 'coder',
      },
    },
  ]
  const choices = handoverSources(rooms[0]!, members[0], entries)
  expect(choices).toEqual([latest, original])
  expect(handoverSources(rooms[0]!, undefined, entries)).toEqual([])
  expect(
    handoverSources(
      rooms[0]!,
      { ...members[0]!, persona: { version: 2, instructions: '', originalName: 'planner' } },
      entries,
    ),
  ).toEqual([])
  expect(handoverText(choices[0])).toBe('原始需求\n整理方案\n\n上次回复\n按日期分组')
  expect(handoverText(undefined)).toBe('')
})

test('小维常驻，项目按目录消歧，无目录按会话独立，分工不同保留收件归属', () => {
  const { rooms, members } = testRoom()
  const base = rooms[0]!
  const project = { kind: 'folder' as const, root: '/a/demo' }
  const master = { ...base, id: 'coordinator', kind: 'coordinator' as const, name: '小维' }
  const a = { ...base, id: 'a', project, team: [{ memberId: 'planner' }, { memberId: 'coder', duty: '编译' }] }
  const b = { ...a, id: 'b', leadId: 'coder' }
  const groups = threadGroups([master, a, b, { ...b, id: 'c', project: { ...project, root: '/b/demo' } }, base, { ...base, id: 'd' }], [])
  const projects = sidebarProjects(groups, members)
  expect(projects.map(g => g.label)).toEqual(['a/demo', 'b/demo', base.name + ' #2', base.name + ' #1'])
  expect(projects[0]?.shared).toBe(false)
  expect(projects[1]?.shared).toBe(true)
  expect(sidebarProjects(groups, members, '编译')[0]?.threads.map(t => t.room.id)).toEqual(['a', 'b'])
  expect(sidebarProjects(groups, members, '@Codex')[1]?.threads[0]?.people[0]?.id).toBe('coder')
})

const example = testRoom()
const projectRoom = {
  ...example.rooms[0]!, name: 'demo', project: { kind: 'folder' as const, root: '/a/demo' },
  team: [{ memberId: 'planner' }, { memberId: 'coder', duty: '独立核对' }],
}
const developer = { ...example.members[1]!, name: '开发', description: '工具集', model: 'Alpha-3',
  home: '/私密路径', executable: '/私密程序', args: ['私密参数'],
  persona: { version: 2, originalName: '原开发', instructions: '私密设定' } }
const people = [example.members[0]!, developer]

test('首次定位仅取该会话内本人的最近直接交流，跳过协作和回传', () => {
  const dev = { ...item('done'), direct:true }
  const lead = { ...item('done'), memberId:'planner' }
  const entries = [dev, lead, dev, ...['relay','cooperation','reportIds'].map(field => ({...dev,[field]:true})),
    { ...dev, roomId:'elsewhere' }, { ...lead, direct:true }, item('done')]
  expect(lastExchange(entries,projectRoom,'coder')).toBe(2)
  expect(lastExchange(entries,projectRoom,'planner')).toBe(1)
  expect(lastExchange(entries,projectRoom,'other')).toBe(-1)
})

test('跨目录同名会话按公开字段和职责搜索，项目人选优先，支持由谁担任且不索引私有配置', () => {
  const master = { ...projectRoom, id:'master', kind:'coordinator' as const, name:'小维', leadId:'coder', project:undefined }
  const b = { ...projectRoom, id:'b', project:{ ...projectRoom.project, root:'/b/demo' } }
  const groups = threadGroups([master, projectRoom, b], [])
  const results = (term:string) => searchTargets(sidebarProjects(groups, people, term), people, term,[master],undefined, {})
  for (const term of ['Codex','ALPHA-3','工具集','开发','@开发','原开发','独立核对']) {
    expect(results(term).slice(0,2).map(x => [x.room?.id,x.member?.id])).toEqual([['home','coder'],['b','coder']])
  }
  for (const term of ['小维','cOdEX','工具集','alpha-3','开发'])
    expect(results(term).some(x => x.room === master)).toBe(true)
  for (const term of ['私密程序','私密参数','私密设定','私密路径']) expect(results(term)).toEqual([])
  expect(results('Codex').slice(0,2).map(r => r.name)).toEqual(['a/demo','b/demo'])
  expect(results('独立核对')[0]?.context).toContain('独立核对')
  expect(results('新聊天')[0]).toMatchObject({name:'a/demo',context:''})
  expect(results('a/demo')[0]?.room).toBe(projectRoom)
  expect(results('新聊天').filter(x => x.room && !x.member)).toHaveLength(2)
  expect(results('项目负责人')[0]?.member?.id).toBe('planner')
  expect(results('复核')).toHaveLength(0)
})

test('项目入口使用房间名。两份单聊可分别查找，只有单聊时不生成指向空白房间的结果',()=>{
  const rooms=[projectRoom,{...projectRoom,id:'other',chat:{memberId:projectRoom.leadId,version:1}}]
  const messages=people.map((m,i)=>({...item('done'),id:'msg'+i,roomId:projectRoom.id,memberId:m.id,
    direct:true,post:{id:'post'+i,contact:true as const}}))
  for(const entries of [messages.slice(0,1),messages]){
    const grouped=threadGroups(rooms,entries,people)
    const primary=sidebarProjects(grouped,people)[0]!.threads.find(t=>t.room===projectRoom)!
    expect(threadOption(primary)).toBe('项目聊天')
    expect(primary.title).toBe('项目聊天')
    const search=(term:string)=>searchTargets(sidebarProjects(grouped,people,term),people,term,[],rooms[1],{})
    const exact='项目聊天'
    const mainMatches=sidebarProjects(grouped,people,exact)
    expect(search(exact).some(r=>r.room===projectRoom)).toBe(false)
    const withDraft=searchTargets(mainMatches,people,exact,[],rooms[1],{},[],r=>r.id===projectRoom.id)
    expect(withDraft.filter(r=>r.room===projectRoom).map(r=>r.member)).toEqual([undefined])
    const results=search('成员单聊')
    expect(new Set(results.map(t=>t.member?.id))).toEqual(new Set(entries.map(e=>e.memberId)))
    for(const entry of entries){
      const person=people.find(m=>m.id===entry.memberId)!
      const [hit]=search('与 '+person.name+' 的单聊')
      expect(hit?.room).toBe(projectRoom)
      expect(hit?.member).toBe(person)
    }
  }
})

test('成员入口和姓名搜索复用项目单聊，置顶不重复，独立的私聊记录和草稿各自保留', () => {
  const next = {...projectRoom,id:'new',chat:{memberId:'planner',version:1}}
  const contact = {...item('done'),roomId:projectRoom.id,memberId:developer.id,post:{id:'old',contact:true as const}}
  const slot = draftKey(projectRoom.id,developer.id)
  const pins = new Map([[slot,0]])
  for (const mode of ['empty','draft','sent']) {
    const entries = mode === 'sent' ? [contact,{...contact,id:'new',roomId:next.id}] : [contact]
    const marks = draftIndicators(new Set(mode === 'draft' ? [draftKey(next.id,developer.id)] : []),'')
    const grouped = threadGroups([projectRoom,next],entries,people)
    const group = sidebarProjects(grouped,people,'',marks)[0]!
    const target = preferredThread(group,next,{})
    const rows = projectContacts(group,target,pins).filter(row=>row.member===developer)
    const expected = mode === 'empty' ? [projectRoom.id] : [projectRoom.id,next.id]
    expect(rows.map(row=>row.thread.room.id)).toEqual(expected)
    const results = searchTargets(sidebarProjects(grouped,people,'开发',marks),people,'开发',[],next,{})
    expect(results.flatMap(hit=>hit.room?.id ?? []).sort()).toEqual(expected)
  }
})

test('空白新聊天仅有成员私聊草稿，切走后仍可以从该成员回到原草稿', () => {
  const next = {...projectRoom,id:'new',chat:{memberId:'planner',version:1}}
  const marks = draftIndicators(new Set([draftKey(next.id,developer.id)]),'')
  const group = sidebarProjects(threadGroups([projectRoom,next],[],people),people,'',marks)[0]!
  const rows = projectContacts(group,preferredThread(group,projectRoom,{}),new Map())
  expect(rows.find(row=>row.member===developer)?.thread.room).toBe(next)
})

test('搜索单聊完整标题和直接打开指向同一个人，归档后仍指向历史，不能回退到项目负责人',()=>{
  for (const archived of [false,true]){
    const contact={...developer,id:'guest',name:'校对',archived}
    const rooms=[projectRoom,{...projectRoom,id:'other',chat:{memberId:projectRoom.leadId,version:1}}]
    const row={...item('done'),roomId:projectRoom.id,memberId:contact.id,direct:true,post:{id:'one',contact:true as const}}
    const grouped=threadGroups(rooms,[row],[...people,contact])
    const active=archived?people:[...people,contact]
    const term='与 校对 的单聊'
    const targets=searchTargets(sidebarProjects(grouped,active,term),active,term,[],rooms[1],{})
    expect(targets).toHaveLength(1)
    expect(targets[0]!.member).toBe(contact)
    expect(targets[0]!.room?.id).toBe(row.roomId)
    expect(targets[0]!.key).toBe('person:'+row.roomId+':guest')
    const short=searchTargets(sidebarProjects(grouped,active,'校对'),active,'校对',[],rooms[1],{})
    expect(short.filter(r=>r.room?.id===row.roomId)).toHaveLength(1)
  }
})

test('共享项目分工时可从搜索返回聊过的其他角色，保留具体聊天且不读取私信正文', () => {
  const visitor = {...developer,id:'guest',name:'校对',persona:undefined}
  const members = [...people,visitor]
  const chat = {memberId:projectRoom.leadId,version:1}
  const other = { ...projectRoom,id:'other',chat }
  const rooms = [{...projectRoom,chat,title:'需求'}, {...other,title:'交付'}]
  const message = {...item('done'),memberId:visitor.id,roomId:'other',direct:true,text:'私下讨论',post:{id:'one',contact:true as const}}
  const grouped = threadGroups(rooms,[message])
  const search = (term:string) => searchTargets(sidebarProjects(grouped,members,term),members,term,[],rooms[0],{})
  const hits = search('校对')
  expect.soft(hits.map(x=>x.key)).toEqual(['person:other:guest','library:guest'])
  expect.soft(hits[0]?.context).toContain('单聊')
  expect(search('私下讨论')).toHaveLength(0)
  const group=sidebarProjects(grouped,members)[0]!
  expect(group.threads.some(t=>t.people.includes(visitor))).toBe(false)
  expect(scopeMatches(group,'校对')).toHaveLength(0)
  expect(sidebarProjects(grouped,[...people,{...visitor,archived:true}],'校对')).toHaveLength(0)
  const prior=threadGroups(rooms,[{...message,memberId:'coder'}])
  const found=searchTargets(sidebarProjects(prior,members,'开发'),members,'开发',[],rooms[0],{})
  expect(found.filter(hit=>hit.room).map(hit=>hit.room?.id).sort()).toEqual(['home','other'])
})

test('共享分工优先当前会话，其次用户记住的旧会话，删除后回退最新', () => {
  const newer = { ...projectRoom, id:'new' }
  const group = sidebarProjects(threadGroups([projectRoom, newer], [
    { ...item('done'), roomId:'new', result:'已汇总', updatedAt:100, reportIds:['return'] },
  ]), people, '独立核对')[0]!
  const memory = { [group.key]: projectRoom.id }
  expect(preferredThread(group, newer, memory).room).toBe(newer)
  expect(preferredThread(group, undefined, memory).room).toBe(projectRoom)
  expect(preferredThread(group, undefined, { [group.key]:'deleted' }).room).toBe(newer)
  expect(searchTargets([group], people, '独立核对',[],undefined, memory)[0]?.room).toBe(projectRoom)
})

test('搜索键区分项目、人员、小维及角色库，后台重排只更新实时信息，移除选中后不自动补选', () => {
  const b = { ...projectRoom, id:'b', project:{ ...projectRoom.project, root:'/b/demo' } }
  const master = { ...projectRoom, id:'master', kind:'coordinator' as const, leadId:'coder', project:undefined }
  function results(rooms = [projectRoom, b], member = developer, term = 'codex') {
    const members = [people[0]!, member]
    return searchTargets(sidebarProjects(threadGroups(rooms, []), members, term), members, term,[master],undefined, {})
  }
  const keys = results().map(t => t.key)
  expect(keys).toEqual(['person:home:coder', 'person:b:coder', 'master:master', 'library:coder'])
  expect(results(undefined, undefined, '新聊天')[0]?.key).toBe('room:home')
  const renamed = { ...developer, name: '新开发', canWrite: false }
  const extra = { ...b, id:'c', project:{ ...b.project, root:'/c/demo' } }
  const next = reconcileSearch({ term:'codex', keys, activeKey: keys[1] }, 'codex', results([extra,b,projectRoom], renamed))
  expect(next.targets.map(t => t.key)).toEqual([...keys, 'person:c:coder'])
  expect(next.targets[1]?.member).toBe(renamed)
  expect(next.activeKey).toBe(keys[1])
  for (const live of [results([projectRoom]), results([projectRoom, { ...b, team: [] }]),
    results(undefined, { ...developer, archived:true })]) {
    const removed = reconcileSearch(next, 'codex', live)
    expect(removed.activeKey).toBeUndefined()
    expect(reconcileSearch(removed, 'codex', results()).activeKey).toBeUndefined()
    expect(reconcileSearch(removed, '开发', results()).activeKey).toBe(keys[0])
  }
})

test('同一共享分工项目中，未访问会话收到消息也不会替换原搜索对象', () => {
  const b = { ...projectRoom, id: 'b' }
  const search = (first: typeof projectRoom, second: typeof projectRoom, keys: string[]) =>
    searchTargets(sidebarProjects(threadGroups([first,second], []), people, '开发'),
      people, '开发',[],undefined, {}, keys)
  const before = search(projectRoom, b, [])
  expect(before[0]?.room).toBe(projectRoom)
  const after = search(b, projectRoom, before.map(t => t.key))
  expect(after[0]?.room).toBe(projectRoom)
})

test('空会话采用首条小维派发首句，用户消息和自定义标题优先', () => {
  const dispatch: Entry = { ...item('done'), roomId:projectRoom.id, text:'整理交付。请复核', relay:{
    phase:'dispatch', mode:'lead', scopeEpoch:0, id:'dispatch', rootId:'root', masterRoomId:'master',
    masterLeadId:'planner', targetRoomId:projectRoom.id, targetLabel:projectRoom.name, targetMemberId:projectRoom.leadId,
  } }
  const internal: Entry = { ...dispatch, relay:undefined, text:'内部', cooperation:{
    phase:'work', teamEpoch:0, rootId:dispatch.id, workId:'work', workerId:'coder', leadId:projectRoom.leadId,
  } }
  const user = { ...item('done'), roomId:projectRoom.id, text:'我的问题' }
  const rows = [internal, dispatch, {...dispatch,text:'下一项'}]
  expect(threadGroups([projectRoom], rows)[0]?.threads[0]?.title).toBe('整理交付')
  expect(threadGroups([projectRoom], [...rows,user])[0]?.threads[0]?.title).toBe('我的问题')
  expect(threadGroups([{...projectRoom,title:'自定'}], rows)[0]?.threads[0]?.title).toBe('自定')
})

test('空白新聊天不占搜索结果或同名编号，写入草稿后可找回', () => {
  for (const project of [projectRoom.project, undefined]) {
    const base = { ...projectRoom, project }
    const chat = { memberId:base.leadId, version:1, projectId:project ? undefined : base.id }
    const child = { ...base, id:'second', chat }
    const rows = (title?: string) => sidebarProjects(threadGroups([{...base,title}, child], []), people)[0]!.threads
    expect.soft(rows().map(row => [row.title, row.qualifier])).toEqual([
      ['项目聊天',undefined], ['新聊天',undefined],
    ])
    expect(rows('我的计划')[0]!.title).toBe('我的计划')
    expect(rows('新聊天').every(t => !t.qualifier)).toBe(true)
    const grouped = threadGroups([base,child],[])
    const search = (slots:Set<string>) => searchTargets(
      sidebarProjects(grouped,people,'新聊天',draftIndicators(slots,draftKey(child.id,''))),people,'新聊天',[],child,{},
    )
    expect(search(new Set())).toHaveLength(0)
    expect(search(new Set([draftKey(child.id,'')])).map(hit=>hit.room)).toEqual([child])
  }
})

test('单同名会话省略空子行，有消息后保留独立的操作入口，近似标题保留原文与差异', () => {
  const groups = (titles:string[]) => sidebarProjects(threadGroups(titles.map((title,i) => ({...projectRoom,id:String(i),title})), []),people)[0]!
  for (const name of ['新聊天','demo']) expect(groups([name]).showThreads).toBe(false)
  const sent = {...item('done'),roomId:projectRoom.id,memberId:projectRoom.leadId,text:'demo'}
  expect(sidebarProjects(threadGroups([projectRoom], [sent]),people)[0]!.showThreads).toBe(true)
  expect(groups(['议题']).showThreads).toBe(true)
  const titles = ['设计','开发','复核'].map(x => '跨端协作软件' + x)
  const group = groups(titles)
  expect(group.showThreads).toBe(true)
  expect(group.threads.map(t => t.title)).toEqual(titles)
  expect(group.threads.map(t => t.shortTitle)).toEqual(titles)
})

test('导航偏好只保留存续项目及其自身的会话', () => {
  const rooms = ['a','b','c'].map(id => ({
    ...testRoom().rooms[0]!, id, project:{ kind:'folder' as const, root:'/' + id },
  }))
  const expanded = new Set(['/a','/b','/deleted','coordinator'])
  const memory = { '/a':'a','/b':'a','/c':'deleted','/deleted':'b',coordinator:'coordinator' }
  const clean = prunePreferences([...rooms, { ...rooms[0]!, kind:'coordinator', id:'coordinator' }], expanded, memory)
  expect(clean.expandedProjects).toEqual(new Set(['/a','/b']))
  expect(clean.rememberedThread).toEqual({ '/a':'a' })
  expect(prunePreferences([], clean.expandedProjects, clean.rememberedThread))
    .toEqual({ expandedProjects:new Set(), rememberedThread:{} })
})

test('新消息和首次回复能更新会话顺序，启动、进度、路由及停止不改变顺序', () => {
  const rooms = [projectRoom,{...projectRoom,id:'other'}]
  const first = {...item('running'),id:'first',text:'第一条',createdAt:10,updatedAt:90}
  const second = {...item('queued'),roomId:'other',text:'第二条',createdAt:20,updatedAt:20}
  const recent = (extra:Partial<Entry>,more:Entry[] = []) =>
    threadGroups(rooms,[{...first,...extra},second,...more])[0]!.threads[0]!.room.id
  for (const status of ['queued','running','stopping','stopped','failed','unknown'] as const)
    expect(recent({status})).toBe('other')
  expect(recent({status:'done',role:'arrange',result:'路由决策'})).toBe('other')
  expect(recent({status:'done',result:'答复',inference:{firstTextAt:15}})).toBe('other')
  expect(recent({inference:{firstTextAt:25}})).toBe('home')
  expect(recent({status:'done',result:'答复'})).toBe('home')
  expect(recent({},[{...first,id:'last',text:'再问一件事',createdAt:30}])).toBe('home')
  expect(recent({},[{...first,id:'worker',text:'',createdAt:30,
    post:{id:'worker',sender:{entryId:'first',memberId:'coder',name:'开发'}}}])).toBe('other')
})

test('折叠历史始终为完整列表的前四条，状态不插队，所有置顶项保留在前面', () => {
  const threads = threadGroups(Array.from({ length:34 }, (_, i) =>
    ({ ...projectRoom, id:String(i), createdAt:i })), [])[0]!.threads
  threads[30]!.needsCheck = true
  threads[29]!.needsReply = 'reply'
  threads[28]!.active = 'running'
  const rows = (full:boolean,...pins:string[]) =>
    historyPage(threads,full,new Map(pins.map((id,i)=>[id+'\0',i]))).visible.map(t=>t.room.id)
  expect(rows(false)).toEqual(['33','32','31','30'])
  expect(rows(false,'1','2')).toEqual(['1','2','33','32'])
  expect(rows(true,'1','2').slice(0,4)).toEqual(rows(false,'1','2'))
  expect(rows(false,'2','3','4','5','6')).toEqual(['2','3','4','5','6'])
  expect(rows(true)).toEqual(threads.map(t=>t.room.id))
})

test('群聊和同一房间里的成员单聊分别使用各自的最新消息和置顶状态', () => {
  const [a,b] = threadGroups([projectRoom,{...projectRoom,id:'other'}],[
    {...item('done'),text:'群里',createdAt:10},
    {...item('done'),roomId:'other',text:'另一个聊天',createdAt:20},
    {...item('done'),post:{id:'done',contact:true},text:'私下',createdAt:30},
  ])[0]!.threads
  const contact = {...a!,contact:developer,timestamp:30}
  const rows = [a!,contact,b!]
  expect(historyPage(rows,true,new Map()).visible).toEqual([contact,b,a])
  expect(historyPage(rows,true,new Map([['home\0',0]])).visible).toEqual([a,contact,b])
})

test('短标题完整，长标题保留数字、ASCII 词、路径与组合表情，避免制造重名', () => {
  function compact(titles:string[]) {
    const rooms = titles.map((name,i) => ({ ...projectRoom,name,id:String(i) }))
    return sidebarProjects(threadGroups(rooms,[]),people)[0]!.threads.map(t => t.shortTitle)
  }
  const numbers = ['04','14','24','34']
  const short = numbers.map(n => '流程设计第' + n + '次')
  expect(compact(short)).toEqual(short)
  const prefix = '多端协作项目流程设计第'
  expect(compact(numbers.map(n => prefix+n+'次'))).toEqual(numbers.map(n => '多端…'+n+'次'))
  const paths = ['fooOne','fooTwo'].map(s => '👩‍💻📁/client/src/features/'+s+'.ts')
  expect(compact(paths)).toEqual(['👩‍💻📁…fooOne.ts','👩‍💻📁…fooTwo.ts'])
  const collision = ['开发','复核'].flatMap(s => ['04','05'].map(n => '多端'+s+'项目的流程设计第'+n+'次'))
  expect(new Set(compact(collision)).size).toBe(4)
  const smallSaving = ['第一个长的不同标题','第二个长的不同标题'].map(s => '一二三四'+s)
  expect(compact(smallSaving)).toEqual(smallSaving)
})

test('仅项目内完全同名的会话按独有分工或稳定序号区分，不显示创建时间，搜索不丢失标识', () => {
  const rooms = ['b','a','c'].map((id,i) => ({...projectRoom,id,name:i===2?'唯一':'同名',createdAt:120000,
    team:[{memberId:'planner'},{memberId:'coder',duty:['前端组件','接口联调','接口联调'][i]!}]}))
  const groups = () => sidebarProjects(threadGroups(rooms,[]),people)
  const tags = () => groups()[0]!.threads.map(t=>t.qualifier)
  expect(tags()).toEqual(['前端组件','接口联调',undefined])
  expect(searchTargets(groups(),people,'同名',[],undefined,{}).filter(t=>!t.member).slice(0,2)
    .map(t=>t.context)).toEqual(['前端组件 · demo','接口联调 · demo'])
  rooms[0]!.team = rooms[1]!.team
  rooms[0]!.createdAt += 60000
  expect(tags()).toEqual(['#2','#1',undefined])
  expect(searchTargets(groups(),people,'同名',[],undefined,{}).filter(t=>!t.member)
    .map(t=>t.context).join(' ')).not.toMatch(/\d\d:\d\d/)
  rooms[0]!.createdAt -= 60000
  expect(tags()).toEqual(['#2','#1',undefined])
  rooms.reverse()
  expect(tags()).toEqual([undefined,'#1','#2'])
})

test('较长分工保留首尾差异，长项目名下的同名会话也能直接辨认', () => {
  const rooms = ['前端组件','接口联调'].map((duty,i) => ({
    ...projectRoom, id:String(i), name:'同名的项目进展', createdAt:100,
    project:{ ...projectRoom.project,root:'/a/长期维护的跨平台协作工具主项目' },
    team:[{memberId:'planner'}, {memberId:'coder',duty:'跨平台协作工具的产品和工程支持' + duty}],
  }))
  const group = sidebarProjects(threadGroups(rooms,[]),people,'同名')[0]!
  expect(group.threads.map(t=>t.qualifier)).toEqual(['跨平…前端组件','跨平…接口联调'])
  expect(searchTargets([group],people,'同名',[],undefined,{}).map(t=>t.context))
    .toEqual(['跨平…前端组件 · 长期维护的跨平台协作工具主项目','跨平…接口联调 · 长期维护的跨平台协作工具主项目'])
})

test('刷新错误只显示原因，缺失原因回退目录不可用', () => {
  const prefix = "Error invoking remote method 'room:refresh': Error: "
  expect(errorMessage(Error(prefix + '目录已移动'), '项目目录不可用')).toBe('目录已移动')
  expect(errorMessage(Error(prefix), '项目目录不可用')).toBe('项目目录不可用')
})

test.each([
  ['设计系统实施与基础组件版本发布后维护职责分工跨平台第', '设计…第', ['1','2','3','4','5','6','7']],
  ['🇨🇳👩🏻‍⚕️跨平台维护职责分工第', '🇨🇳👩🏻‍⚕️…第', ['13','14']],
  ['设计系统实施与维护职责分工', '设计…', ['Batch13','Batch14']],
] as const)('同名历史的长尾分工、成员搜索与目标选项 %s', (prefix, head, batches) => {
  const name = '多端协作验收记录重点关注换人之后的历史保留以及移动端样式🇨🇳👩🏻‍⚕️'
  const rooms = batches.map(id => ({...projectRoom, id, name,
    team:[{memberId:'planner'},{memberId:'coder', duty:prefix+id+'批交付'}]}))
  const groups = sidebarProjects(threadGroups(rooms,[]),people,'开发')
  const tags = batches.map(id => head+id+'批交付')
  expect.soft(groups[0]!.threads.map(t=>t.qualifier)).toEqual(tags)
  const hits = searchTargets(groups,people,'开发',[],undefined,{}).filter(t=>t.room)
  expect.soft(hits.map(t=>t.context)).toEqual(tags)
  expect(groups[0]!.threads.map(threadOption)).toEqual(tags.map(tag=>tag+' · '+name))
})

test('兼任项目负责人时搜索保留身份，不重复展示已精简的长分工', () => {
  const rooms = ['13','14'].map(id => ({...projectRoom,id,name:'验收',leadId:'coder',
    team:[{memberId:'coder', duty:'设计系统实施与基础组件版本发布后维护职责分工跨平台第'+id+'批交付'}]}))
  const groups = sidebarProjects(threadGroups(rooms,[]),people,'开发')
  const hits = searchTargets(groups,people,'开发',[],undefined,{}).filter(t=>t.room)
  expect(hits.map(t=>t.context)).toEqual(['设计…第13批交付 · 项目负责人','设计…第14批交付 · 项目负责人'])
})

test('项目缩写不随搜索缩小范围，小维和普通项目明确区分', () => {
  const names = ['04','14','24','34'].map(n=>'移动平台设计系统第'+n+'次')
  const rooms = [...names,'小维','方案'].map(name=>({...projectRoom,project:undefined,name,id:name}))
  const master = {...rooms[4]!,kind:'coordinator' as const,id:'master'}
  const groups = (q='') => sidebarProjects(threadGroups(rooms,[]),people,q)
  for (const name of names) {
    const label = groups().find(g=>g.key===name)!.shortLabel
    expect.soft(label).toBe('移动…'+name.slice(-4))
    expect.soft(groups(name)[0]!.shortLabel).toBe(label)
  }
  const search = (q:string) => searchTargets(groups(q),people,q,[master],undefined,{})
  expect.soft(search('小维').map(t=>t.context)).toEqual(['跨项目','项目'])
  expect(search('方案')[0]!.context).toBe('')
})

test('范围匹配返回其他会话和命中分工，保持现有选择', () => {
  const rooms = ['网页维护','移动版发布'].map((name,i)=>({...projectRoom,name,id:String(i),
    team:i ? [{memberId:'coder',duty:'手势验收'}] : []}))
  const group = sidebarProjects(threadGroups(rooms,[]),[{...developer,name:'交互设计'}])[0]!
  for (const term of ['手势验收','交互设计','移动版发布']) {
    expect(scopeMatches(group,term).map(t=>t.room.id)).toEqual(['1'])
  }
  expect(group.threads[0]?.room.id).toBe('0')
  group.threads[1]!.qualifier = '#7'
  expect(scopeMatches(group,'#7')).toEqual([group.threads[1]])
})

test.each(['小维','阿乔'])('跨项目称呼 %s 与项目、成员及角色库同名仍可按身份检索', name=>{
  const members = [people[0]!, {...developer,name}]
  const project = {...projectRoom,name,project:undefined}
  const master = {...project,kind:'coordinator' as const,id:'master',leadId:people[0]!.id}
  const find = (q:string) => searchTargets(sidebarProjects(threadGroups([project],[]),members,q),members,q,[master],undefined,{})
  const hits = find(name)
  expect(hits.find(t=>t.room===master)).toMatchObject({name,context:'跨项目'})
  expect(hits.find(t=>t.room===project && !t.member)?.context).toContain('项目')
  expect(hits.find(t=>t.member && !t.room)?.badge).toBe('角色库')
  expect(hits.some(t=>t.room===project && t.badge===name)).toBe(true)
  expect(find(people[0]!.name).some(t=>t.room===master)).toBe(true)
})

test('角色审批标签统一，未知 ACP 模式保留原名或标识', async () => {
  const { approvalLabel } = await import('../src/app/public.ts')
  expect(approvalLabel('codex')).toBe('帮我批准')
  expect(approvalLabel('claude', '')).toBe('默认')
  expect(approvalLabel('codex', 'auto_review')).toBe('帮我批准')
  expect(approvalLabel('claude', 'dontAsk')).toBe('不询问')
  expect(approvalLabel('agy', 'default')).toBe('Request Review')
  expect(approvalLabel('agy', 'turbo')).toBe('Turbo')
  expect(approvalLabel('acp', 'team', '团队模式')).toBe('团队模式')
  expect(approvalLabel('acp', 'team')).toBe('team')
})

test('搜索多个助理时按名称或担任角色逐个列出并以会话编号区分',()=>{
  const assistants=['小南','小北'].map((name,i)=>({id:'a'+i,kind:'coordinator' as const,name,leadId:'coder',createdAt:i}))
  const search=(query:string)=>searchTargets([],people,query,assistants,undefined,{}).filter(t=>t.room)
  expect(search('小北').map(t=>t.key)).toEqual(['master:a1'])
  expect(search('开发').map(t=>t.key)).toEqual(['master:a0','master:a1'])
  expect(search('小').map(t=>t.name)).toEqual(['小南','小北'])
})

test('同一聊天中排队的消息不会替换运行或正在停止的状态', () => {
  const room = testRoom().rooms[0]!
  const state = (rows: Entry[]) => threadGroups([room], rows)[0]!.threads[0]!.active
  const waiting = { ...item('queued'), id: 'waiting' }
  expect(state([waiting])).toBe('queued')
  expect(state([item('stopping'), waiting])).toBe('stopping')
  expect(state([waiting, item('running')])).toBe('running')
  expect(state([item('running'), waiting])).toBe('running')
})

test('搜索优先完整称呼和当前项目的联系人，输入 @ 可在同名时直接找到项目成员',()=>{
  const master = { ...projectRoom, id:'master',kind:'coordinator' as const, name:'小维',leadId:'coder',project:undefined }
  const first = { ...projectRoom,id:'first',name:'小维文档',project:{...projectRoom.project,root:'/b/小维文档'} }
  const members=[people[0]!,{...developer,name:'小维'}]
  const rooms=threadGroups([first,projectRoom],[])
  const search=(term:string,list=members)=>searchTargets(sidebarProjects(rooms,list,term),list,term,[master],projectRoom,{})
  const all=search('小维')
  expect(all[0]?.room).toBe(master)
  expect(all[1]?.key).toBe('person:home:coder')
  expect(all.at(-1)?.key).toBe('library:coder')
  expect(search('@小维')[0]?.key).toBe('person:home:coder')
  expect(search('开发',people)[0]?.key).toBe('person:home:coder')
  expect(reconcileSearch({term:'小维',keys:all.map(t=>t.key),activeKey:all[1]!.key},'小维',all.reverse()).activeKey).toBe('person:home:coder')
})
