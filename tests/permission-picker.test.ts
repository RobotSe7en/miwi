import { expect, test, vi } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { permissionRows, rememberPermission, explicitApprovals } from '../src/ui/permissions.ts'
import { chatSubmission } from '../src/ui/drafts.ts'
import { approvalProvider, expandedAccess } from '../src/app/public.ts'
import { catalogReader } from '../src/ui/role-catalog.ts'

const { members, rooms } = testRoom()
const [lead, dev] = [members[0]!,members[1]!]
const agy = {...lead, args:['acp','--process-per-session']}
const review = {...dev,id:'review',name:'评审'}
const high={id:'full_access',label:'完全访问'}

test('所有允许跳过常规审批的档位需要用户主动确认',()=>{
  for(const [provider,id] of [['grok','bypassPermissions'],['agy','turbo'],['codex','full_access'],
    ['copilot','allow-all'],['claude','bypassPermissions'],['acp','full_access']] as const){
    expect(expandedAccess(provider,id)).toBe(true)
    expect(expandedAccess(provider,'auto')).toBe(false)
  }
})

test('输入框权限沿用当前聊天与成员，换项目、私聊、编辑角色不继承临时权限',()=>{
  expect(approvalProvider(agy)).toBe('agy')
  expect(approvalProvider({...agy,executable:'/custom/server'})).toBe('acp')
  const [row]=permissionRows('work',[dev],undefined,new Map())
  const choices=rememberPermission(new Map(),row!,high)
  const rows=permissionRows('work',[dev],undefined,choices)
  expect(rows[0]?.override).toEqual(high)
  const approvals=explicitApprovals(rows)
  expect(approvals).toEqual([{memberId:dev.id,version:0,approval:high.id}])
  expect(chatSubmission(rooms[0]!, dev,{text:'核对'},false,approvals)?.approvals).toEqual(approvals)
  for(const scope of ['next','work\0codex'])
    expect(explicitApprovals(permissionRows(scope,[dev],undefined,choices))).toBeUndefined()
  expect(explicitApprovals(permissionRows('work',[{...dev,persona:{version:1,originalName:'开发',instructions:''}}],undefined,choices))).toBeUndefined()
  const clear=rememberPermission(choices,rows[0]!,{id:'auto_review',label:'帮我批准'})
  expect(explicitApprovals(permissionRows('work',[dev],undefined,clear))).toBeUndefined()
  expect(explicitApprovals(rows)).toEqual(approvals)
})

test('只给实际收件人和本轮负责人显示菜单。每个成员选自己的档位，无审批能力的成员不出现',()=>{
  const one=permissionRows('room',[dev],undefined,new Map())
  let choices=rememberPermission(new Map(),one[0]!,high)
  expect(explicitApprovals(permissionRows('room',[agy],undefined,choices))).toBeUndefined()
  const group=permissionRows('room',[dev,review],agy,choices)
  expect(group.map(r=>r.member.id)).toEqual([agy.id,dev.id,review.id])
  choices=rememberPermission(choices,group[0]!,{id:'default',label:'Request Review'})
  expect(explicitApprovals(permissionRows('room',[dev,agy],agy,choices))).toEqual([
    {memberId:agy.id,version:0,approval:'default'},{memberId:dev.id,version:0,approval:high.id}])
  choices=rememberPermission(choices,group[0]!,{id:'auto',label:'Auto'})
  expect(explicitApprovals(permissionRows('room',[agy],agy,choices))).toBeUndefined()
  expect(permissionRows('room',[{...dev,driver:'pi'},{...agy,driver:'local'}],undefined,choices)).toEqual([])
})

test('没有审批模式的自定义程序不显示空菜单，已选原生档位的角色可以切换',()=>{
  const agent={...agy,executable:'/local/opencode'}
  expect(permissionRows('room',[agent],undefined,new Map())).toEqual([])
  const configured={...agent,persona:{version:1,originalName:agent.name,instructions:'',approval:'ask'}}
  expect(permissionRows('room',[configured],undefined,new Map())).toHaveLength(1)
})

