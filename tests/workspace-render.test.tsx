import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import type { Entry, Member, Room } from '../src/app/public'
import { Workspace } from '../src/ui/Workspace'
import { Conversation } from '../src/ui/Conversation'
import * as composition from '../src/ui/useDrafts'
import { visibleEntries, threadGroups } from '../src/ui/workspace-view'
import { draftKey } from '../src/ui/drafts'
import type { Live } from '../src/ui/live'

const members = ['产品经理','实施','验收'].map((name): Member => ({
  id:name, name, driver:'codex', description:name, canWrite:false,
}))
const room: Room = {
  id:'r', name:'账本', leadId:'产品经理', createdAt:1,
  project:{root:'/work/账本', branch:'main', head:'abc123', dirty:false},
  team:members.map(m => ({memberId:m.id})),
}
function turn(id: string, memberId: string, text: string, extra?: Partial<Entry>): Entry {
  return {id, roomId:room.id, memberId, text, result:text+'的答复', error:'', direct:true,
    status:'done', version:1, createdAt:1, updatedAt:1, ...extra}
}
const turns = [
  turn('1','实施','实施私聊首句'),
  turn('2','验收','验收私聊首句'),
  turn('3','实施','核算交付',{stepCount:2}),
  turn('4','验收','独立复核',{direct:false, originId:'3', reportIds:['3'], role:'review'}),
  turn('5','验收','验收复述'),
  turn('6','实施','实施复述',{originId:'2'}),
]
const useDrafts = composition.useDrafts
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function render(focus?: string, entries = turns, live: Record<string,Live> = {}, rooms = [room], title = '', mobile = false, lastRoom = '',expanded=false) {
  vi.stubGlobal('window', {room:{mobile}})
  if (title) rooms = rooms.map(r => r.id === 'r' ? { ...r, title } : r)
  vi.stubGlobal('localStorage', {getItem:(key: string) => key === 'lastRoom' ? lastRoom : key==='expandedProjects'&&expanded?JSON.stringify([room.project!.root]):null})
  vi.spyOn(composition,'useDrafts').mockImplementation((...args) => ({
    ...useDrafts(...args), addresses:{r:{focus}},
    slots:new Set(rooms.flatMap(r => r.coordinated ?? []).map(id => draftKey(id,'实施'))),
  }))
  const html = renderToStaticMarkup(<Workspace snapshot={{rooms,members,entries,revision:1}}
    catalog={[]} dispatch={async () => ''} live={live} onScan={async () => []} scanError="" />)
  const ids = [...html.matchAll(/data-entry-id="([^"]+)"/g)].map(m => m[1])
  return {html, ids, header:html.match(/<header>.*?<\/header>/s)![0]}
}

test('会话是否续接和缓存读取各自显示在姓名提示中，未回报用量不猜测命中',()=>{
  const {html}=render('实施',[
    turn('first','实施','首次',{capability:'model-one',inference:{usage:{scope:'last',input:1260,cached:0}}}),
    turn('next','实施','追问',{capability:'model-two',inference:{continuation:'restored',usage:{scope:'turn',input:320,cached:310}}}),
    turn('acp','实施','单列',{capability:'model-acp',inference:{usage:{scope:'turn',input:9266,cached:49030,totalInput:58296}}}),
    turn('hit','实施','部分',{capability:'model-hit',inference:{usage:{scope:'last',input:1000,cached:710}}}),
    turn('missing','实施','无回报',{capability:'model-three',inference:{continuation:'restored'}}),
  ])
  expect(html).toMatch(/title="model-one[^"]*最近一次请求[^"]*输入 1260[^"]*缓存读取 0[^"]*缓存读取占比 0.0%"/)
  expect(html).toMatch(/title="model-acp[^"]*本轮[^"]*总输入 58296[^"]*缓存读取 49030[^"]*缓存读取占比 84.1%"/)
  expect(html).toMatch(/title="model-hit[^"]*缓存读取占比 71.0%"/)
  expect(html).toMatch(/title="model-two[^"]*已恢复原会话[^"]*本轮[^"]*缓存读取 310"/)
  expect(html).toMatch(/title="model-three[^"]*已恢复原会话[^"]*未报告缓存用量"/)
  expect(html).not.toContain('展开执行过程')
})

test('验收只见自己的两次直聊，项目标题、搜索和侧栏不使用私人首句', () => {
  const {html, ids, header} = render('验收')
  expect(ids).toEqual(['2','5'])
  expect(header).toContain('title="验收">验收</h1>')
  expect(header).toContain('账本 · main')
  expect(header).not.toMatch(/lead-picker|重命名聊天/)
  expect(html).not.toMatch(/实施私聊首句|独立复核/)
})
test('实施直聊仅显示独立回复和跨成员引用，执行详情默认折叠', () => {
  const {html, ids, header} = render('实施',turns,{},[room],'对账')
  expect(ids).toEqual(['1','3','6'])
  expect(header).toContain('账本 · 对账 · main')
  expect(html.match(/data-entry-id="3".*?<\/article>/s)?.[0]).not.toContain('前往 验收 的复核记录')
  expect(html).toContain('查看引用')
  expect(html).not.toContain('验收私聊首句')
})
test('群聊的收件人由负责人设置唯一确定，输入框不再提供第二个收件人选择',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const {html}=render(undefined,[],{},[group])
  expect(html).toContain('群负责人 产品经理')
  expect(html).not.toContain('aria-label="收件人 ')
  expect(html).not.toMatch(/群聊上下文|接着聊|另起话题|单次独立/)
})

test('群聊输入框固定显示项目负责人，私聊仍可选择收件人', () => {
  const group: Room = {
    ...room,
    chat: { memberId: '验收', participants: members.map((m) => m.id), version: 2 },
  }
  const footer = (focus?: string) => render(focus, [], {}, [group]).html.split('<footer').at(-1)!
  expect(footer()).toContain(
    'class="group-lead">群负责人</span><span class="truncate">产品经理</span>',
  )
  expect(footer()).not.toMatch(/<button[^>]*aria-label="群负责人|选择群负责人/)
  expect(footer()).not.toContain('aria-label="收件人 ')
  expect(footer('实施')).not.toContain('class="group-lead"')
  expect(footer('实施')).toContain('aria-label="收件人 实施"')
})

test('主持人交接时显示真实活动和模型，交接正文不进入群聊',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const panel={rootId:'p',ownerId:'产品经理',ownerVersion:0,invited:members.slice(0,2).map(m=>({memberId:m.id,version:0}))}
  const row=turn('p','产品经理','请你们讨论一下',{role:'arrange',status:'running',result:'',post:{id:'p',group:true,panel}})
  const view=(p:Live)=>render(undefined,[row],{p},[group]).html
  expect(view({})).toContain('正在准备交接')
  const thinking=view({model:'Gemini Neon (XHigh)',activity:'正在思考'})
  expect(thinking).toContain('正在思考')
  expect(thinking).toContain('Gemini Neon (XHigh)')
  expect(thinking).not.toContain('正在安排回复')
  const writing=view({activity:'正在回复',text:'内部交接内容'})
  expect(writing).toContain('正在整理交接内容')
  expect(writing).not.toContain('内部交接内容')
})

