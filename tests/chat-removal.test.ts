import { expect, test } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { commandSchema } from '../src/app/requests.ts'
import { changes } from '../src/app/updates.ts'
import { receive } from '../src/ui/state.ts'
import { sidebarProjects, threadGroups } from '../src/ui/workspace-view.ts'
import { chatRemoval, type Entry, type Room, type Snapshot } from '../src/app/public.ts'

const group: Room = {
  ...testRoom().rooms[0]!, title:'产品讨论', project:{root:'/work/demo',kind:'folder'},
  team:[{memberId:'planner'},{memberId:'coder'}],
  chat:{memberId:'coder', version:2, participants:['planner','coder']},
}
const remove = chatRemoval(group,[message('public')])
function message(id:string, contact?:string): Entry {
  return {
    id,roomId:'home',memberId:contact ?? 'coder',text:id,post:contact ? {id,contact:true} : {id,group:true},
    status:'done',version:3,createdAt:1,updatedAt:3,result:'收到',error:'',
  }
}
function example(...entries:Entry[]): Snapshot {
  return {...testRoom(),rooms:[group],entries}
}
function erase(state: Snapshot, fields:object = remove) {
  return apply(state, commandSchema.parse(fields),'delete',10)
}

test('删除最后一个群聊时保留项目、成员和私聊，增量能清掉已删除的消息', () => {
  const state = example(message('public'),message('private','planner'))
  const next = erase(state)
  expect(next.rooms).toEqual([{id:'home',name:group.name,project:group.project,team:group.team,leadId:'planner',createdAt:0}])
  expect(next.entries).toEqual([state.entries[1]])
  const delta = changes(state,next)
  expect(delta).toMatchObject({removedEntries:['public'],entries:[]})
  expect(delta.removedRooms).toBeUndefined()
  expect(receive(state,delta)).toEqual(next)
})

test('删除普通聊天只移除该行，保留同目录的其他聊天，且不把其他项目当作同目录', () => {
  const state = example(message('public'))
  const other = {...group,id:'other',title:'保留聊天'}
  state.rooms.push(other)
  state.entries.push({...message('keep'),roomId:'other'})
  const ordinary = {...group,chat:{memberId:'planner',version:2}}
  state.rooms[0] = ordinary
  const next = erase(state)
  expect(next.rooms).toEqual([other])
  expect(next.entries).toEqual([state.entries[1]])
  expect(changes(state,next)).toEqual({delta:true,revision:0,removedRooms:['home'],rooms:[],entries:[]})
  state.rooms[1] = {...other,project:{root:'/work/elsewhere',kind:'folder'}}
  expect(erase(state).rooms.map(r=>r.id)).toEqual(['home','other'])
})

test('只删除指定成员私聊和它委派的工作，保留同群及其他私聊的记录', () => {
  const work: Entry = {...message('work'), cooperation:{
    contact:true,leadId:'planner',workerId:'coder',workId:'work',rootId:'private',phase:'work',teamEpoch:1,
  }}
  const state = example(message('public'),message('private','planner'),work,message('keep','coder'))
  const next = erase(state,chatRemoval(group,state.entries,'planner'))
  expect(next.rooms).toBe(state.rooms)
  expect(next.entries.map(e=>e.id)).toEqual(['public','keep'])
  expect(receive(state,changes(state,next))).toEqual(next)
})

test('单聊独立命名并验证旧名称，删除只清掉对应的名称，不改群名和成员身份', () => {
  const state = example(message('public'),message('mine','planner'),message('other','coder'))
  const rename = (s:Snapshot, contactId:string, title:string, from='') =>
    apply(s,commandSchema.parse({type:'renameChat',roomId:'home',contactId,from,title}),'rename',4)
  const old = chatRemoval(group,state.entries,'planner')
  const renamed = rename(rename(state,'planner','  排期  '),'coder','开发计划')
  expect(renamed.rooms[0]).toEqual({...group,contactTitles:{planner:'排期',coder:'开发计划'}})
  expect(renamed.members).toBe(state.members)
  expect(renamed.entries).toBe(state.entries)
  expect(()=>rename(renamed,'planner','新名称')).toThrow('聊天名称已更新')
  expect(()=>rename(renamed,'missing','新名称')).toThrow('单聊已不存在')
  expect(()=>erase(renamed,old)).toThrow('聊天已更新')
  const deleted = erase(renamed,chatRemoval(renamed.rooms[0]!,renamed.entries,'planner'))
  expect(deleted.rooms[0]).toEqual({...group,contactTitles:{coder:'开发计划'}})
  expect(rename(deleted,'coder','','开发计划').rooms[0]).toEqual(group)
  expect(erase(renamed).rooms[0]!.contactTitles).toEqual({planner:'排期',coder:'开发计划'})
})