test('主动切回默认权限可以和窗口重载区分，不给下一条普通消息加临时权限', () => {
  const initial = permissionRows('room', [dev], undefined, new Map())
  expect(initial[0]?.override).toBeUndefined()
  const choice = { id: 'auto_review', label: '帮我批准' }
  const selected = rememberPermission(new Map(), initial[0]!, choice)
  const rows = permissionRows('room', [dev], undefined, selected)
  expect(rows[0]?.override).toEqual(choice)
  expect(explicitApprovals(rows)).toBeUndefined()
})

test('重复打开同一角色的审批菜单与角色设置只读取一次，换角色、改身份和超时后重新读取',async()=>{
  const fetch=vi.fn(async (id:string)=>({models:[],current:id}))
  const read=catalogReader(fetch)
  const first = read(dev,0)
  const second = read(dev,1)
  expect(second).toBe(first)
  expect(await read(dev,1000)).toBe(await first)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect((await read(review,1100)).current).toBe(review.id)
  await read(dev,1500)
  expect(fetch).toHaveBeenCalledTimes(2)
  const edited={...dev,persona:{instructions:'',version:2,originalName:'开发'}}
  await read(edited,1600)
  await read(edited,40000)
  expect(fetch).toHaveBeenCalledTimes(4)
})

test('目录读取失败后可立即重试，迟到的错误不作废新版本的结果', async()=>{
  const fetch=vi.fn(async (_id:string)=>({models:[]}))
  const read=catalogReader(fetch)
  fetch.mockRejectedValueOnce(Error('暂不可用'))
  await expect(read(dev,0)).rejects.toThrow('暂不可用')
  await read(dev,50)
  expect(fetch).toHaveBeenCalledTimes(2)
  fetch.mockRejectedValueOnce(Error('旧目录'))
  const stale=read(dev,40000)
  const newRole={...dev,persona:{instructions:'',version:1,originalName:'开发'}}
  const fresh=read(newRole,40005)
  await expect(stale).rejects.toThrow('旧目录')
  expect(await read(newRole,40010)).toBe(await fresh)
  expect(fetch).toHaveBeenCalledTimes(4)
})

test('连续编辑同一接入的不同角色共用目录，审批菜单仍按角色读取', async () => {
  const fetch = vi.fn(async (id: string) => ({ models: [], current: id }))
  const read = catalogReader(fetch)
  const first = read(dev, 0, 'connection')
  const other = { ...review, model: 'small' }
  expect(read(other, 1, 'connection')).toBe(first)
  const catalog = await first
  expect(read.peek(other, 2, 'connection')).toBe(catalog)
  expect(await read(other, 3, 'connection')).toBe(catalog)
  expect(fetch).toHaveBeenCalledOnce()
  expect((await read(review, 4)).current).toBe(review.id)
  expect(fetch).toHaveBeenCalledTimes(2)
})

test('不同账号或启动参数不能共用目录，过期和失败都能重读', async () => {
  const fetch = vi.fn(async (_id: string) => ({ models: [] }))
  const read = catalogReader(fetch)
  const first = await read(dev, 0, 'connection')
  for (const change of [{ home: '/other' }, { args: ['other'] }]) {
    const member = { ...review, ...change }
    expect(read.peek(member, 1, 'connection')).toBeUndefined()
    expect(await read(member, 2, 'connection')).not.toBe(first)
  }
  expect(read.peek(review, 30_000, 'connection')).toBeUndefined()
  fetch.mockRejectedValueOnce(Error('暂不可用'))
  await expect(read(review, 30_001, 'connection')).rejects.toThrow('暂不可用')
  const latest = await read(dev, 30_002, 'connection')
  expect(read.peek(review, 30_003, 'connection')).toBe(latest)
  expect(fetch).toHaveBeenCalledTimes(5)
})