test('手机上只共享当前聊天时，保留群里主动引用的片段，隐藏无法跳转的原文入口',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const quote={entryId:'private',version:1,part:'result' as const,text:'只引用这句'}
  const message=turn('public','实施','请按这个约定检查',{post:{id:'public',group:true,quote},originId:quote.entryId})
  const {html}=render(undefined,[message],{},[group],'',true)
  expect(html).toContain('只引用这句')
  expect(html).not.toMatch(/查看引用原文|查看引用消息/)
})

test('项目全貌保留六条记录与项目负责人、重命名入口', () => {
  const {ids,header} = render()
  expect(ids).toEqual(['1','2','3','4','5','6'])
  expect(header).toContain('>账本</h1>')
  expect(header).toContain('>项目负责人</span>')
  expect(header).toContain('aria-label="项目负责人"')
  expect(header).toContain('重命名聊天')
})
test('项目负责人无交流时自然空白，项目仍能以第一条公开消息命名', () => {
  const {ids,header} = render(room.leadId)
  expect(ids).toEqual([])
  expect(header).toContain('>产品经理</h1>')
  expect(threadGroups([room],[...turns,turn('7',room.leadId,'公开讨论',{direct:false})])[0]?.threads[0]?.title).toBe('公开讨论')
})

const work = {teamEpoch:0, rootId:'a', workId:'b', leadId:room.leadId, workerId:'实施', phase:'work' as const}
test.each([
  ['待授权',{status:'running'}], ['失败',{status:'failed'}], ['待核对',{status:'unknown'}],
  ['待回复',{cooperation:{...work,phase:'help'}}],
] as const)('被过滤记录在顶栏提供%s入口', (label, extra) => {
  const hidden = turn('x',room.leadId,'其他内容',extra)
  const live: Record<string,Live> = label === '待授权' ? {x:{permission:{description:'操作',requestId:'a'}}} : {}
  const {html} = render('验收',[...turns,hidden],live)
  expect(html.match(/<button class="waiting".*?<\/button>/s)?.[0]).toContain(label)
  expect(html).not.toContain('其他内容')
  if (label === '待授权') expect(html).not.toContain('停止 产品经理')
})
test.each(['运行中','待授权','待核对','待回复'])('单聊的%s标在对应成员上，不串到群聊或另一位成员',label=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const status=label==='待核对'?'unknown':label==='待回复'?'done':'running'
  const e=turn('solo','实施','私下确认',{post:{id:'solo',contact:true},status,
    cooperation:label==='待回复'?{...work,leadId:'实施',phase:'help',contact:true}:undefined})
  const live:Record<string,Live>=label==='待授权'?{solo:{permission:{description:'批准当前操作',requestId:'p'}}}:{}
  const {html}=render(undefined,[e],live,[group],'',false,group.id,true)
  const buttons=html.match(/<button [^>]*>.*?<\/button>/gs)??[]
  const badge='aria-label="'+label+'"'
  expect(buttons.find(b=>b.includes('class="project-person"')&&b.includes('@实施'))).toContain(badge)
  expect(buttons.find(b=>b.includes('class="project-person"')&&b.includes('@验收'))).not.toContain(badge)
  expect(buttons.find(b=>b.includes('class="thread"'))).not.toContain(badge)
})

test('成员或助理向用户澄清时，来源回到原问题，不标成引用',()=>{
  const ask=turn('ask','产品经理','',{direct:false,originId:'question',question:true,result:'哪一天上线？'})
  const question=turn('question','产品经理','安排发布',{direct:false})
  const {html}=render(undefined,[question,ask])
  expect(html).toContain('aria-label="原问题"')
  expect(html).not.toContain('aria-label="查看引用"')
})

test('助理改由别的角色担任后，保留历史提问但不提供无效的回复操作',()=>{
  const master={...room,kind:'coordinator' as const,leadId:'验收'}
  const earlier=turn('ask','产品经理','',{question:true,result:'需要延后吗？'})
  const later=turn('latest','验收','',{question:true,result:'今天就开始吗？'})
  const {html}=render(undefined,[earlier,later],{},[master])
  expect(html).toContain('需要延后吗？')
  expect(html.match(/回复问题/g)).toHaveLength(1)
})

test('单聊重试成功不再向群聊提示之前的失败，跨消息重试可定位原问题',()=>{
  const group={...room,chat:{memberId:'实施',participants:['实施','验收'],version:1,groupVersion:1}}
  const post={id:'first',contact:true as const}
  const entries=[turn('first','实施','开发检查',{post,status:'failed',error:'连接中断',result:''}),
    turn('other','实施','另一个问题',{post:{id:'other',contact:true}}),
    turn('retry','实施','开发检查',{post,result:'已核对'})]
  expect.soft(render(undefined,entries,{},[group]).html).not.toMatch(/class="waiting"[^>]*>[^<]*失败/)
  const {html}=render('实施',entries,{},[group])
  expect.soft(html).not.toContain('>重试<')
  expect(html).toContain('aria-label="查看重试的原问题"')
})

test('项目负责人保留自己的协作分支和项目负责人委托，排除无关复核及小维单独点名的委托', () => {
  const relay = {scopeEpoch:1,id:'c',rootId:'master',masterRoomId:'m',masterLeadId:'m',
    targetRoomId:'r',targetMemberId:room.leadId,targetLabel:'账本',phase:'dispatch' as const,mode:'lead' as const}
  const all = [...turns,turn('a',room.leadId,'讨论',{direct:false}),
    turn('b','实施','受托',{cooperation:work}),
    turn('c',room.leadId,'项目负责人委托',{relay}),
    turn('d','验收','复核',{cooperation:{...work,rootId:'c',phase:'review'},reportIds:['b']}),
    turn('e',room.leadId,'独立复核',{role:'review',reportIds:['1']}),
    turn('f','实施','小维点名',{relay:{...relay,id:'f',mode:'member',targetMemberId:'实施'},
      cooperation:{...work,rootId:'f',workId:'f'}}),
    turn('g','验收','点名复核',{cooperation:{...work,rootId:'f',workId:'f',phase:'review'}})]
  expect(visibleEntries(all,room,room.leadId).map(e=>e.id)).toEqual(['a','b','c','d'])
  expect(visibleEntries(all,room,'实施').map(e=>e.id)).toEqual(['1','3','6'])
  expect(visibleEntries(all,room,'新成员')).toEqual([])
  expect(visibleEntries(all,{...room,leadId:''})).toEqual(all)
  expect(visibleEntries(all,{...room,kind:'coordinator'},'实施')).toEqual(all)
})

test('展开项目时聊天行不显示助理协调的链接图标，保留项目的协调说明', () => {
  const project = {...room, title:'需求讨论', chat: {memberId:room.leadId,version:1}}
  const master: Room = {id:'master',name:'小维',leadId:room.leadId,createdAt:0,
    kind:'coordinator',coordinated:[room.id]}
  const {html} = render(undefined,[],{},[master,project],'',false,room.id,true)
  expect(html).toContain('class="thread"')
  expect(html).toContain('aria-description="由小维协调"')
  expect(html).not.toContain('class="linked"')
})

