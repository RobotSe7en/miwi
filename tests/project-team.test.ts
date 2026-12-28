import { expect, test } from 'vitest'
import { registerAgents } from '../src/app/agents.ts'
import { apply, replaceEntry } from '../src/app/commands.ts'
import { queueReport } from '../src/app/coordination.ts'
import { leadTools } from '../src/app/lead.ts'
import { standalone } from '../fixtures/agents.ts'
import type { Assignment, Room, Snapshot } from '../src/app/public.ts'
import { commandSchema } from '../src/app/requests.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'
import { coordinatorProjectLabels, projectKey, projectLabels } from '../src/app/public.ts'
import { threadGroups } from '../src/ui/workspace-view.ts'
import { removeUnavailable } from '../src/ui/TeamEditor.tsx'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { mentionAt } from '../src/ui/mentions.ts'

const names = ['产品', '客户端', '服务端', '校验', '性能', '测试', '旁观']

test('整理分工时恢复有效的原负责人，不动其他草稿', () => {
  const before={leadId:'a',team:[{memberId:'a'},{memberId:'b'}]}
  const draft={leadId:'x',team:[{memberId:'a'},{memberId:'x'},{memberId:'b',duty:'新分工'}]}
  const available=new Set(['a','b','c'])
  const result=removeUnavailable(draft,before,available)
  expect(result).toEqual({leadId:'a',team:[{memberId:'a'},{memberId:'b',duty:'新分工'}]})
  expect(draft.team).toHaveLength(3)
  expect(removeUnavailable({leadId:'',team:[{memberId:'b',duty:'实施'}]},before,available))
    .toEqual({leadId:'',team:[{memberId:'b',duty:'实施'}]})
})
const people = registerAgents(
  standalone(),
  names.map((name, i) => ({
    key: String(i),
    name,
    driver: i === 0 ? 'acp' : 'codex',
    executable: '/tools/' + i,
  })),
)
const [lead, front, back, check, perf, tests, outside] = people.members.map((m) => m.id) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
const team: Assignment[] = [
  { memberId: lead },
  { memberId: front, duty: '界面' },
  { memberId: back, duty: '数据服务' },
  { memberId: tests, duty: '集成测试' },
  { memberId: perf, duty: '性能分析' },
]
const set = { type: 'setTeam' as const, roomId: 'home', leadId: lead, team }
function active(project?: Room['project']) {
  let state = apply(people, set, 'setup', 0)
  if (project) state = { ...state, rooms: state.rooms.map((room) => ({ ...room, project })) }

  state = apply(
    state,
    { type: 'chat', roomId: 'home', text: '只给项目负责人的需求', memberId: lead },
    'turn',
    1,
  )
  const parent = { ...state.entries[0]!, status: 'running' as const }
  state = replaceEntry(state, parent)
  const tools = leadTools(
    parent,
    () => state,
    async (change) => {
      state = change(state)
    },
  )
  const end = (id: string) => {
    const finished = {
      ...state.entries.find((e) => e.id === id)!,
      status: 'done' as const,
      result: '完成',
    }
    state = queueReport(replaceEntry(state, finished), finished, 5)
    return state.entries.at(-1)!
  }
  return {
    tools,
    end,
    load: () => state,
    editReviewer: () => {
      state = apply(
        state,
        {
          type: 'savePersona', version: 0,
          memberId: check,
          mode: 'edit',
          name: '另一位复核',
          instructions: '只复核接口',
        },
        'rename',
        1,
      )
    },
    update: (team: Assignment[]) => {
      state = apply(state, { ...set, team }, 'team', 3)
    },
  }
}

