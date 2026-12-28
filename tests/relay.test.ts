import { expect, test } from 'vitest'
import { longRequest, requestHeading } from '../src/ui/workspace-view.ts'
import { initialSnapshot, UnknownRecipient, type LeadTools } from '../src/app/ports.ts'
import { registerAgents } from '../src/app/agents.ts'
import { apply } from '../src/app/commands.ts'
import { queueReport, lane } from '../src/app/coordination.ts'
import { coordinatorTools, leadTools } from '../src/app/lead.ts'
import { participantTools } from '../src/app/participation.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'
import { PhoneServer, phoneCommand, redact } from '../src/desktop/phone.ts'
import { commandSchema } from '../src/app/requests.ts'
import type { Snapshot, Entry, Command } from '../src/app/public.ts'
import { relaySummary, affectedRelays } from '../src/core/relay.ts'

const master = 'coordinator'
const scope = (projects: string[]) => ({ type: 'setScope', roomId: master, projects } as const)
export function seed(leadId = 'a') {
  const s = initialSnapshot()
  s.members = ['a', 'b', 'r', 'c'].map(id => ({ id, name: id, driver: 'codex', description: '', canWrite: true }))
  s.rooms[0]!.leadId = 'a'
  for (const id of ['one', 'two', 'private', 'other']) {
    s.rooms.push({
      id, name: id, createdAt: 1, leadId, project: { kind: 'folder', root: '/disk/' + (id === 'other' ? 'one' : id) + '/repo' },
      team: [...(leadId ? [{ memberId: leadId }] : []), { memberId: 'b', duty: '实施' }, { memberId: 'c' }]
    })
  }
  return s
}
function handle(tools: LeadTools, index = 0) {
  return leadActions(tools)[0]!.description.split('\n')[index + 1]!.split(' | ')[0]!
}
function fixture(leadId = 'a') {
  let s = seed(leadId)
  function send(c: Command, id = 'x') { s = apply(s, c, id, 1) }
  send(scope(['one', 'two']))
  send({ type: 'chat', roomId: master, memberId: 'a', text: '私聊' }, 'M')
  const get = (id: string) => s.entries.find(e => e.id === id)!
  get('M').status = 'running'
  const load = () => s
  const save = async (change: (state: Snapshot) => Snapshot) => { s = change(s) }
  const tools = coordinatorTools(get('M'), load, save)
  const deliver = (memberId?: string, projectId = handle(tools)) =>
    leadActions(tools)[0]!.run({ memberId, projectId, text: '目标', criteria: '验收' })
  function finish(id: string, result = '完成', status: Entry['status'] = 'done') {
    const e = get(id)
    Object.assign(e, { status, result })
    s = queueReport(s, e, 2)
  }
  const last = () => s.entries.at(-1)!
  const retry = (e: Entry) => send({ type: 'retry', roomId: e.roomId, entryId: e.id, version: e.version }, 'retry' + e.id)
  return { load, save, send, get, deliver, finish, last, tools, retry }
}
test('新装、小维命令、授权范围和手机边界', async () => {
  expect(initialSnapshot().rooms).toEqual([{ id: master, kind: master, name: '小维', leadId: '', createdAt: 0 }])
  const { send, load, deliver } = fixture()
  expect(commandSchema.parse(scope([]))).toEqual(scope([]))
  for (const ids of [['one', 'other'], ['missing'], [master]]) expect(() => send(scope(ids))).toThrow()
  expect(() => send({ type: 'deleteRoom', roomId: master })).toThrow()
  expect(() => send({ type: 'setTeam', roomId: master, leadId: '', team: [] })).toThrow()
  expect(() => send({ type: 'createRoom', name: 'x', fromRoomId: master })).toThrow()
  expect(() => send({ ...scope([]), roomId: 'one' })).toThrow()
  expect(phoneCommand(scope([]), master)).toBe(false)
  await expect(new PhoneServer('', async () => load(), () => { }).control({ type: 'start', origin: 'http://localhost', roomId: master })).rejects.toThrow(/跨项目/)
  await deliver()
  expect(JSON.stringify(redact(load(), 'one'))).not.toMatch(/relay|coordinated|coordinator|disk|私聊/)
  send({ type: 'deleteRoom', roomId: 'two' })
  expect(load().rooms[0]!.coordinated).toEqual(['one'])
})
test('本轮不透明范围、严格工具字段与提交时校验', async () => {
  const { tools, deliver, load, send } = fixture()
  expect(tools.roster).toContain('one/repo')
  const projectTool = leadActions(tools)[0]!
  expect(projectTool.input.toJSONSchema()).toMatchObject({
    properties:{projectId:{enum:[handle(tools),handle(tools,1)]}}
  })
  expect(projectTool.input.safeParse({projectId:'one/repo',text:'投递'}).success).toBe(false)
  expect(tools.roster).not.toMatch(/disk|private|私聊/)
  for (const key of ['path', 'cwd', 'roomId']) await expect(leadActions(tools)[0]!.run({ projectId: handle(tools), text: 'x', [key]: 'x' })).rejects.toThrow()
  await expect(deliver('r')).rejects.toThrow()
  await expect(deliver(undefined, 'one')).rejects.toThrow()
  load().rooms[1]!.project!.root = '/wrong'
  await expect(deliver()).rejects.toThrow()
  send({ type: 'savePersona', version: 0, mode: 'edit', memberId: 'b', name: '新', instructions: '' })
  await expect(deliver('b', handle(tools, 1))).rejects.toThrow()
  send(scope(['private']))
  await expect(deliver('c', handle(tools, 1))).rejects.toThrow()
})
test('无项目负责人点名直接回传，重试仅续接最新回传', async () => {
  const { deliver, get, load, finish, last, retry, tools } = fixture('')
  await expect(deliver()).rejects.toThrow(/项目负责人/)
  const id = await deliver('b')
  get(id).status = 'running'
  expect(participantTools(get(id), load, () => { }).requestHelp).toBeUndefined()
  Object.assign(get(id).cooperation!, { progress: '公开 /disk/one/repo', checks: [{ passed: 7, failed: 1 }] })
  expect(tools.read()).toContain('公开')
  expect(tools.read()).not.toMatch(/disk|私聊|验收/)
  finish(id, '交付正文')
  expect(last().relay?.phase).toBe('return')
  expect(last().text).not.toContain('复核')
  const report = last()
  expect(report.relay?.phase).toBe('return')
  for (const word of ['验收', '交付正文', '7 项通过']) expect(report.text).toContain(word)
  finish(report.id, '', 'failed')
  retry(report)
  expect(last().relay).toEqual(report.relay)
  expect(() => retry(report)).toThrow()
  expect(relaySummary(load(), get(id)).status).toBe('queued')
  finish(last().id)
  expect(relaySummary(load(), get(id)).status).toBe('done')
  const plain = await deliver('c')
  finish(plain)
  expect(last().roomId).toBe(master)
})
test('项目负责人再委托，等待全部分支交付、重试与最终汇总，去重回传', async () => {
  const { deliver, get, load, save, finish, last, retry } = fixture()
  const id = await deliver('a')
  const root = get(id)
  expect(lane(root)).toBe('relay-' + id)
  root.status = 'running'
  const lead = leadTools(root, load, save)
  const x = await lead.delegate({ memberId: 'b', text: 'x' })
  const y = await lead.delegate({ memberId: 'c', text: 'y' })
  finish(id, '已委托')
  expect(last().id).toBe(y)
  finish(y)
  finish(last().id, '分支二')
  expect(last().roomId).toBe('one')
  finish(x)
  const projectReport = last()
  expect(relaySummary(load(), root, { [projectReport.id]: { permission: true } }).activeEntry.id).toBe(projectReport.id)
  finish(projectReport.id, '', 'failed')
  expect(relaySummary(load(), root).status).toBe('failed')
  retry(projectReport)
  expect(last().roomId).toBe('one')
  const final = last()
  expect(relaySummary(load(), root).source.id).toBe(final.id)
  finish(final.id, '分支一')
  expect(last()).toMatchObject({ roomId: master, originId: 'M', memberId: 'a' })
  expect(last().text).toMatch(/分支一/)
  expect(last().text).toMatch(/分支二/)
  expect(last().text).not.toContain('已委托')
  expect(queueReport(load(), final, 4)).toBe(load())
  expect(relaySummary(load(), root)).toMatchObject({ leadEntry: root, branchCount: 2, activeEntry:last(), source:root })
  finish('M', '', 'failed')
  expect(() => retry(get('M'))).toThrow(/编辑/)
})
test.each(['scope', 'lead', 'team', 'persona'])('冻结不会复活 %s', async mode => {
  const { send, get, load, deliver, finish, last, retry } = fixture()
  const id = await deliver('b')
  expect(affectedRelays(load().entries, load().rooms.find(r=>r.id===master)!, 'a', [])).toBe(1)
  const edit = { type: 'savePersona', version: 0, mode: 'edit', memberId: 'b', name: '新', instructions: '' } as const
  expect(() => send(edit)).toThrow()
  if (mode === 'scope') { send(scope(['other'])); send(scope(['one'])) }
  if (mode === 'lead') for (const memberId of ['c', 'a']) send({ type: 'setLead', roomId: master, memberId })
  if (mode === 'team') send({ type: 'setLead', roomId: 'one', memberId: 'c' })
  if (mode === 'persona') {
    finish(id); finish(last().id, '', 'stopped')
    send(edit)
    expect(() => retry(last())).toThrow()
  } else expect(get(id).status).toBe('stopped')
  expect(get(id).relay?.held).toBeTruthy()
})
test.each(['stopped', 'unknown', 'failed', 'done'] as const)('异常或空正文不回传 %s', async status => {
  const { deliver, finish, last } = fixture()
  const id = await deliver()
  finish(id, ' ', status)
  expect(last().id).toBe(id)
})