test('受保护的是所删聊天。别的私聊可以继续工作，成员或消息变化必须重新确认', () => {
  const state = example(message('public'),{...message('live','planner'),status:'running'})
  expect(erase(state).entries[0]?.id).toBe('live')
  for (const status of ['running','stopping','queued','unknown'] as const) {
    expect(()=>erase(example({...message('public'),status}))).toThrow(/停止|中断/)
  }
  expect(()=>erase(state,{...remove,version:1})).toThrow(/更新/)
  expect(()=>erase(state,{...remove,title:'旧标题'})).toThrow(/更新/)
  expect(()=>erase(example(message('public'),message('new')))).toThrow(/更新/)
  expect(()=>erase(example({...message('public'),version:4}))).toThrow(/更新/)
  expect(()=>erase({...state,rooms:[{...group,board:{version:1,at:2,author:'user',goal:'新目标',items:[],counters:{}}}]})).toThrow(/更新/)
  expect(()=>erase({...state,rooms:[{...group,kind:'coordinator'}]})).toThrow(/助理/)
})

test('按项目删除一次清理名下聊天和协调关系，不影响同名其他目录，执行中或确认后新增聊天时全部保留', () => {
  const state = example(message('public'),message('private','planner'),{...message('sibling'),roomId:'second'})
  const other: Room = {...group,id:'keep',project:{kind:'folder',root:'/other/demo'}}
  state.rooms.push({...group,id:'second'},other,
    {kind:'coordinator',name:'小维',id:'master',leadId:'coder',createdAt:0,coordinated:['home','keep']})
  const command = {type:'deleteProject',roomId:'second',revision:state.revision}
  const next = erase(state,command)
  expect(next.rooms.map(r=>r.id)).toEqual(['keep','master'])
  expect(next.rooms[0]).toBe(other)
  expect(next.rooms[1]?.coordinated).toEqual(['keep'])
  expect(next.entries).toEqual([])
  expect(receive(state,changes(state,next))).toEqual(next)
  expect(()=>erase({...state, revision:1},command)).toThrow(/更新/)
  expect(()=>erase(state,{...command,roomId:'master'})).toThrow(/助理/)
  state.entries[1]!.status = 'running'
  expect(()=>erase(state,command)).toThrow(/停止/)
  expect(state.rooms).toHaveLength(4)
})

test('没有目录的项目按项目标识删除，允许在没有助理时移除最后一个项目', () => {
  const state = apply(testRoom(),{type:'createRoom',name:'项目',fromRoomId:'home'},'another',5)
  const next = erase(state,{type:'deleteProject',roomId:'another',revision:0})
  expect(next.rooms).toEqual([])
})

test('无目录项目删群后只保留成员私聊，项目归属不变，不会冒出一条新聊天', () => {
  const created = apply(testRoom(),{type:'createRoom',name:'项目',fromRoomId:'home'},'another',5)
  const state = apply(created,{type:'setChat',roomId:'another',memberId:'planner',version:1,participants:['planner','coder']},'group',6)
  state.entries.push({...message('private','coder'),roomId:'another'})
  const next = erase(state,chatRemoval(state.rooms[1]!,state.entries))
  const views = sidebarProjects(threadGroups(next.rooms,next.entries,next.members),next.members)
  expect(views).toHaveLength(1)
  expect(views[0]?.key).toBe('home')
  const kept = views[0]?.threads.find(t=>t.room.id==='another')
  expect(kept?.singleChats.map(c=>c.member.id)).toEqual(['coder'])
  expect(kept?.projectPlaceholder).toBe(true)
  const single = sidebarProjects(threadGroups([next.rooms[1]!],next.entries,next.members),next.members)
  expect(single[0]?.showThreads).toBe(false)
})