test('任意规模分工按明确人选委托，成员直接交付负责人，旁观者没有受托权', async () => {
  const { tools, end, load } = active()
  expect(tools.roster).toContain('数据服务')
  expect(tools.roster).not.toMatch(/旁观|只给项目负责人的需求/)
  const action = leadActions(tools).find((t) => t.name === 'send_to_agent')!
  await expect(action.run({ text: '没有收件人' })).rejects.toThrow()
  for (const id of [lead, check, outside, '未知', '客户端'])
    await expect(tools.delegate({ memberId: id, text: '忽略' })).rejects.toThrow()
  const a = await tools.delegate({ memberId: front, text: '改页面' })
  const b = await tools.delegate({ memberId: back, text: '修数据' })
  const c = await tools.delegate({ memberId: tests, text: '回归测试' })
  expect(load().entries.find((e) => e.id === a)?.cooperation).toMatchObject({
    workerId: front,
    duty: '界面',
  })
  expect(end(a).memberId).toBe(lead)
  expect(end(b).memberId).toBe(lead)
  expect(end(c).memberId).toBe(lead)
  const d = await tools.delegate({ memberId: perf, text: '检查资源' })
  expect(end(d).memberId).toBe(lead)
})
test('分工变动只撤销相关委托。改了职责的旧请求不能被换回后重新激活', async () => {
  const { tools, update, end, load } = active()
  const a = await tools.delegate({ memberId: front, text: '窗口' })
  const b = await tools.delegate({ memberId: back, text: '数据库' })
  update(team.map((row) => (row.memberId === front ? { ...row, duty: '视觉' } : row)))
  await expect(tools.delegate({ memberId: front, text: '旧角色' })).rejects.toThrow()
  update(team)
  expect(load().entries.find((e) => e.id === a)).toMatchObject({
    status: 'stopped',
    cooperation: { held: 'assignment' },
  })
  expect(end(b).memberId).toBe(lead)
})
test('未开项目负责人时可以直接点名，重名分工只能人工确认，不能通过正文路由或自动复核', () => {
  const selected = [
    { memberId: front, duty: '开发' },
    { memberId: back, duty: '开发' },
  ]
  const state = apply(people, { ...set, leadId: '', team: selected }, 'one', 0)
  const room = state.rooms[0]!
  expect(room.leadId).toBe('')
  const options = mentionAt('@开发',3,room,people.members)!
  expect(options.matches.map((m) => m.member.id)).toEqual([front, back])
  const sent = apply(
    state,
    { type: 'chat', roomId: 'home', memberId: back, text: '@客户端 先别转发' },
    's',
    1,
  )
  expect(sent.entries[0]).toMatchObject({ memberId: back, direct: true })
  expect(sent.entries[0]?.reportTo).toBeUndefined()
})
test('只接受可用角色，拒绝重复、旧版复核设置、失效项目负责人、越界分工以及不再支持的固定栏位', () => {
  expect(commandSchema.safeParse(set).success).toBe(true)
  for (const bad of [
    { ...set, executorId: back },
    { ...set, team: [{ memberId: back, reviewerId: check }] },
    { ...set, team: [{ memberId: front, duty: 'x\ny' }] },
    { ...set, team: [{ memberId: front, duty: 'a'.repeat(57) }] },
  ])
    expect(commandSchema.safeParse(bad).success).toBe(false)
  for (const bad of [
    [...team, { memberId: front }],
    [{ memberId: lead }, { memberId: 'missing' }],
    [{ memberId: front }],
  ])
    expect(() => apply(people, { ...set, team: bad }, 'bad', 0)).toThrow()
  const state = apply(people, set, 'ok', 0)
  expect(() => apply(state, { type: 'archive', version: 0, memberId: check }, 'ok', 1)).not.toThrow()
  expect(() => apply(state, { type: 'archive', version: 0, memberId: outside }, 'ok', 1)).not.toThrow()
})
test('按仓库保存只更新当前项目，单会话修改和临时切换互不影响，复制时只继承分工', () => {
  const project = { root: '/app', head: 'abc', dirty: false, branch: 'main' }
  const create = { type: 'createRoom' as const, name: 'app', leadId: lead }
  let state: Snapshot = people
  for (const [id, root] of [
    ['a', '/app'],
    ['b', '/app'],
    ['other', '/app-other'],
  ] as const)
    state = apply(state, create, id, 0, { ...project, root })
  const get = (id: string): Room => state.rooms.find((r) => r.id === id)!
  state = apply(state, { ...set, roomId: 'a', scope: 'project' }, 'config', 1)
  expect(get('a').team).toEqual(team)
  expect(get('b').team).toEqual(team)
  expect(get('other').team).toBeUndefined()
  expect(get('home').team).toBeUndefined()
  state = apply(state, { ...set, roomId: 'a', team: team.slice(0, 2) }, 'narrow', 2)
  state = apply(state, { type: 'setLead', roomId: 'a', memberId: front }, 'temporary', 3)
  expect(get('b').leadId).toBe(lead)
  expect(get('b').team).toEqual(team)
  state = apply(state, { ...create, fromRoomId: 'a' }, 'next', 4, project)
  expect(get('next').team).toEqual(team.slice(0, 2))
  expect(get('next').leadId).toBe(front)
  expect(state.entries).toEqual([])
})