test('项目菜单提供设置，普通聊天、群聊和已有单聊提供置顶、重命名、删除菜单', () => {
  const group: Room = {...room,title:'发布排期',chat:{memberId:'验收',participants:members.map(m=>m.id),version:2}}
  const single: Room = {...room,id:'s',title:'预算',chat:{memberId:'实施',version:1}}
  const entry = turn('solo','实施','私下确认',{post:{id:'solo',contact:true}})
  const {html} = render(undefined,[entry],{},[group,single],'',false,room.id,true)
  const menu = html.match(/role="menu" aria-label="账本的项目菜单".*?<\/div>/s)?.[0]
  expect(menu).toMatch(/置顶.*设置.*删除/)
  for (const name of ['发布排期的群聊菜单','预算的聊天菜单','实施的单聊菜单']) {
    const actions = html.split('role="menu" aria-label="'+name+'"')[1]?.split('</div>')[0]
    expect(actions).toMatch(/置顶.*重命名.*删除/)
  }
  expect(html).not.toContain('验收的单聊菜单')
  expect(html).not.toContain('remove-chat')
})

test('同名目录侧栏保留差异词和完整叶目录，完整路径标签仍可访问', () => {
  const paths = [
    ['wim-test-h6c5v/一人项目','wim/一人项目'], ['工作 小组/一人项目','工作/一人项目'],
    ...['04','14','24'].map(n=>['研发公共基础平台 Sprint'+n+' 工程/client',n+'/client']),
    ...['09','19'].map(n=>['Web Release '+n+'/server',n+'/server']),
  ]
  const rooms = paths.map(([path],i): Room => ({...room,id:String(i),name:path!.split('/').at(-1)!,
    project:{kind:'folder',root:'/work/'+path}}))
  const master: Room = {id:'master',name:'小维',leadId:room.leadId,createdAt:0,
    kind:'coordinator',coordinated:rooms.map(r=>r.id)}
  const {html} = render(undefined,[],{},[master,...rooms])
  expect(html.match(/class="draft-dot"/g)).toHaveLength(paths.length)
  expect(html.match(/aria-description="由小维协调"/g)).toHaveLength(paths.length)
  expect(html).not.toContain('class="linked"')
  expect(html.match(/class="icon project-settings"/g)).toHaveLength(paths.length)
  for (const [path,short] of paths) {
    expect(html.includes('title="'+path+'"')).toBe(true)
    expect.soft(html.includes('>'+short+'</span>'),path).toBe(true)
  }
})

test('空直聊使用空白会话布局，其他成员的记录不改变输入区位置', () => {
  const {html} = render(room.leadId)
  expect(html).toContain('data-starter="true"')
  expect(html).toContain('class="starter"')
})

test('小维保留已删除项目的历史回传，禁用已不存在的定位入口', () => {
  const master: Room = {...room, kind:'coordinator', name:'小维', project:undefined}
  const report = turn('return',room.leadId,'回传',{reportIds:['root'], originId:'root', relay:{
    mode:'lead', phase:'return', scopeEpoch:0, rootId:'root', masterRoomId:room.id, masterLeadId:room.leadId,
    id:'dispatch', targetRoomId:'gone', targetLabel:'原项目', targetMemberId:'实施',
  }})
  const {html,ids} = render(undefined,[report],{},[master])
  expect(ids).toEqual(['return'])
  expect(html.includes('来自 已删除项目')).toBe(true)
  expect(html).toMatch(/class="source-link" disabled=""/)
  const retained = render(undefined,[report],{},[master,{...room,id:'gone'}])
  expect(retained.html).toMatch(/class="source-link" disabled=""/)
})

test('隐藏的权限与求助入口排在历史失败之前', () => {
  const {html} = render('验收',[
    turn('old','实施','旧失败',{status:'failed'}),
    turn('help',room.leadId,'待办',{cooperation:{...work,phase:'help'}}),
    turn('now','实施','新请求',{status:'running'}),
  ],{now:{permission:{requestId:'now',description:'操作'}}})
  const buttons = [...html.matchAll(/class="waiting">([^<]+)/g)].map(m=>m[1])
  expect(buttons).toEqual(['待授权 · 实施','待回复 · 产品经理','失败 · 实施'])
})

test('手机直聊在连接状态旁显示项目名，不能用已脱敏的路径作项目名', () => {
  const phone: Room = {...room, project:{...room.project!, root:'电脑上的项目'}}
  const {header,ids} = render('验收', turns, {}, [phone], '', true)
  expect(ids).toEqual(['2','5'])
  expect(header).toContain('>验收</h1>')
  expect(header).toContain('账本 · main')
  expect(header).not.toContain('电脑上的项目')
})

test('跨项目入口、设置和同名项目跟随已保存称呼', () => {
  const master: Room = {id:'master',kind:'coordinator',name:'阿乔',leadId:'',createdAt:0,coordinated:['r']}
  const {html,header} = render(undefined,[],{},[master,{...room,name:master.name,project:undefined}])
  for (const label of ['aria-label="阿乔"','title="跨项目"','aria-label="项目 阿乔"','由阿乔协调','为阿乔选择角色'])
    expect(html.includes(label),label).toBe(true)
  expect(header).toContain('阿乔设置')
  expect(header).toContain('>阿乔</h1>')
})

test('跨项目委托来源和返回链接随称呼更新', () => {
  const master: Room = {id:'master',kind:'coordinator',name:'清风',leadId:'验收',createdAt:0}
  const dispatch = turn('ask',room.leadId,'核算',{relay:{
    mode:'lead',phase:'dispatch',scopeEpoch:0,rootId:'root',masterRoomId:master.id,masterLeadId:master.leadId,
    id:'ask',targetRoomId:room.id,targetLabel:room.name,targetMemberId:room.leadId,
  }})
  const {html} = render(undefined,[dispatch],{},[room,master],'',false,room.id)
  for (const label of ['来自 清风','查看清风的原消息','清风（验收）→ 项目负责人 产品经理'])
    expect(html.includes(label),label).toBe(true)
})

test.each(['r','master'])('跨项目回传待授权时显示当前称呼，当前房间 %s',lastRoom=>{
  const master: Room = {id:'master',kind:'coordinator',name:'小北',leadId:'验收',createdAt:0,coordinated:[room.id]}
  const relay = {mode:'lead' as const,scopeEpoch:0,rootId:'root',masterRoomId:master.id,masterLeadId:master.leadId,
    id:'ask',targetRoomId:room.id,targetLabel:room.name,targetMemberId:room.leadId}
  const entries = [
    turn('root','验收','委托',{roomId:master.id,direct:false}),
    turn('ask',room.leadId,'处理',{relay:{...relay,phase:'dispatch'}}),
    turn('report','验收','回传',{roomId:master.id,status:'running',relay:{...relay,phase:'return'}}),
  ]
  const live = {report:{permission:{requestId:'p',description:'授权'}}}
  const {html} = render(undefined,entries,live,[master,room],'',false,lastRoom)
  expect(html.includes(lastRoom===room.id ? '小北 · 验收 请求授权' : '小北 待授权')).toBe(true)
})

