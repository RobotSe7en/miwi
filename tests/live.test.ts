import { stepOutputLimit } from '../src/app/public.ts'
import { testRoom } from '../fixtures/agents.ts'
import { test, expect } from 'vitest'
import { apply } from '../src/app/commands.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { changes } from '../src/app/updates.ts'

const info = { root: '/work', head: 'abc', branch: 'main', dirty: false }
test('刷新时工具通知可能先于回放到达，明细始终连续，回放后不重复', async () => {
  const { merge } = await import('../src/ui/live.ts')
  const late = { index: 3, at: 4, kind: 'command', state: 'done' } as const
  const current = merge({}, { entryId: 'e', type: 'step', step: late })
  expect(current.steps).toEqual([late])
  const updated = merge(current, { entryId: 'e', type: 'step', step: { ...late, exitCode: 0 } })
  expect(updated.steps).toEqual([{ ...late, exitCode: 0 }])
  const steps = [0, 1, 2, 3].map((index) => ({ ...late, index }))
  const replay = merge(updated, {
    entryId: 'e',
    type: 'resume',
    model: 'real',
    steps,
    text: 'done',
  })
  expect(replay.steps).toEqual(steps)
  expect(
    merge(replay, { entryId: 'e', type: 'step', step: { ...late, exitCode: 0 } }).steps,
  ).toHaveLength(4)
})
const base = testRoom()
const member = {
  type: 'addMember' as const,
  name: '独立成员',
  driver: 'local' as const,
  model: 'custom',
  canWrite: true,
}
const state = () => apply(base, member, 'user', 1)
test('成员配置返回成员列表，绑定角色不修改之前的消息', () => {
  const first = state()
  expect('members' in changes(base, first)).toBe(true)
  const next = apply(
    first,
    { type: 'setTeam', roomId: 'home', leadId: 'user', team: [{ memberId: 'user', duty: '文档' }] },
    'set',
    2,
  )
  expect(next.rooms[0]).toMatchObject({
    leadId: 'user',
    team: [{ memberId: 'user', duty: '文档' }],
  })
  expect(() => apply(next, { type: 'archive', version: 0, memberId: 'user' }, 'archive', 3)).toThrow()
})
test('归档成员保留历史且不能再接收消息，按账号与成员区分', () => {
  const first = apply(
    state(),
    { type: 'chat', roomId: 'home', memberId: 'user', text: '独立讨论', direct: true },
    'case',
    2,
  )
  const last = apply(
    { ...first, entries: first.entries.map((e) => ({ ...e, status: 'done' })) },
    { type: 'archive', version: 0, memberId: 'user' },
    'archive',
    3,
  )
  expect(last.entries[0]?.direct).toBe(true)
  expect(() =>
    apply(last, { type: 'chat', roomId: 'home', memberId: 'user', text: 'test' }, 'new', 4),
  ).toThrow()
})
test('一个实际 Git 仓库只允许一个写者，即使不同项目名称或成员', () => {
  const project = apply(base, { type: 'createRoom', name: '项目' }, 'repo', 1, info)
  const prepared = apply(
    project,
    { type: 'chat', roomId: 'repo', memberId: 'planner', text: '增加筛选' },
    'test',
    2,
  )
  const turn = prepared.entries[0]!
  expect(turn.project?.head).toBe('abc')
  expect(
    nextReady([
      { ...turn, status: 'running' },
      { ...turn, id: 'other', roomId: 'second', memberId: 'coder', status: 'queued' },
    ]),
  ).toBeUndefined()
})
test('成员更新和删除项目只发送必要数据，不重传其他项目的消息', async () => {
  const { receive } = await import('../src/ui/state.ts')
  const chat = apply(
    base,
    { type: 'chat', roomId: 'home', memberId: 'planner', text: '保留的历史消息' },
    'msg',
    1,
  )
  const current = apply(chat, { type: 'createRoom', name: '另一个项目' }, 'other', 2)
  const added = apply(current, member, 'new', 3)
  const delta = changes(current, added)
  expect(delta.entries).toEqual([])
  expect(receive(current, delta)).toEqual(added)
  const deleted = apply(added, { type: 'deleteRoom', roomId: 'other' }, 'delete', 4)
  const removed = changes(added, deleted)
  expect(removed.entries).toEqual([])
  expect(receive(added, removed)).toEqual(deleted)
})