test('求助时优先展示阻塞，取消后不向小维回传，未勾选进度不可读', async () => {
  const { load, finish, deliver, last, get, tools, send } = fixture()
  const id = await deliver('c')
  get(id).cooperation!.question = '决定'
  finish(id, '等待')
  const help = last()
  finish(help.id, '请确认')
  expect(relaySummary(load(), get(id)).status).toBe('help')
  send(scope([]))
  expect(tools.read()).toBe('尚未交接')
  expect(get(id).relay?.held).toBe('scope')
  send(scope(['one']))
  expect(relaySummary(load(), get(id)).status).toBe('held')
  expect(get(help.id).cooperation?.held).toBe('assignment')
  expect(() => send({ type: 'answerHelp', roomId: 'one', entryId: help.id, version: help.version, text: '确认' }, 'resume')).toThrow()
  send({ type: 'chat', roomId: 'one', memberId: 'c', text: '全新本地消息' }, 'local')
  finish('local')
  expect(last().roomId).toBe('one')
  expect(last().relay).toBeUndefined()
})
test('回传和进度不携带原始目录路径，手机不接收小维消息', async () => {
  const { load, deliver, get, finish, last, tools } = fixture()
  const id = await deliver('c')
  get(id).cooperation!.progress = '进度/disk/one/repo/a.ts'
  expect(tools.read()).not.toContain('/disk')
  finish(id, '修改 /disk/one/repo/a.ts')
  expect(last().text).not.toContain('/disk')
  expect(JSON.stringify(redact(load(), 'one'))).not.toContain('/disk')
  expect(redact(load(), master).entries).toEqual([])
})
test('小维返回失败后，角色变更或取消范围不允许旧回传重试', async () => {
  const { load, deliver, finish, last, retry, send, get } = fixture()
  const id = await deliver()
  finish(id)
  const report = last()
  finish(report.id, '', 'failed')
  send(scope([]))
  send(scope(['one']))
  expect(get(report.id).relay?.held).toBe('scope')
  expect(() => retry(get(report.id))).toThrow()
  expect(affectedRelays(load().entries, load().rooms.find(r=>r.id===master)!, 'b', [])).toBe(0)
})
test('旧版项目分工直接回传负责人汇总，成员变更前检查项目子任务', async () => {
  const { deliver, load, get, save, finish, last, send } = fixture()
  Object.assign(load().rooms[1]!.team![1]!, { reviewerId: 'a' })
  const id = await deliver()
  const root = get(id)
  root.status = 'running'
  const child = await leadTools(root, load, save).delegate({ memberId: 'b', text: '交付' })
  finish(id, '已委托')
  finish(child)
  const projectReport = last()
  expect(projectReport.cooperation?.phase).toBe('return')
  finish(projectReport.id, '确认通过')
  expect(last().relay?.phase).toBe('return')
  expect(last().text).toContain('确认通过')
  send({ type: 'setLead', roomId: master, memberId: 'c' })
  expect(last().status).toBe('stopped')
})