function namedButton(html:string, className:string, label:string, name:string) {
  const button = [...html.matchAll(/<button [^>]*>.*?<\/button>/gs)]
    .map(match=>match[0]).find(b=>b.includes('class="'+className+'"') && b.includes('aria-label="'+label+'"'))
  expect(button,className).toBeDefined()
  expect(button).toContain('title="'+label+'"')
  expect(button).toContain('class="truncate">'+name+'</span>')
  return button!.replace(/<[^>]+>/g,'')
}

const longNames = ['W'.repeat(32),'维'.repeat(32)]
test.each(longNames)('未选项目与成员时侧栏、页头和选择角色按钮保留长称呼与动作 %s', name=>{
  const master: Room = {id:'master',kind:'coordinator',name,leadId:'',createdAt:0}
  const {html,header} = render(undefined,[],{},[master])
  const link = html.match(/<button class="master-link".*?<\/button>/s)![0]
  expect(link).toContain('title="跨项目"')
  expect(link).toContain('aria-label="'+name+'"')
  expect(link).toContain('class="truncate" title="'+name+'">'+name+'</span>')
  expect(header).toContain('aria-label="'+name+'设置"')
  expect(header).toContain('>助理设置</span>')
  expect(namedButton(html,'btn primary','为'+name+'选择角色',name)).toBe('为'+name+'选择角色')
})

test.each(longNames)('来源与跨项目授权按钮只截断中间名称 %s', name=>{
  const master: Room = {id:'master',kind:'coordinator',name,leadId:'验收',createdAt:0}
  const dispatch = turn('ask',room.leadId,'核算',{relay:{
    mode:'lead',phase:'dispatch',scopeEpoch:0,rootId:'root',masterRoomId:master.id,masterLeadId:master.leadId,
    id:'ask',targetRoomId:room.id,targetLabel:room.name,targetMemberId:room.leadId,
  }})
  const root = turn('root','验收','委托',{roomId:master.id,status:'running'})
  const {html} = render(undefined,[root, dispatch],{root:{permission:{requestId:'p',description:'授权'}}},[room,master],'',false,room.id)
  expect(namedButton(html,'source-link','查看'+name+'的原消息',name)).toBe('查看'+name+'的原消息')
  expect(namedButton(html,'waiting',name+' · 验收 请求授权',name)).toContain('验收 请求授权')
})

for (const state of ['待授权','待回复']) test.each(longNames)('回传保留路径与'+state+'，长名可单独省略 %s', name=>{
  const master: Room = {id:'master',kind:'coordinator',name:state==='待授权' ? name : '小维',leadId:'验收',createdAt:0,coordinated:[room.id]}
  const relay = {mode:'lead' as const,scopeEpoch:0,rootId:'root',masterRoomId:master.id,masterLeadId:master.leadId,
    id:'ask',targetRoomId:room.id,targetLabel:room.name,targetMemberId:room.leadId}
  const entries = [
    turn('root','验收','委托',{roomId:master.id,direct:false}),
    turn('ask',room.leadId,'处理',{relay:{...relay,phase:'dispatch'}}),
  ]
  const live: Record<string,Live> = {}
  if (state==='待授权') {
    entries.push(turn('report','验收','回传',{roomId:master.id,status:'running',relay:{...relay,phase:'return'}}))
    live.report = {permission:{requestId:'p',description:'授权'}}
  } else {
    entries.push(turn('question',room.leadId,'询问',{actor:{name,version:1},cooperation:{...work,rootId:'ask',phase:'help'}}))
  }
  const {html} = render(undefined,entries,live,[master,room],'',false,master.id)
  const line = html.match(/<button class="relay-line".*?<\/button>/s)![0]
  const title = line.match(/title="([^"]+)"/)![1]
  expect(title).toContain(room.name)
  expect(title).toContain(name+' '+state)
  expect(line).toContain('aria-label="'+title+'"')
  const status = line.match(/<small.*?<\/small>/s)![0]
  expect(status).toContain('class="truncate">'+name+'</span>')
  expect(status.replace(/<[^>]+>/g,'')).toContain(state)
})

test('公开思考摘要在当前成员的执行过程里显示，不成为单独的群消息',()=>{
  const row=turn('x','实施','执行',{status:'running',result:'',post:{group:true,id:'x'}})
  const {html,ids}=render(undefined,[row],{x:{steps:[{
    kind:'summary',index:0,at:1,state:'running',detail:'核对前面的决定。',
  }]}})
  expect(ids).toEqual(['x'])
  expect(html).toContain('aria-label="思考摘要"')
  expect(html.match(/核对前面的决定。/g)).toHaveLength(1)
})

test.each(['running','stopping','failed','done'] as const)('执行区域默认可见性和静默完成态 %s', status=>{
  const row = turn('x','实施','执行',{status,stepCount:1})
  const {html} = render('实施',[row],{x:{steps:[{kind:'command',index:0,at:1,state:'done',detail:'rg test'}]}})
  expect(html).not.toMatch(/step-count|1 步|aria-label="完成"/)
  if (status==='done') expect(html).not.toContain('aria-label="执行步骤"')
  else {
    expect(html).toContain('aria-label="收起执行过程"')
    expect(html).toContain('aria-label="执行步骤"')
    expect(html).toContain('rg test')
  }
})

test('主动取消初始助理的身份后，空白页提供选择角色的入口，不展示无法投递的输入框',()=>{
  const master:Room = {kind:'coordinator',id:'r',name:'小禾',createdAt:0,leadId:''}
  const {html}=render(undefined,[],{},[master])
  expect.soft(html).toContain('为小禾选择角色')
  expect.soft(html).not.toContain('aria-label="发送"')
})

test('多聊天项目快捷切换只调整当前聊天，未委托的内置助理也能查阅项目',()=>{
  const sibling:Room={...room,id:'sibling',chat:{memberId:'实施',version:1}}
  const {header}=render(undefined,[],{},[room,sibling])
  expect(header).toContain('aria-label="聊天负责人"')
  expect(header).not.toContain('更换项目负责人')
  const master:Room={id:'coordinator',kind:'coordinator',name:'小维',leadId:'验收',createdAt:0}
  const assistant=render(undefined,[],{},[master,room])
  expect(assistant.header).toContain('可查阅全部项目')
  expect(assistant.header).not.toContain('未选项目')
})

test('新聊天入口跟着每个项目，独立聊天下方选择对象且项目负责人不变',()=>{
  const own:Room = {...room,id:'own',chat:{memberId:'实施',version:1}}
  const {html}=render(undefined,[],{},[room,own],'',false,'own')
  expect(html).toContain('aria-label="在账本中新建聊天"')
  expect(html).toContain('aria-label="收件人 实施"')
  expect(html).toContain('aria-label="发起群聊"')
  expect(html).not.toContain('aria-label="为项目添加成员"')
  expect(html).not.toMatch(/仅本次|仅发本次|恢复发给|完成后交给谁复核|选择复核人/)
})