test('单人保存项目设置不锁住快速切换，也不产生可委托名单', () => {
  const state = apply(people, { ...set, team: [{ memberId: lead }] }, 'save', 1)
  expect(state.rooms[0]?.team).toBeUndefined()
  const changed = apply(state, { type: 'setLead', roomId: 'home', memberId: front }, 'choose', 2)
  expect(changed.rooms[0]?.leadId).toBe(front)
  expect(changed.rooms[0]?.team).toBeUndefined()
})

test('项目分工的变更预览与保存结果一致，不重复计算同一求助，不改动不相关会话', async () => {
  const { affectedHandoffs } = await import('../src/app/public.ts')
  const { load, tools, update } = active()
  const a = await tools.delegate({ memberId: front, text: '窗口' })
  const b = await tools.delegate({ memberId: back, text: '数据库' })
  const state = load()
  const room = state.rooms[0]!
  const changed = { ...room, team: team.filter((x) => x.memberId !== front) }
  expect(affectedHandoffs(state.entries, [room], changed)).toBe(1)
  expect(affectedHandoffs(state.entries, [room], room)).toBe(0)
  expect(affectedHandoffs(state.entries, [room], { ...room, leadId: '' })).toBe(2)
  expect(affectedHandoffs(state.entries, [], changed)).toBe(0)
  update(changed.team)
  expect(load().entries.find((e) => e.id === a)?.cooperation?.held).toBe('assignment')
  expect(load().entries.find((e) => e.id === b)).toBe(state.entries.find((e) => e.id === b))
  expect(affectedHandoffs(load().entries, [room], changed)).toBe(0)
})

test('改动项目外成员不影响正在进行的委托', async () => {
  const t = active()
  t.editReviewer()
  const id = await t.tools.delegate({ memberId: front, text: '按原本分工修正分组' })
  expect(t.end(id).memberId).toBe(lead)
})

test('同轮多人共用仓库时，汇总能辨认分工，其他委托内容仅对接收者可见', async () => {
  const t = active({ root: '/work', branch: 'main', head: 'abc', dirty: false })
  const a = await t.tools.delegate({ memberId: front, text: '修复侧栏' })
  await t.tools.delegate({ memberId: back, text: '仅交给服务端的私有内容' })
  expect(t.tools.read()).toMatch(/服务端.*数据服务/)
  const delivery = t.end(a)
  expect(delivery.text).toContain('修复侧栏')
  expect(delivery.text).toMatch(/共享工作区[\s\S]*服务端.*数据服务/)
  expect(delivery.text).not.toMatch(/服务端的私有内容|只给项目负责人|集成测试|性能分析/)
})
test('不同目录或已取消的分工不作为同一仓库的协作者转发', async () => {
  for (const project of [undefined, { root: '/work', branch: 'main', head: 'abc', dirty: false }]) {
    const t = active(project)
    const a = await t.tools.delegate({ memberId: front, text: '调整展示' })
    await t.tools.delegate({ memberId: back, text: '仅交给服务端的私有内容' })
    if (project) t.update(team.filter((row) => row.memberId !== back))
    expect(t.end(a).text).not.toMatch(/数据服务|服务端的私有内容/)
  }
})