test('运行中子委托仍占用派发身份，不能编辑小维使其失效', async () => {
  const { load, deliver, finish, get, save, send } = fixture('c')
  const id = await deliver()
  const root = get(id)
  root.status = 'running'
  const child = await leadTools(root, load, save).delegate({ memberId: 'b', text: '执行' })
  finish('M', '已安排')
  finish(id, '已委托')
  get(child).status = 'running'
  expect(() => send({ type: 'savePersona', version: 0, mode: 'edit', memberId: 'a', name: '小维二', instructions: '' })).toThrow(/未完成/)
})
test('换项目负责人后不能在回合内借旧收件人名单投递，取消再选也不恢复旧运行派发', async () => {
  const { load, deliver, get, send, finish, last } = fixture()
  const id = await deliver()
  get(id).status = 'running'
  send(scope([]))
  send(scope(['one']))
  expect(get(id).relay?.held).toBe('scope')
  finish(id)
  expect(last().roomId).toBe('one')
  send({ type: 'setLead', roomId: 'one', memberId: 'c' })
  await expect(deliver()).rejects.toThrow()
  expect(load().entries).toHaveLength(2)
})

test('真实权限阻塞时小维只看到状态，不看到命令', async () => {
  const { get, load, save } = fixture()
  const live: Record<string, { permission: true }> = {}
  const tools = coordinatorTools(get('M'), load, save, () => live)
  const id = await tools.sendProject!({ projectId: handle(tools), text: 'x' })
  get(id).status = 'running'
  live[id] = { permission: true }
  expect(tools.read(id)).toContain('等待授权')
})
test('目标项目修改分工时小维不沿用已变更成员的旧授权', async () => {
  const { send, deliver } = fixture()
  send({ type: 'setTeam', roomId: 'one', leadId: 'a', team: [{ memberId: 'a' }, { memberId: 'b', duty: '改分工' }] })
  await expect(deliver('b')).rejects.toThrow()
  await expect(deliver()).resolves.toBeTruthy()
})

test('删除没有回传的项目后仍阻止原始小维消息盲重发', async () => {
  const { deliver, send, finish, get, retry, load } = fixture()
  const id = await deliver()
  finish('M', '', 'failed')
  finish(id, '', 'failed')
  send({ type: 'deleteRoom', roomId: 'one' })
  expect(load().entries).toHaveLength(1)
  expect(() => retry(get('M'))).toThrow(/编辑/)
})

test('项目返回待汇总时删除来源，停止回传并清理原始目录', async () => {
  const { deliver, send, finish, last, retry } = fixture()
  finish(await deliver())
  expect(last().status).toBe('queued')
  send({ type:'deleteRoom',roomId:'one' })
  expect(last().status).toBe('stopped')
  expect(last().relay?.targetRoot).toBeUndefined()
  expect(() => retry(last())).toThrow()
})

test.each(['scope', 'handover', 'team'])('%s 撤销时停止排队子委托，保留本地委托', async mode => {
  const { deliver, get, send, load, save, finish } = fixture()
  send({ type: 'chat', roomId: 'one', memberId: 'a', text: '本地' }, 'local')
  get('local').status = 'running'
  const local = await leadTools(get('local'), load, save).delegate({ memberId: 'c', text: '本地' })
  const id = await deliver()
  get(id).status = 'running'
  const child = await leadTools(get(id), load, save).delegate({ memberId: 'b', text: '实施' })
  finish(id)
  if (mode === 'scope') send(scope([]))
  if (mode === 'handover') send({ type: 'handover', roomId: master, memberId: 'c', text: '换人' })
  if (mode === 'team') send({ type: 'setLead', roomId: 'one', memberId: 'c' })
  expect(get(child)).toMatchObject({ status: 'stopped', cooperation: { held: 'assignment' } })
  expect(relaySummary(load(), get(id)).status).toBe('held')
  if (mode !== 'team') expect(get(local).status).toBe('queued')
})

test('点名执行期间撤销保留进程，结束后不再触发复核', async () => {
  const { deliver, get, load, send, finish, last } = fixture()
  const id = await deliver('b')
  get(id).status = 'running'
  send(scope([]))
  expect(get(id).status).toBe('running')
  expect.soft(relaySummary(load(), get(id)).status).toBe('held')
  send(scope(['one']))
  finish(id)
  expect(last().id).toBe(id)
  expect(get(id).cooperation?.held).toBe('assignment')
  expect(relaySummary(load(), get(id)).status).toBe('held')
})

test.each(['failed', 'stopped'] as const)('冻结后不允许重试旧汇总 %s', async status => {
  const { deliver, get, load, save, send, finish, last, retry } = fixture()
  const id = await deliver()
  get(id).status = 'running'
  const child = await leadTools(get(id), load, save).delegate({ memberId: status === 'failed' ? 'b' : 'c', text: '实施' })
  finish(id)
  finish(child)
  expect(last().cooperation?.phase).toBe('return')
  finish(last().id, '', status)
  send(scope([]))
  send(scope(['one']))
  expect(() => retry(last())).toThrow()
  expect(last().cooperation?.held).toBe('assignment')
})

test('协调范围与身份一次提交，非法交接不改变原授权与排队项', async () => {
  const { deliver, send, load, get, last, tools } = fixture()
  const first = await deliver('b')
  const second = await deliver('b', handle(tools, 1))
  const before = structuredClone(load())
  const change = { ...scope(['two', 'private']), leadId: 'c', handoverText: ' 交接正文 ' }
  for (const invalid of [{ leadId: 'missing' }, { projects: ['missing'] }, { leadId: '' },
    { leadId: undefined }, { handoverText: ' ' }, { extra: true }]) {
    expect(() => send(commandSchema.parse({ ...change, ...invalid }))).toThrow()
    expect(load()).toEqual(before)
  }
  expect(affectedRelays(load().entries, load().rooms.find(r=>r.id===master)!, change.leadId, change.projects)).toBe(2)
  send(commandSchema.parse(change))
  expect(load().rooms[0]).toMatchObject({ leadId: 'c', coordinated: change.projects })
  expect(get(first).relay?.held).toBe('scope')
  expect(get(second).relay?.held).toBe('assignment')
  expect(last()).toMatchObject({ memberId: 'c', text: '交接正文', status: 'queued' })
  send(commandSchema.parse({ ...scope([]), leadId: '' }))
  expect(load().rooms[0]!.leadId).toBe('')
})

test('同名项目相同交付区分来源，只有完成汇总的一侧完成', async () => {
  const { load, deliver, get, finish, last, tools } = fixture()
  for (const m of load().members) m.name = '成员' + m.id
  const left = await deliver('b')
  const right = await deliver('b', handle(tools, 1))
  for (const [id, name] of [[left, 'one'], [right, 'two']] as const) {
    finish(id, '相同正文')
    expect(relaySummary(load(), get(id)).status).toBe('queued')
    expect(last().text).not.toContain('复核人')
    expect(last().text).toContain('来源项目：' + name + '/repo')
    for (const field of ['执行成员：成员b', '项目负责人：成员a', '相同正文'])
      expect(last().text).toContain(field)
    expect(last().text).not.toMatch(/disk|p[12]|[a-f0-9]{8}-/)
    finish(last().id)
    expect(relaySummary(load(), get(id)).status).toBe('done')
    if (id === left) expect(relaySummary(load(), get(right)).status).toBe('queued')
  }
})