test('发送前的排队提示遵循同仓库、同会话、不同账户的实际调度条件', async () => {
  const { messageBlocker } = await import('../src/app/public.ts')
  const writer = {
    id: 'a',
    name: 'Codex',
    description: '',
    driver: 'codex' as const,
    canWrite: true,
  }
  const other = { ...writer, id: 'b', driver: 'acp' as const }
  const local = { ...writer, id: 'c', driver: 'local' as const }
  const account = { ...writer, id: 'd', home: '/other' }
  const members = [writer, other, local, account]
  const room = { ...base.rooms[0]!, project: info }
  const entry = {
    text: '后续消息',
    roomId: 'other',
    project: info,
    memberId: 'a',
    status: 'running' as const,
    version: 2,
    createdAt: 1,
    updatedAt: 2,
    id: '1',
    error: '',
    result: '',
  }
  const { queuedBlockers } = await import('../src/app/public.ts')
  const later = {
    ...entry,
    id: 'later',
    roomId: room.id,
    memberId: other.id,
    status: 'queued' as const,
    updatedAt: 5,
  }
  const first = { ...later, id: 'earlier', memberId: writer.id, updatedAt: 4 }
  const unknown = { ...entry, status: 'unknown' as const }
  const free = {
    ...entry,
    memberId: local.id,
    status: 'queued' as const,
    id: 'free',
    project: undefined,
  }
  const waits = queuedBlockers([later, first, unknown, free], members)
  expect(waits.get(later.id)).toBe(unknown)
  expect(waits.get(first.id)).toBe(unknown)
  expect(waits.size).toBe(2)
  expect(nextReady([later, first, unknown, free], members)).toBe(free)
  expect(messageBlocker([later, first, unknown], members, room, other)).toBe(unknown)
  expect(queuedBlockers([later, first], members).get(later.id)).toBe(first)
  expect(queuedBlockers([later, first], members).has(first.id)).toBe(false)
  expect(messageBlocker([entry], members, room, other)).toBe(entry)
  // A multi-mention first asks the group owner to decide, without taking the project.
  const group = {
    ...room,
    leadId: other.id,
    chat: { memberId: other.id, participants: [writer.id, other.id, local.id], version: 1 },
  }
  const ownerBusy = { ...later, status: 'running' as const, project: undefined }
  expect(messageBlocker([entry], members, group, writer, [writer,local])).toBeUndefined()
  expect(messageBlocker([ownerBusy], members, group, writer, [writer,local])).toBe(ownerBusy)
  expect(messageBlocker([entry], members, group, writer, [local])).toBeUndefined()
  expect(messageBlocker([entry], members, group, writer, [other])).toBe(entry)
  expect(messageBlocker([entry], members, room, local)).toBeUndefined()
  expect(messageBlocker([{ ...entry, status: 'unknown' }], members, room, other)?.status).toBe(
    'unknown',
  )
  expect(messageBlocker([{ ...entry, status: 'done' }], members, room, other)).toBeUndefined()
  expect(messageBlocker([entry], members, { ...room, project: undefined }, writer)).toBeUndefined()
  expect(messageBlocker([entry], members, { ...room, project: undefined }, account)).toBe(entry)
  expect(
    messageBlocker(
      [{ ...entry, roomId: room.id, project: undefined, status: 'stopping' }],
      members,
      room,
      writer,
    )?.id,
  ).toBe('1')
})