test('侧边栏查看个人交流时过滤群内问答，群聊标题不暴露以前的私信',()=>{
  const group:Room={...room,chat:{memberId:'验收',participants:members.map(m=>m.id),version:1}}
  const rows=[
    turn('private','实施','私下交流',{direct:true,post:{id:'private',contact:true}}),
    turn('topic','实施','@实施 公开议题',{direct:true,post:{id:'topic',group:true,mentions:[{start:0,end:3}]}}),
    turn('other','验收','一起看',{direct:true,post:{id:'other',group:true}}),
  ]
  expect(visibleEntries(rows,group,'实施').map(e=>e.id)).toEqual(['private'])
  expect(visibleEntries(rows,group,'验收')).toHaveLength(0)
  expect(visibleEntries(rows,group).map(e=>e.id)).toEqual(['topic','other'])
  expect(threadGroups([group],rows)[0]?.threads[0]?.title).toBe('公开议题')
  const plain = [...rows,turn('later','实施','另一条议题')]
  expect(threadGroups([group],plain)[0]?.threads[0]?.title).toBe('公开议题')
})

test('独立聊天以原来的议题成群，手动发起和首次点名都不改变原来的标题',()=>{
  const group:Room={...room,chat:{memberId:'实施',participants:members.map(m=>m.id),version:2}}
  const before=[turn('q','实施','先讨论角色管理方案',{direct:true})]
  const after=[...before,turn('g','验收','@验收 确认范围',{post:{id:'g',group:true}})]
  for(const rows of [before,after])
    expect(threadGroups([group],rows)[0]?.threads[0]?.title).toBe('先讨论角色管理方案')
})

test('输入框下的角色和审批方式保留图标与菜单入口，文字右侧不再显示箭头', () => {
  const { html } = render()
  const recipient = html.match(/<button[^>]*class="recipient"[^>]*>.*?<\/button>/s)?.[0]
  const permission = html.match(/<button[^>]*class="permission-picker"[^>]*>.*?<\/button>/s)?.[0]
  expect(recipient).toContain('aria-haspopup="listbox"')
  expect(recipient).toContain('class="avatar')
  expect(permission).toContain('aria-haspopup="menu"')
  expect(permission).toContain('<svg')
  for (const button of [recipient, permission])
    expect(button).toMatch(/<span class="truncate">[^<]+<\/span><\/button>$/)
})

test('输入框直接显示当前成员的权限，桌面可以切换，未提供工具审批的程序不增加入口',()=>{
  const lead=members[0]!
  const {driver,persona}=lead
  try{
    lead.persona={instructions:'',version:1,originalName:lead.name,approval:'user'}
    expect(render().html).toContain('aria-label="执行权限 产品经理 请求批准"')
    lead.persona=undefined
    expect(render().html).toContain('aria-label="执行权限 产品经理 帮我批准"')
    expect(render(undefined,turns,{},[room],'',true).html).not.toContain('class="permission-picker"')
    lead.driver='local'
    expect(render().html).not.toContain('aria-label="执行权限')
  }finally{lead.driver=driver;lead.persona=persona}
})

const discuss = { mode: 'discuss', workspace: false } as const

test('讨论完成和重新打开时，所有成员的发言都在群里，结论只是一条后续消息',()=>{
  const group:Room={...room,chat:{memberId:'实施',participants:members.map(m=>m.id),version:1}}
  const post={id:'p',group:true,mentions:[{start:0,end:3},{start:4,end:9}],
    panel:{rootId:'p',ownerId:'实施',ownerVersion:0,invited:members.slice(0,2).map(m=>({memberId:m.id,version:0}))}}
  const {html}=render(undefined,[
    turn('p','实施','@实施 @产品经理 一起看',{post,role:'arrange',result:'',plan:discuss}),
    turn('op','实施','',{post,role:'opinion',result:'按月记账'}),
    turn('op2','产品经理','',{post,role:'opinion',result:'按周记账'}),
    turn('out','实施','',{post,role:'moderate',result:'每周核对，按月归档'}),
  ],{},[group])
  expect(html).not.toMatch(/展开讨论过程|收起讨论过程/)
  expect(html).toMatch(/按月记账[\s\S]*按周记账[\s\S]*每周核对，按月归档/)
  expect(html).toContain('每周核对，按月归档')
  expect(html).toContain('aria-label="查看讨论结论"')
  expect(html).toMatch(/aria-label="查看讨论原问题"[^>]*>原问题/)
  expect(html).toContain('class="group-decision"')
  expect(html.match(/class="answer"/g)).toHaveLength(3)
  expect(html.match(/data-quote-part="result"/g)).toHaveLength(3)
  expect(html.match(/class="question"/g)).toHaveLength(1)
  expect(html).not.toMatch(/选择回复方式|切换模式/)
})

test('普通群消息与答复是两次发言，交错时不把成员回复挪到用户提问的下面',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const entries=[
    turn('first','产品经理','当前进度？',{post:{id:'first',group:true},createdAt:10,updatedAt:40,result:'开发已完成'}),
    turn('next','产品经理','顺便看一下测试',{post:{id:'next',group:true},createdAt:20,updatedAt:50,result:'测试通过'}),
  ]
  const {html}=render(undefined,entries,{},[group])
  expect(html).toMatch(/当前进度？[\s\S]*顺便看一下测试[\s\S]*开发已完成[\s\S]*测试通过/)
  expect(html.match(/data-quote-part="text"/g)).toHaveLength(2)
  expect(html.match(/data-quote-part="result"/g)).toHaveLength(2)
})

test('单人点名不增加主持或转发提示，分别回答保留每份正文和执行过程',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  for (const mode of ['forward','separate'] as const) {
    const targets = members.slice(1,mode==='forward'?2:3)
    const post={id:'p',group:true,panel:{rootId:'p',ownerId:'产品经理',ownerVersion:0,
      invited:targets.map(m=>({memberId:m.id,version:0}))}}
    const {html}=render(undefined,[
      turn('p','产品经理','请核对',{post,role:'arrange',result:'',plan:{mode,workspace:false}}),
      ...targets.map(m=>turn('reply-'+m.id,m.id,'',{post,role:'individual',result:m.name+'的答复',stepCount:2})),
    ],{},[group])
    expect(html).not.toMatch(/主持讨论|讨论过程|转发给/)
    expect(html).not.toContain('分别回答')
    expect(html.match(/aria-label="展开执行过程"/g)).toHaveLength(targets.length)
    expect(html.match(/data-quote-part="result"/g)).toHaveLength(targets.length)
    expect(html.match(/class="question"/g)).toHaveLength(1)
  }
})

test('长讨论分页仍从原问题开始，离开前打开的执行过程保留原位置',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const panel={rootId:'topic',ownerId:'产品经理',ownerVersion:0,invited:members.slice(1).map(m=>({memberId:m.id,version:0}))}
  const post={id:'topic',group:true,panel}
  const entries=[
    turn('topic','产品经理','查看长期变化',{post,role:'arrange',result:'',plan:discuss,stepCount:1}),
    ...Array.from({length:61},(_,i)=>turn('idea'+i,'验收','',{post,role:'opinion',result:'检查记录'+i,stepCount:2})),
    turn('end','产品经理','',{post,role:'moderate',result:'检查通过'}),
  ]
  const {ids,html}=render(undefined,entries,{},[group])
  expect(ids).toEqual(entries.map(e=>e.id))
  expect(html).toContain('检查记录8')
  expect(html).toContain('aria-label="展开执行过程"')
  const places=new Map([['r',{first:0,expanded:new Set(['idea8']),stepOffsets:new Map([['idea8',80]])}]])
  const restored=renderToStaticMarkup(<Conversation
    readingKey="r" places={places} entries={entries} allEntries={entries} room={group} members={members}
    snapshot={{rooms:[group],entries,members,revision:1}} live={{}} summaries={new Map()}
    dispatch={async()=>''} onQuote={()=>{}} locate={()=>{}} draft="" sent={0}/>)
  expect(restored).toContain('aria-label="收起执行过程"')
  expect(restored).toContain('检查记录8')
})