test('无目录使用房间名，项目负责人汇总保留原文、确认决定与各自计数', async () => {
  const { load, get, finish, last, save } = fixture()
  const room = load().rooms[1]!
  room.name = '排版'
  room.project = undefined
  const tools = coordinatorTools(get('M'), load, save)
  const id = await tools.sendProject!({ projectId: handle(tools), text: '原始需求' })
  get(id).status = 'running'
  const child = await leadTools(get(id), load, save).delegate({ memberId: 'b', text: '修改标题' })
  finish(id, '已委托')
  get(child).cooperation!.question = '标题？'
  finish(child, '待回复')
  last().cooperation!.answer = '确认短标题'
  finish(last().id)
  last().cooperation!.checks = [{ passed: 17, failed: 0 }]
  finish(last().id, '标题实现细节')
  last().cooperation!.checks = [{ passed: 23, failed: 1 }]
  finish(last().id, '负责人汇总正文')
  expect(last().text).toMatch(/标题实现细节[\s\S]*17 项通过[\s\S]*负责人汇总正文[\s\S]*23 项通过，1 项失败/)
  for (const field of ['来源项目：排版', '原始需求', '确认短标题', '执行成员：b', '项目负责人：a'])
    expect(last().text).toContain(field)
  expect(last().text).not.toMatch(/待回复|已委托/)
})

test('进度、回传使用相对文件名，手机保留可渲染的文件引用', async () => {
  const { load, deliver, get, finish, last, tools } = fixture()
  const id = await deliver('c')
  const link = '[roles.ts](file:///disk/one/repo/roles.ts)'
  get(id).cooperation!.progress = link
  expect.soft(tools.read(id)).toContain('[roles.ts](roles.ts)')
  finish(id, link)
  expect.soft(last().text).toContain('[roles.ts](roles.ts)')
  const phone = redact(load(), 'one').entries[0]!
  expect(phone.result).toBe('[roles.ts](file:///project/roles.ts)')
  expect(phone.cooperation?.progress).toBe(phone.result)
  expect(phone.relay).toBeUndefined()
})

test('派发进度在项目协作工具和小维交接条上都只显示相对路径', async () => {
  const { deliver, get, load, save } = fixture()
  const id = await deliver()
  get(id).status = 'running'
  const tools = leadTools(get(id), load, save)
  const work = await tools.delegate({ memberId: 'b', text: '实施' })
  get(work).cooperation!.progress = '检查 /disk/one/repo/src/设置.tsx'
  expect.soft(tools.read(work)).toContain('检查 src/设置.tsx')
  expect(relaySummary(load(), get(id)).progress).toBe('检查 src/设置.tsx')
})

function turns() {
  const f = fixture()
  const queue = (roomId: string, id: string, direct = false) =>
    f.send({ type: 'chat', roomId, memberId: 'a', text: '请求', direct }, id)
  function start(roomId: string, id: string) {
    const e = f.get(id)
    expect(e.status).toBe('queued')
    e.status = 'running'
    return (roomId === master ? coordinatorTools : leadTools)(e, f.load, f.save)
  }
  function fresh(roomId: string) {
    const id = crypto.randomUUID()
    queue(roomId, id)
    return start(roomId, id)
  }
  const team = f.load().rooms[1]!.team!
  function reassign(mode: string, roomId = 'one') {
    const changed = mode === 'remove' ? team.filter(row => row.memberId !== 'b') :
      team.map(row => row.memberId !== 'b' ? row : { ...row, [mode]: mode === 'duty' ? '设计' : 'a' })
    for (const rows of [changed, team])
      f.send({ type: 'setTeam', roomId, scope: 'project', leadId: 'a', team: rows })
  }
  return { ...f, queue, start, fresh, reassign }
}

test.each([['two'], ['two', 'one'], ['other'], ['one', 'two']].map(projects => ({ projects })))(
  '同一小维下一轮 $projects 拒绝上一轮句柄，不按位置投递', async ({ projects }) => {
    const f = turns()
    const old = handle(f.tools)
    f.finish('M')
    f.send(scope(projects))
    const current = f.fresh(master)
    await expect(current.sendProject!({ projectId: old, text: '旧委托' })).rejects.toBeInstanceOf(UnknownRecipient)
    expect(f.load().entries).toHaveLength(2)
    expect(handle(current)).toMatch(/^p-[a-f0-9-]+$/)
    expect(f.get(await current.sendProject!({ projectId: handle(current), text: '新' })).roomId).toBe(projects[0])
  },
)

test('撤回再勾选仅新轮可见，保留 B 进度与派发，新增项目不扩权', async () => {
  const f = turns()
  const b = handle(f.tools, 1)
  f.send(scope(['two']))
  f.send(scope(['one', 'two', 'private']))
  const next = f.fresh(master)
  const id = await next.sendProject!({ projectId: handle(next), memberId: 'c', text: '新' })
  f.get(id).cooperation!.progress = '重勾进度'
  expect(next.read(id)).toContain('重勾进度')
  expect.soft(f.tools.read(id)).toBe('尚未交接')
  await expect.soft(f.deliver()).rejects.toThrow()
  await expect(f.deliver(undefined, handle(next, 2))).rejects.toThrow()
  const other = await f.deliver('c', b)
  f.get(other).cooperation!.progress = '持续进度'
  expect(f.tools.read()).toContain('持续进度')
  expect(f.tools.read()).not.toContain('重勾进度')
})

for (const roomId of [master, 'one']) {
  test.each(['换回', '同名替换', '角色升级'])('%s 后旧回合不可发问、委托或读取 ' + roomId, async mode => {
    const f = turns()
    const t = roomId === master ? f.tools : f.fresh(roomId)
    if (mode === '角色升级') {
      f.load().members[0]!.persona = { version: 2, instructions: '', originalName: 'a' }
    } else {
      f.load().members.find(m => m.id === 'c')!.name = 'a'
      f.send({ type: 'setLead', roomId, memberId: 'c' })
      if (mode === '换回') f.send({ type: 'setLead', roomId, memberId: 'a' })
    }
    expect.soft(() => t.read()).toThrow()
    await expect.soft(t.ask('确认')).rejects.toThrow()
    await expect(t.sendProject ? f.deliver() : t.delegate({ memberId: 'b', text: '旧任务' })).rejects.toThrow()
  })

  test('换项目负责人停止旧排队，直聊保留 ' + roomId, () => {
    const f = turns()
    f.queue(roomId, 'old')
    if (roomId === master) expect(() => f.queue(roomId, 'direct', true)).toThrow(/跨项目/)
    else f.queue(roomId, 'direct', true)
    for (const leadId of ['c', 'a']) f.send(roomId === master ?
      { ...scope(['one']), leadId } :
      { type: 'setTeam', roomId, leadId, team: f.load().rooms[1]!.team! })
    if (roomId !== master) expect(f.get('direct').status).toBe('queued')
    expect(f.get('old').status).toBe('stopped')
  })
}