test('乱序回放保留较晚终态和额外行，按偏移拼接并处理覆盖与截断', async () => {
  const { merge } = await import('../src/ui/live.ts')
  const step = {index:1, at:1, kind:'command', state:'running', output:'abcd'} as const
  const delta = {entryId:'e', type:'stepOutput', index:1, offset:2, delta:'cdef'} as const
  let live = merge({steps:[step]},delta)
  live = merge(live,delta)
  expect(live.steps![0]?.output).toBe('abcdef')
  live = merge(live,{entryId:'e',type:'step',step:{...step,state:'done',output:undefined}})
  live = merge(live,{entryId:'e',type:'step',step})
  live = merge(live,{entryId:'e',type:'step',step:{...step,index:4}})
  live = merge(live,{entryId:'e',type:'resume',text:'',steps:[{...step,index:0},step]})
  expect(live.steps?.map(s=>s.index)).toEqual([0,1,4])
  expect(live.steps![1]).toMatchObject({state:'done',output:'abcdef'})
  live = merge(live,{...delta,index:4,offset:4,delta:'z'.repeat(stepOutputLimit)})
  expect(live.steps![2]).toMatchObject({output:'z'.repeat(stepOutputLimit),truncated:true})
  live = merge(live,{...delta,index:4,replace:true,delta:'new',truncated:false})
  expect(live.steps![2]).toMatchObject({output:'new',truncated:false})
})

test('先到的输出等待缺失段，恢复后跨越滚动尾部仍可防重', async () => {
  const {merge} = await import('../src/ui/live.ts')
  const step = {index:0, at:1, kind:'command', command:'rg x', state:'running', output:'x'.repeat(stepOutputLimit)} as const
  const chunk = {entryId:'e',type:'stepOutput',index:0,offset:stepOutputLimit + 1,delta:'b'} as const
  let live = merge({},chunk)
  live = merge(live,{entryId:'e',type:'resume',steps:[step],text:''})
  live = merge(live,{...chunk,offset:stepOutputLimit,delta:'a'})
  live = merge(live,chunk)
  live = merge(live,{entryId:'e',type:'resume',steps:[{...step,command:undefined}],text:''})
  expect(live.steps![0]).toMatchObject({command:'rg x',output:'x'.repeat(stepOutputLimit - 2)+'ab',truncated:true})
})

test('完整快照被限长后下一段输出仍然衔接，重复增量不追加', async () => {
  const {Execution} = await import('../src/app/execution.ts')
  const {merge} = await import('../src/ui/live.ts')
  let live: import('../src/ui/live.ts').Live = {}
  const log = new Execution(
    step => { live = merge(live,{entryId:'e', type:'step', step}) },
    event => { live = merge(live,{entryId:'e', ...event}) },
  )
  log.update({id:'run',state:'running',kind:'command'})
  log.update({id:'run',state:'running',output:'x'.repeat(stepOutputLimit + 500)})
  log.update({id:'run',state:'running',outputDelta:'new'})
  expect(live.steps?.[0]?.output?.endsWith('new')).toBe(true)
  expect(live.steps?.[0]?.output).toBe(log.steps[0]?.output)
})

test('同一条命令由长日志更正为短日志后，恢复与迟到的片段按输出版本判断新旧',async()=>{
  const {Execution} = await import('../src/app/execution.ts')
  const {merge} = await import('../src/ui/live.ts')
  const stream:import('../src/app/public.ts').LiveEvent[]=[]
  const log=new Execution(
    step=>stream.push({entryId:'e',type:'step',step}),
    update=>stream.push({entryId:'e',...update}),
  )
  log.update({id:'shell',state:'running',kind:'command',output:'longer first output'})
  const first=log.steps.slice()
  log.update({id:'shell',state:'running',output:'new'})
  const corrected=log.steps.slice()
  log.update({id:'shell',state:'running',outputDelta:'!'})
  let live=merge({steps:first},{entryId:'e',type:'resume',text:'',steps:corrected})
  expect(live.steps![0]?.output).toBe('new')
  live=merge(live,stream.at(-1)!)
  live=merge(live,{entryId:'e',type:'resume',text:'',steps:first})
  live=merge(live,{entryId:'e',type:'stepOutput',index:0,offset:4,delta:'old'})
  expect(live.steps![0]?.output).toBe('new!')
})

test('重连时较旧的回放不能覆盖刚收到的摘要、参数和进度',async()=>{
  const {merge}=await import('../src/ui/live.ts')
  const step={index:0,at:10,kind:'tool',state:'running',tool:'lookup'} as const
  const updated={...step,revision:2,parameters:'{}',progressLog:[{at:12,text:'进行中'}]}
  const current=merge({}, {entryId:'t',type:'step',step:updated})
  const view=merge(current,{type:'resume',entryId:'t',steps:[step],text:''})
  expect(view.steps?.[0]).toEqual(updated)
})