test('负责人发言和每次追问都保留，引用与结论可以定位原文',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const panel={rootId:'topic',ownerId:'产品经理',ownerVersion:0,invited:members.slice(1).map(m=>({memberId:m.id,version:0}))}
  const post={id:'topic',group:true,panel}
  const follow={id:'ping',group:true,panel,sender:{entryId:'host',memberId:'产品经理',name:'产品经理'},
    quote:{entryId:'opinion',version:1,part:'result' as const,text:'及时回应'}}
  const verify={id:'verify',group:true,panel,sender:{entryId:'review',memberId:'产品经理',name:'产品经理'},
    quote:{entryId:'ping',version:1,part:'result' as const,text:'交付之后'}}
  const entries=[
    turn('topic','产品经理','讨论进度',{post,role:'arrange',result:'',plan:discuss}),
    turn('opinion','验收','',{post,role:'opinion',result:'及时回应'}),
    turn('host','产品经理','',{post,role:'moderate',result:'已发送消息等待回复',stepCount:1}),
    turn('ping','实施','什么时候回应？',{post:follow,role:'respond',result:'交付之后'}),
    turn('review','产品经理','',{post:follow,role:'conclude',result:'已发第二次追问',stepCount:1}),
    turn('verify','验收','能按时完成吗？',{post:verify,role:'respond',result:'需要一天'}),
    turn('end','产品经理','',{post:verify,role:'conclude',messageId:'M7',result:'交付后及时回应'}),
  ]
  const {html}=render(undefined,entries,{},[group])
  expect(html).toContain('已发送消息等待回复')
  expect(html).toContain('已发第二次追问')
  expect(html.match(/能按时完成吗？/g)).toHaveLength(1)
  expect(html.match(/@验收/g)).toHaveLength(1)
  expect(html.match(/>结论<\/span>/g)).toHaveLength(1)
  expect(html.match(/什么时候回应？/g)).toHaveLength(1)
  expect(html.match(/@实施/g)).toHaveLength(1)
  expect(html).toContain('aria-label="展开执行过程"')
  expect(html).toContain('aria-label="查看引用原文"')
  expect(html).toContain('aria-label="查看讨论结论"')
  expect(html).toContain('aria-label="查看讨论原问题"')
  expect(html).toContain('aria-label="引用消息 M7"')
  expect(html).not.toMatch(/继续追问|再讨论一轮/)
})

test('旧版讨论保留全部历史发言和插话顺序，跳转直接指向负责人结论',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const panel={rootId:'topic',ownerId:'产品经理',ownerVersion:0,invited:members.slice(1).map(m=>({memberId:m.id,version:0}))}
  const post={id:'topic',group:true,panel}
  const follow={id:'redo',group:true,panel,sender:{entryId:'host',memberId:'产品经理',name:'产品经理'}}
  const {html}=render(undefined,[
    turn('topic','产品经理','按需查阅',{post,role:'arrange',result:'',plan:discuss}),
    turn('opinion','验收','',{post,role:'opinion',result:'优先做索引'}),
    turn('host','产品经理','',{post,role:'moderate',result:'已请他重新思考'}),
    turn('other','实施','同时收到的另一条消息',{result:'收到'}),
    turn('redo','实施','',{post:follow,role:'alternative',result:'直接检索原文'}),
    turn('end','产品经理','',{post:follow,role:'conclude',result:'全量写索引'}),
    turn('check','验收','',{post:follow,role:'audit',result:'全量写入违反按需查阅'}),
  ],{},[group])
  expect(html).toMatch(/优先做索引[\s\S]*已请他重新思考[\s\S]*同时收到的另一条消息[\s\S]*直接检索原文[\s\S]*全量写入违反按需查阅/)
  expect(html).toContain('>结论<')
  expect(html).not.toContain('class="group-forward"')
  expect(html).not.toContain('>独立核验<')
  expect(html).toContain('全量写入违反按需查阅')
  expect(html).toContain('aria-label="查看讨论结论"')
  expect(html).not.toMatch(/查看讨论结果|>主持意见</)
})

test('一个讨论只给一个停止入口，分别回答的两位成员可以单独停止',()=>{
  const group:Room={...room,chat:{memberId:'实施',participants:members.map(m=>m.id),version:1}}
  const post={id:'p',group:true,panel:{rootId:'p',ownerId:'实施',ownerVersion:0,invited:members.slice(0,2).map(m=>({memberId:m.id,version:0}))}}
  for(const role of ['opinion','individual'] as const) {
    const {html}=render(undefined,[
      turn('a','实施','',{post,role,status:'running'}),
      turn('b','产品经理','',{post,role,status:'running'}),
    ],{},[group])
    if(role==='opinion'){
      expect(html).toContain('aria-description="停止本轮讨论"')
      expect(html).not.toContain('id="stop-options"')
    }else expect(html).toContain('id="stop-options"')
  }
})

test('负责人重试后，原问题和最终结论仍可双向跳转，问题不重复',()=>{
  const group:Room={...room,chat:{memberId:'实施',participants:members.map(m=>m.id),version:1}}
  const post={id:'p',group:true,groupVersion:1,panel:{rootId:'p',ownerId:'实施',ownerVersion:0,invited:members.slice(0,2).map(m=>({memberId:m.id,version:0}))}}
  const {html}=render(undefined,[
    turn('p','实施','怎么核对？',{post,role:'arrange',status:'failed',result:'',error:'未确定'}),
    turn('retry','实施','怎么核对？',{post,role:'arrange',result:'',plan:discuss}),
    turn('final','实施','',{post,role:'moderate',result:'逐行核对'}),
  ],{},[group])
  expect(html).toContain('class="message-kind">结论</span>')
  expect(html.match(/class="question"/g)).toHaveLength(1)
  expect(html).toContain('aria-label="查看讨论结论"')
  expect(html).toContain('aria-label="查看讨论原问题"')
})