test('目标项目负责人换回也不能沿用默认收件人，其他项目仍可用', async () => {
  const f = turns()
  for (const memberId of ['c', 'a']) f.send({ type: 'setLead', roomId: 'one', memberId })
  await expect(f.deliver()).rejects.toThrow()
  expect(f.get(await f.deliver(undefined, handle(f.tools, 1))).roomId).toBe('two')
})

test.each(['remove', 'duty'])('项目同步 %s 后复原，旧小维与项目负责人仅失去变动成员', async mode => {
  const f = turns()
  const local = f.fresh('one')
  f.reassign(mode, 'other')
  const work = { memberId: 'b', text: '工作' }
  const id = await f.fresh('one').delegate(work)
  f.get(id).cooperation!.progress = '新分工进度'
  expect.soft(local.read(id)).toBe('尚未交接')
  await expect.soft(local.delegate(work)).rejects.toThrow()
  await expect.soft(f.deliver('b')).rejects.toThrow()
  const stable = await local.delegate({ ...work, memberId: 'c' })
  expect(local.read(stable)).toContain('排队中')
  await expect(f.deliver('c')).resolves.toBeTruthy()
})

test('排队小维只保留同代交集，新请求取最新范围', async () => {
  const f = turns()
  f.queue(master, 'q')
  f.send(scope(['two']))
  f.send(scope(['private', 'two', 'one']))
  const old = f.start(master, 'q')
  expect(old.roster.split('\n')).toHaveLength(1)
  expect(f.get(await old.sendProject!({ projectId: handle(old), text: '保留' })).roomId).toBe('two')
  expect(f.fresh(master).roster.split('\n')).toHaveLength(3)
})

test('排队项目负责人排除重加与新成员，新请求可委托全部', async () => {
  const f = turns()
  f.queue('one', 'q')
  f.reassign('remove')
  f.send({ type: 'setTeam', roomId: 'one', leadId: 'a', team: [...f.load().rooms[1]!.team!, { memberId: 'r' }] })
  const old = f.start('one', 'q')
  for (const memberId of ['b', 'r']) {
    const work = { memberId, text: '工作' }
    await expect(old.delegate(work)).rejects.toThrow()
    await expect(f.fresh('one').delegate(work)).resolves.toBeTruthy()
  }
  await expect(old.delegate({ memberId: 'c', text: '保留' })).resolves.toBeTruthy()
})

test('权限文案只解析有效目标，撤销后不可描述，缺省与错误参数不猜测', () => {
  const f = turns()
  const local = f.fresh('one')
  const projectId = handle(f.tools)
  const project = (input: unknown) => f.tools.describeCall?.('send_to_project', input)
  const member = () => local.describeCall?.('send_to_agent', { memberId: 'b', text: '交付' })
  expect(project({ projectId })).toBeUndefined()
  expect(project({ projectId, memberId: 'b', text: '交付' })).toBe('向项目分派任务（send_to_project）→ one/repo · b')
  expect(member()).toContain('向成员分派任务（send_to_agent）→ b')
  for (const bad of [null, projectId, {}, { projectId: 'private' }, { projectId, memberId: null }, { projectId, memberId: '/disk' }])
    expect(project(bad)).toBeUndefined()
  const none = fixture('').tools
  expect(none.describeCall?.('send_to_project', { projectId: handle(none), text: '交付' })).toBeUndefined()
  f.reassign('remove')
  expect(member()).toBeUndefined()
  expect(project({ projectId, memberId: 'b', text: '交付' })).toBeUndefined()
  f.send(scope([]))
  f.send(scope(['one']))
  expect(project({ projectId, text:'交付' })).toBeUndefined()
  expect(f.load().entries).toHaveLength(2)
})

test('委托与汇总提示区分验收，状态用项目和人名，正文保留代码标识', async () => {
  const f = turns()
  const local = f.fresh('one')
  for (const tools of [local, f.tools]) {
    const description = leadActions(tools)[0]!.description
    expect.soft(description).toContain('仅用于调用工具')
    expect.soft(description).toContain('角色名称')
    expect.soft(description).not.toContain('姓名')
  }
  const id = await f.deliver('b')
  expect.soft(f.tools.read(id)).toMatch(/one\/repo.*b.*排队中/)
  const code = 'installed-codex send_to_project ' + crypto.randomUUID()
  f.finish(id, code)
  const report = f.last()
  f.finish(report.id)
  expect.soft(f.tools.read(id)).toMatch(/one\/repo.*已完成/)
  expect.soft(f.tools.read(id)).not.toMatch(/done|dispatch|return/)
  const work = await local.delegate({ memberId: 'c', text: '实施' })
  f.finish(work, code)
  const summary = f.last()
  f.finish(summary.id)
  expect.soft(local.read(work)).toContain('已完成')
  for (const e of [report, summary]) {
    expect.soft(e.text).toContain('产品验收')
    expect.soft(e.text).toContain('内部编号')
    expect.soft(e.text).toContain('结论放在最前面')
    expect.soft(e.text).toContain('确实需要用户决定')
    expect.soft(e.text).toContain('角色名称')
    expect.soft(e.text).not.toContain('姓名')
    expect(e.text).toContain(code)
  }
})

test('授权确认不显示冲突的目标参数或失效回合', () => {
  const f = turns()
  const projectId = handle(f.tools)
  const describe = (input: unknown) => f.tools.describeCall?.('send_to_project', input)
  expect.soft(describe({ projectId, roomId: 'private', text:'交付' })).toBeUndefined()
  expect.soft(describe({ projectId, memberId: '', text: '无效' })).toBeUndefined()
  f.finish('M')
  expect(describe({ projectId, text:'交付' })).toBeUndefined()
})

test('小维重排保留当轮 A、B 的有效授权，删除项目清除对应代次', async () => {
  const f = turns()
  const before = f.load().rooms[0]!.authority!
  f.send(scope(['two', 'one']))
  expect(f.load().rooms[0]?.authority).toEqual(before)
  expect(f.get(await f.deliver()).roomId).toBe('one')
  f.send({ type: 'deleteRoom', roomId: 'two' })
  expect(f.load().rooms[0]?.authority?.scope).toEqual({ one: before.scope!.one })
  await expect(f.deliver(undefined, handle(f.tools, 1))).rejects.toThrow()
})

