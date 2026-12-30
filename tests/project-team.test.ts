import { expect, test } from 'vitest'
import { registerAgents } from '../src/app/agents.ts'
import { apply } from '../src/app/commands.ts'
import { standalone } from '../fixtures/agents.ts'
import type { Assignment } from '../src/app/public.ts'
import { commandSchema } from '../src/app/requests.ts'
import { coordinatorProjectLabels, projectKey, projectLabels } from '../src/app/public.ts'
import { threadGroups } from '../src/ui/workspace-view.ts'
import { removeUnavailable } from '../src/ui/TeamEditor.tsx'
import { SQLiteStore } from '../src/storage/sqlite.ts'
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
  expect(get('second').dmMemberId).toBe(front)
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
  const change=commandSchema.parse({type:'setTeam',team,leadId:lead,roomId:'chat',scope:'project',
    rename:{from:'拾光',to:'拾光客户端'}})
  s=apply(s,change,'update',4)
  expect(get('chat').team).toEqual(team)
  expect(get('first').team).toEqual(team)
  expect(get('first').project?.root).toBe(folder.root)
  expect(projectLabels(s.rooms.toReversed()).get(folder.root)).toBe('拾光客户端')
  expect(()=>apply(s,change,'stale',5)).toThrow(/项目名称已更新/)
  expect(titles()).toEqual(before)
  expect(projectLabels(s.rooms).get('/back/app')).toBe('app')
})