test.each(['opinion', 'respond', 'individual'] as const)(
  '多人 %s 在消息滚动区外同时展示各自的实时进度，重试替换旧状态，收齐后收起',
  (role) => {
    const group: Room = { ...room, chat: { memberId: '产品经理', participants: members.map(m => m.id), version: 1 } }
    const panel = { rootId: 'p', ownerId: '产品经理', ownerVersion: 0, invited: members.slice(1).map(m => ({memberId:m.id,version:0})) }
    const post = { id: 'p', group: true, panel }
    const question = { ...post, id: 'q', sender: { entryId: 'lead', memberId: '产品经理', name: '产品经理' } }
    const address = role === 'respond' ? question : post
    const entries = [
      turn('p', '产品经理', '讨论方案', { post, role: 'arrange', result: '', plan: discuss }),
      ...(role === 'respond' ? [turn('lead', '产品经理', '', { post, role: 'moderate', result: '' })] : []),
      turn('q', '实施', role === 'respond' ? '如何收敛？' : '', { post: address, role, status: 'running', result: '' }),
      turn('old', '验收', '', { post: address, role, status: 'stopped', result: '' }),
      turn('b', '验收', '', { post: address, role, status: 'running', result: '' }),
    ]
    const live: Record<string, Live> = {
      q: { activity: '正在读取文件', text: '首稿'.repeat(500) },
      b: { steps: [{ index: 0, at: 1, state: 'running', kind: 'tool', progress: '核对验收范围' }] },
    }
    const view = () => render(undefined, entries, live, [group]).html
    const strip = () => view().split('class="conversation"')[0]!.split('aria-label="本轮成员进度"').at(1)
    expect(strip()).toMatch(/实施.*正在读取文件.*验收.*核对验收范围.*1 步/s)
    expect(strip()).not.toMatch(/已停止|等待 |首稿/)
    expect(strip()!.match(/<button/g)).toHaveLength(2)
    if (role === 'respond') {
      expect(view()).toMatch(/@实施.*@验收/s)
      expect(view().match(/如何收敛？/g)).toHaveLength(1)
    }
    entries.at(-1)!.status = 'done'
    expect(strip()).toMatch(/实施.*正在读取文件.*验收.*已完成/s)
    expect(strip()).not.toContain('核对验收范围')
    expect(render('实施', entries, live, [group]).html).not.toContain('本轮成员进度')
    entries.find(e => e.id === 'q')!.status = 'done'
    expect(view()).not.toContain('本轮成员进度')
  },
)