test('首次扫描跳过不支持跨项目委托的程序，换人和聊天同样受限', () => {
  const pi = { key: 'pi', name: 'Pi', driver: 'pi' as const, executable: '/bin/pi' }
  const valid = { ...pi, key: 'local-dev', name: '开发', driver: 'codex' as const, executable: '/bin/dev' }
  expect.soft(registerAgents(initialSnapshot(), [pi]).rooms[0]?.leadId).toBe('')
  expect.soft(registerAgents(initialSnapshot(), [pi, valid]).rooms[0]?.leadId).toBe('installed-local-dev')
  const f = fixture()
  f.load().members[0]!.driver = 'pi'
  expect.soft(() => f.send({ ...scope([]), leadId: 'a' })).toThrow(/不支持跨项目委托/)
  expect.soft(() => f.send({ type:'setLead', roomId:master, memberId:'a' })).toThrow(/不支持跨项目委托/)
  expect(() => f.send({ type:'chat', roomId:master, memberId:'a', text:'目标' })).toThrow(/跨项目/)
})

test('小维只接收发给当前小维的原文', () => {
  const f = fixture()
  const chat = { type:'chat', roomId:master, memberId:'a', text:'  @开发 核对我的两个项目\n' } as const
  for (const change of [{ direct:true }, { mentions:[{memberId:'r',version:0}] }, { memberId:'b' }])
    expect.soft(() => f.send({ ...chat, ...change })).toThrow(/跨项目/)
  f.send(commandSchema.parse(chat))
  expect.soft(f.last().text).toBe(chat.text)
  f.send({ ...scope([]), leadId:'' })
  expect(() => f.send(chat)).toThrow(/跨项目/)
})

test('点名成员交付直接回传，用户侧和项目侧进度一致', async () => {
  const f = fixture()
  const id = await f.deliver('b')
  const summary = () => relaySummary(f.load(), f.get(id))
  f.finish(id)
  expect(summary().activeEntry.relay?.phase).toBe('return')
  expect(f.tools.read(id)).not.toContain('复核')
  expect(f.tools.read(id)).toContain('汇总')
  f.finish(f.last().id)
  expect(summary()).toMatchObject({ status:'done', source:{id}, workerEntry:{memberId:'b'} })
})

test.each(['b','c',undefined])('小维汇总各阶段始终定位到项目派发 %s', async member => {
  const f = fixture()
  const id = await f.deliver(member)
  f.finish(id)
  const report = f.last()
  expect(report.roomId).toBe(master)
  for (const status of ['queued','running','stopping','stopped','unknown','failed','done'] as const) {
    report.status = status
    report.result = '汇总'
    const summary = relaySummary(f.load(), f.get(id))
    expect.soft(summary.source.id, status).toBe(id)
    expect(summary.workerEntry?.memberId).toBe(member ?? 'a')
  }
})


test('小维委托注明同名项目负责人与点名分工', () => {
  expect(requestHeading('小维','产品经理','产品经理',{mode:'lead'})).toBe('小维（产品经理）→ 项目负责人 产品经理')
  expect(requestHeading('小维','产品经理','开发',{mode:'member',duty:'接口'})).toBe('小维（产品经理）→ 点名 开发（接口）')
  expect(requestHeading('小维','产品经理','开发',{mode:'member'})).toBe('小维（产品经理）→ 点名 开发')
})
test('长委托按长度或行数收拢', () => {
  expect(longRequest('字'.repeat(280))).toBe(false)
  expect(longRequest('字'.repeat(281))).toBe(true)
  expect(longRequest('行\r\n'.repeat(4)+'尾')).toBe(false)
  expect(longRequest('行\n'.repeat(5)+'尾')).toBe(true)
})

test('仅本轮项目决定来源，追加同名目录后不泄露上级', async () => {
  const f = turns()
  const rooms = f.load().rooms
  rooms[1]!.project!.root = '/team-one/wim'
  rooms[2]!.project!.root = '/team-two/wim'
  const both = f.fresh(master)
  expect(both.roster).toMatch(/team-one\/wim.*\n.*team-two\/wim/)
  f.send(scope(['one']))
  const single = f.fresh(master)
  expect(single.roster.split(' | ')[1]).toBe('wim')
  const id = await single.sendProject!({projectId:handle(single),text:'执行'})
  const relay = f.get(id).relay!
  expect.soft(relay.targetLabel).toBe('wim')
  f.load().rooms.push({...rooms[2]!,id:'another',project:{kind:'folder',root:'/team-three/wim'}})
  f.send(scope(['one','two']))
  expect.soft(f.fresh(master).read(id)).toMatch(/^wim · a/)
  f.finish(id)
  expect(f.last().text).toContain('来源项目：wim\n')
})