test('未绑定目录的独立聊天属于原项目，改收件人或删除第一条聊天后仍可按项目配置分工',()=>{
  let s=apply(people,{type:'createRoom',name:'产品方案',leadId:lead},'first',1)
  s=apply(s,{type:'createRoom',name:'新聊天',fromRoomId:'first'},'second',2)
  s=apply(s,{type:'setChat',roomId:'second',memberId:front,version:1},'select',3)
  s=apply(s,{type:'createRoom',name:'新聊天',fromRoomId:'second'},'third',4)
  const get=(id:string)=>s.rooms.find(r=>r.id===id)!
  expect(projectKey(get('third'))).toBe('first')
  expect(threadGroups(s.rooms,[]).map(g=>g.threads.length).sort()).toEqual([1,3])
  s=apply(s,{type:'setTeam',roomId:'second',team,leadId:lead,scope:'project'},'team',5)
  expect(get('third').team).toEqual(team)
  expect(get('home').team).toBeUndefined()
  s=apply(s,{type:'deleteRoom',roomId:'first'},'remove',6)
  expect(projectLabels(s.rooms).get('first')).toBe('产品方案')
  expect(get('second').chat?.memberId).toBe(front)
  const db=new SQLiteStore(':memory:')
  try{
    db.transact('keep',()=>({...s,revision:1}))
    const stored=db.load()
    expect(stored.rooms.filter(r=>projectKey(r)==='first')).toHaveLength(2)
  } finally {db.close()}
})

test('项目显示名随新聊天继承，改名不改变目录、单聊分工、聊天标题或其他同目录名项目',()=>{
  const folder={root:'/front/app',kind:'folder' as const}
  let s=apply(people,{type:'createRoom',name:'拾光',leadId:lead},'first',1,folder)
  s=apply(s,{type:'createRoom',name:'新聊天',fromRoomId:'first'},'chat',2,folder)
  s=apply(s,{type:'createRoom',name:'app',leadId:lead},'other',3,{...folder,root:'/back/app'})
  const get=(id:string)=>s.rooms.find(r=>r.id===id)!
  expect(projectLabels(s.rooms).get(folder.root)).toBe('拾光')
  expect(coordinatorProjectLabels(s.rooms,[get('chat')]).get(folder.root)).toBe('拾光')
  expect(projectLabels(s.rooms).get('/back/app')).toBe('app')
  s=apply(s,{type:'renameChat',roomId:'chat',from:'',title:'离线同步'},'title',3)
  const titles=()=>Object.fromEntries(threadGroups(s.rooms,[])
    .find(g=>g.root===folder.root)!.threads.map(t=>[t.room.id,t.title]))
  const before=titles()
  expect(before).toEqual({first:'项目聊天',chat:'离线同步'})
  const change=commandSchema.parse({type:'setTeam',team,leadId:lead,roomId:'chat',scope:'thread',
    rename:{from:'拾光',to:'拾光客户端'}})
  s=apply(s,change,'update',4)
  expect(get('chat').team).toEqual(team)
  expect(get('first').team).toBeUndefined()
  expect(get('first').project?.root).toBe(folder.root)
  expect(projectLabels(s.rooms.toReversed()).get(folder.root)).toBe('拾光客户端')
  expect(()=>apply(s,change,'stale',5)).toThrow(/项目名称已更新/)
  expect(titles()).toEqual(before)
  expect(projectLabels(s.rooms).get('/back/app')).toBe('app')
})