test('并行的两场讨论用原问题区分停止入口，进到个人对话后不再提供停止群聊的按钮',()=>{
  const group:Room={...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const entries=['如何结算？','谁来签收？'].flatMap((question,i)=>{
    const id='topic'+i
    const post={id,group:true,mentions:[{start:0,end:3},{start:4,end:7}],
      panel:{rootId:id,ownerId:'产品经理',ownerVersion:0,invited:members.slice(1).map(m=>({memberId:m.id,version:0}))}}
    return [
      turn(id,'产品经理','@实施 @验收 '+question,{post,role:'arrange',result:'',plan:discuss}),
      turn('active'+i,members[i+1]!.id,'',{post,role:'opinion',status:'running',result:''}),
    ]
  })
  const {html}=render(undefined,entries,{},[group])
  expect(html).toContain('aria-label="停止讨论 如何结算？"')
  expect(html).toContain('aria-label="停止讨论 谁来签收？"')
  const contact=render('实施',entries,{},[group])
  expect(contact.html).not.toContain('aria-label="停止"')
})

test('群里一次点名多人只显示一个气泡，显示各自独立回复和可打开的群成员',()=>{
  const group:Room={...room,chat:{memberId:'验收',participants:members.map(m=>m.id),version:1}}
  const post={id:'post',group:true,mentions:[{start:0,end:3},{start:4,end:9}]}
  const {html,ids}=render(undefined,[
    turn('post','实施','@实施 @产品经理 一起看',{post,result:'实施方案A'}),
    turn('next','产品经理','@实施 @产品经理 一起看',{post,result:'产品方案B'}),
  ],{},[group])
  expect(ids).toEqual(['post','next'])
  expect(html.match(/data-quote-part="text">.*?一起看/g)).toHaveLength(1)
  expect(html).toContain('<mark>@实施</mark> <mark>@产品经理</mark> 一起看')
  expect(html).toContain('实施方案A')
  expect(html).toContain('产品方案B')
  expect(html).toContain('aria-label="群聊成员"')
  expect(html).toContain('群负责人 产品经理')
  expect(html).not.toContain('aria-label="收件人 ')
  expect(html).toContain('title="一起看">一起看</h1>')
  expect(html).not.toMatch(/选择复核人|仅本次|quote-action/)
})

test('群成员公开答复正常展示，私下交接的任务和选段不会变成群消息',()=>{
  const group:Room = {...room,chat:{memberId:'验收',participants:members.map(m=>m.id),version:1}}
  const {html}=render(undefined,[turn('s','产品经理','正文'),
    turn('reply','实施','请确认',{result:'已经核实',post:{id:'reply',group:true,
      quote:{entryId:'s',text:'正文',part:'text',version:1},
      sender:{name:'产品经理',memberId:'产品经理',entryId:'s'}}})
  ],{},[group])
  expect(html).not.toMatch(/请确认|查看引用原文|data-sender="产品经理"/)
  expect(html).toContain('已经核实')
})

test('助理区、统一设置和委托通知按实际助理分开，项目允许关联两位助理',()=>{
  const assistants=['小维','小禾'].map((name,i):Room=>({id:'a'+i,kind:'coordinator',name,leadId:'验收',coordinated:[room.id],createdAt:i}))
  const dispatch=turn('send',room.leadId,'检查',{relay:{mode:'lead',phase:'dispatch',scopeEpoch:0,rootId:'ask',masterRoomId:'a1',
    masterLeadId:'验收',id:'send',targetRoomId:room.id,targetLabel:room.name,targetMemberId:room.leadId}})
  const root=turn('ask','验收','处理',{roomId:'a1',direct:false,status:'running'})
  const {html}=render(undefined,[root,dispatch],{ask:{permission:{requestId:'p',description:'命令'}}},[...assistants,room],'',false,room.id)
  expect(html).toContain('aria-label="新建助理"')
  expect(html).toContain('aria-label="设置"')
  expect(html.match(/class="master-link"/g)).toHaveLength(2)
  expect(html).toContain('由小维、小禾协调')
  expect(html).toContain('小禾 · 验收 请求授权')
  expect(html).toContain('来自 小禾')
  expect(html).toContain('查看小禾的原消息')
  expect(html).not.toContain('查看小维的原消息')
  const links=html.match(/<button class="master-link".*?<\/button>/gs)!
  expect(links[0]).not.toContain('待授权')
  expect(links.join('')).not.toContain('个项目')
  expect(links[1]).toContain('待授权')
  const former=turn('old',room.leadId,'旧委托',{relay:{...dispatch.relay!,removedAssistant:'旧助理',masterRoomId:'old-id',id:'old'}})
  const history=render(undefined,[former],{},[room,assistants[0]!],'',false,room.id)
  expect(history.html).toContain('旧助理')
  expect(history.html).not.toContain('查看旧助理的原消息')
  expect(history.html).not.toContain('查看小维的原消息')
})

test('从项目负责人单聊新建聊天，空聊天不占历史行，负责人仍指向原单聊', () => {
  const project = {...room,team:undefined}
  const fresh: Room = {...project,id:'new',createdAt:2,chat:{memberId:room.leadId,version:1}}
  const entry = turn('private',room.leadId,'原单聊内容',{direct:false,post:{id:'private',contact:true}})
  for (const selected of [project,fresh]) {
    const contact = selected === project
    const {html,ids} = render(contact ? room.leadId : undefined,[entry],{},[project,fresh],'',false,selected.id,true)
    const rows = html.match(/<button class="(?:project-person|thread)"[^>]*>.*?<\/button>/gs) ?? []
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatch(/@产品经理.*项目负责人/)
    expect(rows[0]!.includes('aria-current="true"')).toBe(contact)
    expect(html).toContain('产品经理的单聊菜单')
    expect(ids).toEqual(contact ? ['private'] : [])
  }
})

test('只有单聊记录的空聊天不显示新聊天，已有消息、手动命名和群聊仍保留', () => {
  const fresh = {...room,chat:{memberId:room.leadId,version:1}}
  const named = {...fresh,id:'named',title:'新聊天'}
  const group = {...fresh,id:'group',chat:{...fresh.chat,participants:[room.leadId,'实施']}}
  const message = turn('sent','实施','讨论排期',{roomId:'sent'})
  const contact = turn('solo','实施','私聊内容',{post:{id:'solo',contact:true}})
  const {html} = render(undefined,[message,contact],{},[fresh,named,group,{...fresh,id:'sent'}],'',false,fresh.id,true)
  const rows = [...html.matchAll(/<button class="thread"[^>]*aria-label="([^"]+)"/g)].map(match=>match[1])
  expect(rows.sort()).toEqual(['新聊天','群聊','讨论排期'])
  expect(html).toContain('实施的单聊菜单')
})

test('同一项目在群聊和普通聊天间切换，历史单聊不插入成员区或挤动聊天行', () => {
  const group: Room = {...room, title:'讨论方案', team:room.team!.slice(0,2),
    chat:{memberId:'产品经理',participants:['产品经理','实施'],version:1}}
  const other: Room = {...group,id:'other',title:'项目介绍',chat:{memberId:'实施',version:1}}
  const entries = [
    turn('outside','验收','私下确认',{post:{id:'outside',contact:true}}),
    turn('inside','实施','成员消息',{post:{id:'inside',contact:true}}),
  ]
  const rows = (selected:string) => {
    const {html}=render(undefined,entries,{},[group,other],'',false,selected,true)
    return [...html.matchAll(/<button class="(project-person|thread)"[^>]*>.*?<span class="truncate(?: person-name)?">([^<]+)<\/span>/gs)]
      .map(match=>match[2])
  }
  expect(rows(other.id)).toEqual(['产品经理','实施','讨论方案','项目介绍'])
  expect(rows(group.id)).toEqual(rows(other.id))
})

test('从搜索打开项目外角色的单聊，独立显示原文和操作，不增加项目成员', () => {
  const group: Room = {...room,team:room.team!.slice(0,2),chat:{memberId:'产品经理',participants:['产品经理','实施'],version:1}}
  const entry=turn('outside','验收','私下确认',{post:{id:'outside',contact:true}})
  const {html,ids}=render('验收',[entry],{},[group],'',false,group.id,true)
  expect(ids).toEqual(['outside'])
  expect(html).not.toMatch(/class="project-person"[^>]*@验收/)
  expect(html).toMatch(/class="thread"[^>]*aria-current="true"[^>]*与 验收 的单聊/)
  expect(html).toContain('的单聊菜单')
})

test('项目外收件人的草稿和待处理状态只标在独立聊天上，不重复标到群聊', () => {
  const group: Room = {...room,title:'群内讨论',team:room.team!.filter(m=>m.memberId!=='实施'),
    chat:{memberId:'产品经理',participants:['产品经理','验收'],version:1}}
  const other: Room = {...group,id:'other',title:'项目介绍',chat:{memberId:'验收',version:1}}
  const master: Room = {id:'master',name:'小维',leadId:room.leadId,createdAt:0,
    kind:'coordinator',coordinated:[room.id]}
  const entry=turn('outside','实施','私下确认',{post:{id:'outside',contact:true},status:'running'})
  const {html}=render(undefined,[entry],{},[group,other,master],'',false,other.id,true)
  const rows=html.match(/<button class="thread"[^>]*>.*?<\/button>/gs) ?? []
  const direct=rows.find(row=>row.includes('与 实施 的单聊'))
  expect(direct).toContain('草稿')
  expect(direct).toContain('运行中')
  expect(rows.find(row=>row.includes('群内讨论'))).not.toMatch(/草稿|运行中/)
  expect(html).not.toMatch(/class="project-person"[^>]*@实施/)
})

test('待答任务显示目标与标题，仅失败后可手动答复，补派答复不重复显示实施指令', async () => {
  const { GroupPanel } = await import('../src/ui/GroupPanel')
  const group = {...room,chat:{memberId:'产品经理',participants:members.map(m=>m.id),version:1}}
  const task = {workId:'a',batchId:'i',phase:'work' as const,ownerId:'产品经理',key:'a',title:'后端',instruction:'实施内容',multi:true}
  const a = turn('a','实施','',{post:{id:'a',group:true},task:{...task,waitingPeer:{messageId:'P1',toTaskKey:'b',title:'接口格式'}}})
  const b = turn('b','验收','',{post:{id:'b',group:true},status:'failed',task:{...task,workId:'b',key:'b'}})
  const reply = turn('x','验收','',{post:{id:'x',group:true},task:{...b.task!,phase:'peer_reply',instruction:'冗长指令',replyFor:{messageId:'P1',fromTaskKey:'a',title:'接口格式'}}})
  const {html} = render(undefined,[a,b],{},[group])
  expect(html).toContain('回复解除阻塞')
  expect(html).toContain('接口格式')
  expect(render(undefined,[reply],{},[group]).html).not.toContain('冗长指令')
  const panel = () => renderToStaticMarkup(<GroupPanel room={group} entries={[a,b]} members={members} tab="tasks" change={vi.fn()} cite={vi.fn()} open={vi.fn()} dispatch={vi.fn()}/>)
  expect(panel()).toMatch(/等待同伴答复.*b.*接口格式.*回复解除阻塞/s)
  b.status = 'running'
  expect(panel()).not.toContain('回复解除阻塞')
})

test('旧群未设项目负责人时引导去项目设置，输入框没有单独选择负责人的入口', () => {
  const old = { ...room, leadId: '', chat: { memberId: '', participants: members.map(m => m.id), version: 2 } }
  const {html} = render(undefined, [], {}, [old])
  expect(html).toContain('请先在项目设置中指定项目负责人')
  expect(html).not.toContain('aria-label="收件人 未指定"')
})

test('仅修改当前群的分工时不提供设置聊天负责人操作', async () => {
  const { ProjectSettings } = await import('../src/ui/ProjectDialog')
  const group = { ...room, chat: { memberId: room.leadId, participants: members.map(m => m.id), version: 2 } }
  const other = { ...room, id: 'other', team: room.team!.slice(0, 2) }
  const html = renderToStaticMarkup(<ProjectSettings room={group} related={[group, other]} members={members}
    catalog={[]} revision={1} entries={[]} linkedAssistants={[]} readers={[]} projectName="账本"
    title="讨论" dispatch={vi.fn()} removeChat={vi.fn()} onClose={vi.fn()} onDeleted={vi.fn()} />)
  expect(html).not.toContain('聊天负责人')
  expect(html).toContain('群负责人由项目统一指定')
  expect(html).toContain('整个项目')
})