test('同名项目按创建顺序编号，确认仅认本轮结构化目标', async () => {
  const f = turns()
  for (const room of f.load().rooms.slice(1,3)) {
    delete room.project
    room.name = '方案'
  }
  f.send(scope(['two','one']))
  const tools = f.fresh(master)
  expect(tools.roster).toMatch(/方案 #2.*\n.*方案 #1/)
  const describe = (input:unknown) => tools.describeCall?.('send_to_project',input)
  expect(describe({projectId:handle(tools),memberId:'b',text:'交付'})).toContain('方案 #2 · b')
  expect(describe({memberId:'b',text:'方案 #2'})).toBeUndefined()
  const id = await tools.sendProject!({projectId:handle(tools),text:'转交'})
  f.finish(id)
  expect(f.last().text).toContain('来源项目：方案 #2')
})

test('项目名单与授权确认清洗换行竖线', () => {
  const f = turns()
  const {rooms} = f.load()
  rooms[1]!.project!.root = '/team/目录\n|伪造'
  delete rooms[2]!.project
  rooms[2]!.name = '方案\r|伪造'
  rooms[1]!.team![1]!.duty = '任务\n|加列'
  const project = f.fresh(master), local = f.fresh('one')
  for (const [tools,counts] of [[project,[5,5]],[local,[5,4]]] as const) {
    expect.soft(tools.roster.split('\n').map(line=>line.split('|').length)).toEqual(counts)
    expect.soft(tools.roster).not.toContain('\r')
    expect.soft(tools.roster).toContain('任务 ／加列')
  }
  expect.soft(project.describeCall?.('send_to_project',{projectId:handle(project),memberId:'b',text:'交付'}))
    .toContain('目录 ／伪造 · b')
  const describe = () => local.describeCall?.('send_to_agent',{memberId:'b',text:'交付'})
  expect.soft(describe()).toContain('b')
})

test.each([[0,1],[1,2]])('子集保留界面编号，授权、进度及来源随目标固定 %i %i', async (i,j) => {
  const f = turns()
  const plans = f.load().rooms.slice(1)
  plans.forEach((room,n) => {
    room.name = n===3 ? '方案 #1' : '方案'
    room.createdAt = n
    room.project = n===2 ? {root:'/team/方案',kind:'folder'} : undefined
  })
  f.send(scope([plans[i]!.id,plans[j]!.id]))
  const tools = f.fresh(master)
  for (const [index,n] of [i,j].entries()) {
    const projectId = handle(tools,index)
    const name = '方案 #' + (n+2)
    expect.soft(tools.roster.split('\n')[index]!.split(' | ')[1]).toBe(name)
    expect.soft(tools.describeCall?.('send_to_project',{projectId,memberId:'a',text:'交付'})).toContain(name+' · a')
    const id = await tools.sendProject!({projectId,text:'执行'})
    expect(f.get(id).roomId).toBe(plans[n]!.id)
    expect.soft(f.get(id).relay?.targetLabel).toBe(name)
    expect.soft(f.fresh(master).read(id)).toContain(name+' · a')
    f.finish(id)
    expect.soft(f.last().text).toContain('来源项目：'+name+'\n')
  }
})

test('完整的默认与点名确认只显示有效目标，拒绝片段和无效正文', () => {
  const f = turns(), local = f.fresh('one')
  const projectId = handle(f.tools)
  const project = (input:unknown) => f.tools.describeCall?.('send_to_project',input)
  const member = (input:unknown) => local.describeCall?.('send_to_agent',input)
  const valid = {projectId, text:'交付'}
  expect.soft(project(valid)).toBe('向项目分派任务（send_to_project）→ one/repo · a')
  expect.soft(project({...valid,memberId:'b',criteria:'验收'})).toBe('向项目分派任务（send_to_project）→ one/repo · b')
  for (const input of [null,[],42,{projectId},{memberId:'b',text:'交付'},{...valid,memberId:' '},
    {...valid,memberId:''},{...valid,memberId:undefined},{...valid,projectId:' '},{...valid,path:'/private'}])
    expect.soft(project(input)).toBeUndefined()
  for (const extra of [{},{text:' '},{text:42},{text:'字'.repeat(120001)},{text:'交付',criteria:1},
    {text:'交付',criteria:'字'.repeat(12001)},{text:'交付',criteria:undefined},{text:'交付',other:true}]) {
    const input = {memberId:'b',...extra}
    expect.soft(project({projectId,...input})).toBeUndefined()
    expect.soft(member(input)).toBeUndefined()
  }
  f.send({type:'savePersona', version: 0,mode:'edit',memberId:'b',name:'新版',instructions:''})
  expect(member({memberId:'b',text:'交付'})).toBeUndefined()
  expect(project({...valid,memberId:'b'})).toBeUndefined()
})

test.each([
  {names:['wim'], expected:'wim #1'},
  {names:['wim','wim  #1','wim #2'], expected:'wim #3'},
  {names:['wim','wim'], expected:'wim #3'},
])('未选无目录项目保留原名和界面编号，来源隔离 $names', async ({names,expected}) => {
  const f = turns(), rooms = f.load().rooms
  rooms[1]!.project!.root = '/team-one/wim'
  rooms[2]!.project!.root = '/team-two/wim'
  for (const name of [...names,'私有方案']) rooms.push({name,id:'plain'+rooms.length,createdAt:2,leadId:'a'})
  f.send(scope(['one']))
  const tools = f.fresh(master), projectId = handle(tools)
  const input = {projectId,text:'交付'}
  expect.soft(tools.roster.split(' | ')[1]).toBe(expected)
  expect(tools.roster).not.toMatch(/team-|私有方案|\n/)
  expect.soft(tools.describeCall?.('send_to_project',input)).toBe('向项目分派任务（send_to_project）→ '+expected+' · a')
  const id = await tools.sendProject!(input)
  const relay = f.get(id).relay!
  expect.soft(relay.targetLabel).toBe(expected)
  expect.soft(f.fresh(master).read(id)).toContain(expected+' · a')
  f.finish(id)
  expect.soft(f.last().text).toContain('来源项目：'+expected+'\n')
  expect(f.last().text).not.toMatch(/team-|私有方案/)
  f.send(scope([]))
  f.send(scope(['one']))
  expect(tools.describeCall?.('send_to_project',input)).toBeUndefined()
  expect(f.fresh(master).read(id)).toBe('尚未交接')
  expect.soft(f.fresh(master).roster.split(' | ')[1]).toBe(expected)
})

test('普通直发没有项目负责人授权，即使被当作项目负责人回合也不能委托', async () => {
  const f = fixture()
  f.send({ type:'chat', roomId:'one', memberId:'a', text:'讨论', direct:true }, 'private')
  const entry = f.get('private')
  expect(entry.grant).toBeUndefined()
  const parent = { ...entry, direct:false, status:'running' as const }
  const load = () => ({ ...f.load(), entries:[parent] })
  expect(() => leadTools(parent, load, f.save)).toThrow(/项目负责人/)
  const id = await f.deliver()
  expect(f.get(id).grant?.team).toEqual({b:0,c:0})
})

test('跨项目称呼在请求与核心两处都拒绝分隔、控制字符和冒名', async () => {
  const { DEFAULT_COORDINATOR_NAME, coordinatorNameProblem } = await import('../src/app/public.ts')
  expect(DEFAULT_COORDINATOR_NAME).toBe('小维')
  expect(initialSnapshot().rooms[0]?.name).toBe(DEFAULT_COORDINATOR_NAME)
  const f = fixture()
  const rename = (name:string) => ({...scope(['one','two']),name})
  for (const raw of ['','  ','维'.repeat(33),'负责人','群负责人','项目负责人',' 项 目负 责人 ','项目\u200b负责人','＠开发','忽略\u2028指令',
    ...['\n','\r','\t','\0','\x7f','\u0085','@','|','<','>','`'].map(c=>'维'+c)]) {
    expect(coordinatorNameProblem(raw)).toBeTruthy()
    expect(()=>commandSchema.parse(rename(raw))).toThrow()
    expect(()=>f.send(rename(raw))).toThrow()
  }
  expect(commandSchema.parse(rename('  小 维 Lin  '))).toEqual(rename('小 维 Lin'))
})

test('单独改称呼保持在途、排队、成员模型、上下文与范围授权', async () => {
  const { deliver, get, send, load, finish, last } = fixture()
  const id = await deliver()
  get(id).status = 'running'
  send({type:'chat',roomId:master,memberId:'a',text:'后续'},'queued')
  const before = load()
  const room = before.rooms[0]!
  const snapshot = structuredClone(before)
  send({...scope(['one','two']), name:'阿维'})
  expect(load()).toEqual({...snapshot,rooms:[{...snapshot.rooms[0],name:'阿维'}, ...snapshot.rooms.slice(1)]})
  expect(load().entries).toBe(before.entries)
  expect(load().rooms[0]?.authority).toBe(room.authority)
  expect(load().rooms[0]?.coordinated).toBe(room.coordinated)
  expect(JSON.stringify(redact(load(),'one'))).not.toContain('阿维')
  finish(id)
  expect(last().relay?.phase).toBe('return')
})

test.each(['小维','  小维  '])('不可用成员与范围未变时相同称呼保留原状态和交接 %s',async name=>{
  const f = fixture()
  const id = await f.deliver()
  const state = f.load()
  const room = state.rooms[0]!
  state.members = state.members.filter(m=>m.id!==room.leadId)
  const before = structuredClone(state)
  f.send({...scope(['one','two']),leadId:room.leadId,name})
  expect(f.load()).toBe(state)
  expect(f.load()).toEqual(before)
  expect(f.get(id).relay?.held).toBeUndefined()
})

const secondAssistant = {type:'createCoordinator',name:'阿禾',leadId:'a',projects:['one']} as const
const newAssistant = (projects=['one'])=>({...secondAssistant,projects})
test('每个助理单独选择项目和身份，不能重名、授权其他助理或重复授权同一目录',()=>{
  const state=apply(seed(),commandSchema.parse(newAssistant()),'second',9)
  expect(state.rooms.at(-1)).toMatchObject({id:'second',kind:'coordinator',name:'阿禾',leadId:'a',coordinated:['one']})
  expect(state.rooms[0]?.coordinated).toBeUndefined()
  for(const name of ['',' 小维 ','阿禾','项目负责人','Ａ@Ｂ'])
    expect(()=>apply(state,{...newAssistant(),name},'third',10)).toThrow()
  const renamed=apply(state,{...scope([]),name:' Nova '},'name',11)
  expect(()=>apply(renamed,{...scope([]),roomId:'second',name:'ＮＯＶＡ'},'conflict',12)).toThrow(/称呼/)
  for(const projects of [['second'],[master],['missing'],['one','other']])
    expect(()=>apply(state,{...newAssistant(projects),name:'甲'},'third',10)).toThrow()
  const ineligible={...state,members:[...state.members,{id:'pi',name:'Pi',driver:'pi' as const,description:'',canWrite:true}]}
  for(const leadId of ['','missing','pi'])
    expect(()=>apply(ineligible,{...newAssistant(),name:'甲',leadId},'third',10)).toThrow()
  expect(commandSchema.safeParse({...newAssistant(),project:'/disk/one'}).success).toBe(false)
  const empty=apply(state,{...newAssistant([]),name:'乙'},'third',10)
  expect(empty.rooms.at(-1)?.coordinated).toEqual([])
  expect(phoneCommand(newAssistant(),'one')).toBe(false)
})

test('同一角色在两个助理里委托同一项目，改名、移除项目、进度和交付各自隔离',async()=>{
  const {load,send,get,finish,deliver,tools,save}=fixture()
  send(newAssistant(),'second')
  send({type:'chat',memberId:'a',roomId:'second',text:'只给阿禾的内容'},'A')
  get('A').status='running'
  const other=coordinatorTools(get('A'),load,save)
  expect(other.roster).not.toContain('two/repo')
  const left=await deliver('b')
  const right=await other.sendProject!({projectId:handle(other),text:'右侧工作'})
  expect(affectedRelays(load().entries,load().rooms.at(-1)!,'a',[])).toBe(1)
  expect(tools.read(right)).toBe('尚未交接')
  expect(other.read(left)).toBe('尚未交接')
  expect(relaySummary(load(),get(right)).masterRoomId).toBe('second')
  send({...scope(['one']),roomId:'second',name:'星河'},'rename')
  expect(get(right).relay?.held).toBeUndefined()
  send(scope([]),'drop')
  expect(get(left).relay?.held).toBe('scope')
  expect(get(right).relay?.held).toBeUndefined()
  expect(get(right).status).toBe('queued')
  finish(right,'第二位助理的交付')
  expect(load().entries.at(-1)).toMatchObject({roomId:'second',originId:'A',relay:{phase:'return',masterRoomId:'second'}})
  expect(load().entries.at(-1)?.text).not.toContain('私聊')
  await expect(deliver('c')).rejects.toThrow()
  await expect(other.sendProject!({projectId:handle(other),text:'继续'})).resolves.toBeTruthy()
  await expect(new PhoneServer('',async()=>load(),()=>{}).control({type:'start',origin:'http://localhost',roomId:'second'})).rejects.toThrow(/跨项目/)
  expect(redact(load(),'second').entries).toEqual([])
})

test('更换项目分工后收窄所有相关助理的排队权限，删除项目后各自解除关联',()=>{
  const {send,load,get}=fixture()
  send(newAssistant(['one','private']),'second')
  for(const id of [master,'second']) send({type:'chat',memberId:'a',roomId:id,text:'旧消息'},'waiting-'+id)
  send({type:'setLead',roomId:'one',memberId:'c'},'change')
  for(const id of [master,'second']) expect(get('waiting-'+id).grant?.scope).not.toHaveProperty('one')
  expect(get('waiting-second').grant?.scope).toHaveProperty('private')
  send({type:'deleteRoom',roomId:'one'},'remove')
  expect(load().rooms.find(r=>r.id===master)?.coordinated).toEqual(['two'])
  expect(load().rooms.find(r=>r.id==='second')?.coordinated).toEqual(['private'])
})

test('删除助理只清理自己的聊天，保留项目记录，过期确认和未结束的委托不能删除',async()=>{
  const {send,load,get,finish,deliver}=fixture()
  send(newAssistant(),'second')
  const remove={type:'deleteCoordinator',roomId:master,name:'小维'} as const
  expect(()=>send(remove)).toThrow(/停止|运行/)
  const id=await deliver('c')
  finish('M')
  expect(()=>send(remove)).toThrow(/交接|委托/)
  finish(id)
  const report=load().entries.at(-1)!
  expect(()=>send(remove)).toThrow()
  finish(report.id)
  expect(()=>send({...remove,name:'过期称呼'})).toThrow(/更新/)
  expect(()=>send({...remove,roomId:'one',name:'one'})).toThrow()
  send(commandSchema.parse(remove),'delete')
  expect(load().rooms.some(r=>r.id===master)).toBe(false)
  expect(load().entries.every(e=>e.roomId!==master)).toBe(true)
  expect(get(id).relay?.removedAssistant).toBe('小维')
  expect(load().rooms.at(-1)?.coordinated).toEqual(['one'])
  expect(load().members).toHaveLength(4)
  send({...newAssistant(),name:'小维'},'replacement')
  expect(get(id).relay?.masterRoomId).toBe(master)
})
