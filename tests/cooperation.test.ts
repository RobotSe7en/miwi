import { expect, test } from 'vitest'
import { registerAgents } from '../src/app/agents.ts'
import { apply, replaceEntry } from '../src/app/commands.ts'
import { lane, queueReport } from '../src/app/coordination.ts'
import { leadTools } from '../src/app/lead.ts'
import { participantTools } from '../src/app/participation.ts'
import { standalone } from '../fixtures/agents.ts'
import type { Entry, Snapshot } from '../src/app/public.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'
import { executionLinks, handoffHistory, threadGroups } from '../src/ui/workspace-view.ts'

const people = registerAgents(standalone(), [
  { key: 'agy', name: 'Antigravity', driver: 'acp', executable: '/test/agy' },
  { key: 'codex', name: 'Codex', driver: 'codex', executable: '/test/codex' },
  { key: 'pi', name: 'Pi', driver: 'pi', executable: '/test/pi' },
])
const [lead, worker, reviewer] = people.members.map((m) => m.id) as [string, string, string]
const assignment = (duty?: string) => ({
  type: 'setTeam' as const,
  roomId: 'home',
  leadId: lead,
  team: [{ memberId: lead }, { memberId: worker, duty }],
})
const team = assignment()
const config = apply(people, team, 'config', 0)
type Change = (s: Snapshot) => Snapshot
async function setup(includePeer = false) {
  const definition = assignment()
  if (includePeer) definition.team.push({ memberId: reviewer })
  let state = apply(
    apply(config, definition, 'r', 1),
    { type: 'chat', memberId: lead, roomId: 'home', text: '用户给项目负责人的私有信息' },
    'root',
    1,
  )
  const parent = state.entries[0]!
  parent.status = 'running'
  const load = () => state
  const save = (change: Change) => {
    state = change(state)
  }
  const tools = leadTools(parent, load, async (change) => save(change))
  const id = await tools.delegate({
    memberId: worker,
    text: '核对标题提取',
    criteria: '两个样例都通过',
  })
  const last = () => state.entries.at(-1)!
  const activate = (id: string) => {
    const cur = state.entries.find((e) => e.id === id)!
    const active = { ...cur, status: 'running' as const }
    state = replaceEntry(state, active)
    return participantTools(active, load, save)
  }
  const end = (result: string, status: Entry['status'] = 'done') => {
    const done = { ...last(), result, status }
    state = queueReport(replaceEntry(state, done), done, 9)
    return last()
  }
  return { tools, id, activate, end, load, save, last }
}

test('普通进度可按需读取，只有本次的协作者能读，不能夹带私聊、终端或别的委托', async () => {
  const { tools, activate, load, id, save } = await setup(true)
  const first = activate(id)
  const second = await tools.delegate({ memberId: reviewer, text: '独立查阅的内容' })
  const sibling = activate(second)
  const length = load().entries.length
  await first.publish('已复现 2 个用例')
  expect(load().entries).toHaveLength(length)
  expect(tools.read(id)).toContain('已复现 2 个用例')
  expect(sibling.read(id)).toContain('已复现 2 个用例')
  expect(first.read()).not.toMatch(/私有信息|独立查阅的内容|核对标题提取/)
  save((s) => ({
    ...s,
    entries: [
      ...s.entries,
      {
        ...s.entries[1]!,
        id: 'foreign',
        cooperation: {
          ...s.entries[1]!.cooperation!,
          rootId: 'unrelated',
          workId: 'foreign',
          progress: '别的协作',
        },
      },
    ],
  }))
  expect(first.read('foreign')).not.toContain('别的协作')
  expect(leadActions(first).map((a) => a.name)).toEqual([
    'read_delivery',
    'publish_progress',
    'request_help',
  ])
  await expect(
    leadActions(first)[2]!.run({ question: '让其他人介入', memberId: 'outside' }),
  ).rejects.toThrow()
  save((s) =>
    apply(
      s,
      { ...team, leadId: reviewer, team: [...team.team, { memberId: reviewer }] },
      'replace',
      4,
    ),
  )
  expect(() => first.read()).toThrow()
  await expect(first.requestHelp!('不要送给新的项目负责人')).rejects.toThrow()
})

test('明确求助 → 项目负责人答复 → 原角色续接 → 项目负责人汇总，每次交接可单独打开且不共享私有草稿', async () => {
  const { activate, load, id, end, last } = await setup()
  const work = activate(id)
  const firstLane = lane(last())
  await work.requestHelp!('版本号需要保留吗？')
  await expect(work.requestHelp!('抢占')).rejects.toThrow()
  const help = end('执行成员不应被转发的草稿')
  expect(help).toMatchObject({ memberId: lead, status: 'queued', cooperation: { phase: 'help' } })
  expect(help.text).toContain('版本号需要保留吗？')
  expect(help.text).not.toMatch(/草稿|私有信息/)
  expect(queueReport(load(), load().entries[1]!, 10)).toBe(load())
  await expect(work.publish('迟到')).rejects.toThrow()
  const leadTurn = activate(help.id)
  expect(leadActions(leadTurn).map((a) => a.name)).toEqual([
    'read_delivery',
    'publish_progress',
    'answer_help',
  ])
  await leadTurn.answerHelp!('保留版本号')
  const resume = end('项目负责人的内部记录')
  expect(resume).toMatchObject({
    memberId: worker,
    status: 'queued',
    cooperation: { phase: 'resume' },
  })
  expect(lane(resume)).toBe(firstLane)
  expect(resume.text).toContain('保留版本号')
  expect(resume.text).not.toMatch(/内部记录|私有信息/)
  activate(resume.id)
  const returned = end('交付 title.mjs，已通过')
  expect(returned).toMatchObject({ memberId: lead, status: 'queued', cooperation: { phase: 'return' } })
  for (const visible of ['核对标题提取', '两个样例都通过', '交付 title.mjs', '保留版本号'])
    expect(returned.text).toContain(visible)
  expect(returned.text).not.toMatch(/内部记录|私有信息|草稿|复核/)
  expect(lane(returned)).not.toBe(firstLane)
  end('汇总完毕')
  const entries = load().entries
  expect(entries).toHaveLength(5)
  const links = executionLinks(entries)
  for (let i = 1; i < entries.length; i++)
    expect(links.get(entries[i - 1]!.id)).toEqual([entries[i]])
  expect(handoffHistory(entries).get(entries.at(-1)!.id)).toEqual(entries)
})

test.each(['failed', 'stopped', 'unknown', 'done'] as const)(
  '%s 但无交付内容时，不触发复核或通知其他人',
  async (status) => {
    const t = await setup()
    t.activate(t.id)
    t.end(status === 'done' ? '  ' : '不完整的输出', status)
    expect(t.load().entries).toHaveLength(2)
  },
)

test('旧项目的复核设置不产生额外投递，成员交付直接回到负责人', async () => {
  const t = await setup()
  Object.assign(t.load().rooms[0]!.team![1]!, { reviewerId: reviewer })
  Object.assign(t.last().cooperation!, { reviewerId: reviewer })
  t.activate(t.id)
  const report = t.end('本轮交付')
  expect(report).toMatchObject({ memberId: lead, cooperation: { phase: 'return' } })
  expect(report.text).not.toContain('复核')
  t.end('汇总完成')
  expect(t.load().entries).toHaveLength(3)
})

test('执行中变更职责时，公开说明交付被保留', async () => {
  const t = await setup()
  t.activate(t.id)
  t.save((s) => apply(s, assignment('新职责'), 'change', 2))
  expect(t.end('执行完毕').cooperation).toMatchObject({ held: 'assignment' })
  expect(t.load().entries).toHaveLength(2)
})
test('同一位成员在一次协作重复求助时，仍通知项目负责人但不创建无限自动续接', async () => {
  const t = await setup()
  await t.activate(t.id).requestHelp!('能否保留版本号？')
  const first = t.end('请求澄清')
  await t.activate(first.id).answerHelp!('保留。')
  const resume = t.end('继续')
  await t.activate(resume.id).requestHelp!('还是有相互冲突的约定')
  const second = t.end('仍未解决')
  expect(second.cooperation?.phase).toBe('help')
  expect(t.activate(second.id).answerHelp).toBeUndefined()
  t.end('请用户决策')
  expect(t.load().entries).toHaveLength(5)
})

test('二次阻塞保留已确认的决定，负责人只看到一次交付和按时序排列的答复', async () => {
  const t = await setup()
  await t.activate(t.id).requestHelp!('第一处疑问')
  const first = t.end('未定稿一')
  await t.activate(first.id).answerHelp!('保留标题')
  const resume = t.end('内部推断')
  await t.activate(resume.id).requestHelp!('第二处疑问')
  const second = t.end('未定稿二')
  t.activate(second.id)
  const waiting = t.end('请决定版本')
  t.save((s) =>
    apply(
      s,
      {
        type: 'answerHelp',
        roomId: waiting.roomId,
        entryId: waiting.id,
        version: waiting.version,
        text: '显示完整版本号',
      },
      'user-resume',
      12,
    ),
  )
  expect(t.last().text).toContain('保留标题')
  expect(t.last().text).toContain('显示完整版本号')
  t.activate(t.last().id)
  const summary = t.end('唯一交付')
  expect(summary.memberId).toBe(lead)
  expect(summary.text).toMatch(/项目负责人确认\n保留标题[\s\S]*用户确认\n显示完整版本号/)
  for (const text of ['唯一交付', '保留标题', '显示完整版本号'])
    expect(summary.text.split(text)).toHaveLength(2)
  expect(summary.text).not.toMatch(/疑问|未定稿|内部推断|草稿|请决定版本/)

})

test('进度跨阶段可查且标明实际发布者，切换分工后不复活已失效的委托', async () => {
  const t = await setup()
  const workerTools = t.activate(t.id)
  await workerTools.publish('初步排查')
  await workerTools.publish('已找到两个边界')
  await workerTools.requestHelp!('私下问项目负责人')
  const help = t.end('内部过程')
  const control = t.activate(help.id)
  expect(control.read()).toMatch(/向项目负责人求助.*Codex.*已找到两个边界/)
  expect(control.read()).not.toMatch(/初步排查|私下问项目负责人|内部过程/)
  await control.answerHelp!('允许继续')
  const resume = t.end('已答复')
  const resumed = t.activate(resume.id)
  expect(resumed.read()).toMatch(/继续执行.*已找到两个边界/)
  await resumed.publish('已运行用例')
  const report = t.end('已完成')
  const result = t.activate(report.id).read()
  expect(result).toMatch(/汇总.*Codex.*已运行用例/)
  expect(result).not.toMatch(/已找到两个边界|已求助|允许继续/)
  t.save((s) => apply(s, assignment('新职责'), 'replace', 11))
  t.save((s) => apply(s, team, 'restored', 12))
  expect(t.tools.read(t.id)).toBe('尚未交接')
})

test('项目外的成员不能直接接受委托', async () => {
  const t = await setup()
  await expect(t.tools.delegate({ memberId: reviewer, text: '执行' })).rejects.toThrow(/协作成员/)
  expect(t.load().entries).toHaveLength(2)
})

test('交付给负责人时附带程序实测数据和确认事件，不将进度、求助原文、草稿或工具记录当作证据', async () => {
  const t = await setup()
  const workerTools = t.activate(t.id)
  await workerTools.publish('进度中的临时信息')
  await workerTools.requestHelp!('求助原文')
  const leadTurn = t.end('草稿')
  await t.activate(leadTurn.id).answerHelp!('无效值返回空串')
  const resume = t.end('已答复')
  t.activate(resume.id)
  t.save((state) =>
    replaceEntry(state, {
      ...t.last(),
      recovery: 'SECRET',
      cooperation: {
        ...t.last().cooperation!,
        checks: [
          { passed: 2, failed: 16 },
          { passed: 18, failed: 0 },
        ],
      },
    }),
  )
  const report = t.end('已交付')
  expect(report.text).toMatch(/已求助.*已答复.*已续接/)
  expect(report.text).toContain('无效值返回空串')
  expect(report.text).toMatch(/2 项通过，16 项失败.*18 项通过，0 项失败/)
  expect(report.text).not.toMatch(/SECRET|求助原文|草稿|临时信息/)
})

test('项目负责人无法决定时，用户明确答复一次，可复用提出问题的上下文并直接回传', async () => {
  const t = await setup()
  const original = lane(t.last())
  await t.activate(t.id).requestHelp!('未知用户如何处理？')
  const help = t.end('暂不修改')
  t.activate(help.id)
  const waiting = t.end('需要你确定保留策略')
  const answer = {
    type: 'answerHelp',
    roomId: waiting.roomId,
    entryId: waiting.id,
    version: waiting.version,
    text: '按只读处理',
  } as const
  const previous = t.load()
  const waitingId = (s: Snapshot) => threadGroups(s.rooms, s.entries)[0]!.threads[0]!.needsReply
  expect(waitingId(previous)).toBe(waiting.id)
  t.save((s) => apply(s, answer, 'response', 12))
  expect(waitingId(t.load())).toBeUndefined()
  expect(t.last()).toMatchObject({
    id: 'response',
    status: 'queued',
    memberId: worker,
    originId: help.id,
    cooperation: { phase: 'resume' },
  })
  expect(t.last().text).toContain('用户答复\n按只读处理')
  expect(lane(t.last())).toBe(original)
  expect(() => apply(t.load(), answer, 'duplicate', 13)).toThrow()
  expect(() =>
    apply(t.load(), { ...answer, version: answer.version + 1 }, 'duplicate', 13),
  ).toThrow()
  expect(() => apply(previous, { ...answer, entryId: t.id }, 'out-of-scope', 13)).toThrow()
  const different = apply(previous, assignment('新职责'), 'replace', 11)
  expect(waitingId(different)).toBeUndefined()
  expect(() => apply(different, answer, 'reroute', 12)).toThrow()
  const changed = apply(
    previous,
    {
      type: 'savePersona', version: 0,
      mode: 'edit',
      memberId: worker,
      name: '另一个人',
      instructions: '无关身份',
    },
    'rename',
    11,
  )
  expect(() => apply(changed, answer, 'reroute', 12)).toThrow()
  expect(waitingId(changed)).toBeUndefined()
  expect(changed.entries.at(-1)?.cooperation?.held).toBe('assignment')
  const newReviewer = apply(
    previous,
    {
      type: 'savePersona', version: 0,
      mode: 'edit',
      memberId: reviewer,
      name: '新复核',
      instructions: '不同身份',
    },
    'reviewer',
    11,
  )
  expect(waitingId(newReviewer)).toBe(waiting.id)
  expect(() => apply(newReviewer, answer, 'unrelated', 12)).not.toThrow()
  t.activate(t.last().id)
  const report = t.end('实现完成')
  expect(report.memberId).toBe(lead)
  expect(report.text).toContain('用户确认\n按只读处理')
  expect(report.text).not.toContain('需要你确定保留策略')
})

test('分工变化立即撤回尚未启动的转交，换回原成员不能恢复旧投递', async () => {
  const t = await setup()
  t.activate(t.id)
  const report = t.end('等待同一仓库释放的汇总消息')
  expect(report.status).toBe('queued')
  t.save((s) => apply(s, assignment('新职责'), 'changed', 12))
  expect(t.last()).toMatchObject({
    id: report.id,
    status: 'stopped',
    cooperation: { held: 'assignment' },
  })
  t.save((s) => apply(s, team, 'restored', 13))
  expect(t.last().status).toBe('stopped')
})
test('只保留原成员的其他分工不等于继续授权旧的执行委托', async () => {
  const t = await setup()
  const active = t.activate(t.id)
  t.save((s) => apply(s, assignment('交互设计'), 'change', 12))
  await expect(active.publish('已过期的委托')).rejects.toThrow()
  expect(t.end('结束').cooperation?.held).toBe('assignment')
  expect(t.load().entries).toHaveLength(2)
})

test.each(['failed','stopped'] as const)('汇总 %s 只补发汇总。连续点击和断线重试不重复开发', async status => {
  const t = await setup()
  const report = t.end('实现已交付')
  t.end('', status)
  const replay = (entry: Entry, id: string) =>
    t.save((s) =>
      apply(
        s,
        { type: 'retry', roomId: entry.roomId, entryId: entry.id, version: entry.version },
        id,
        11,
      ),
    )
  replay(report, 'return2')
  expect(() => replay(report, 'duplicate')).toThrow()
  expect(t.last()).toMatchObject({
    status: 'queued',
    memberId: lead,
    text: report.text,
    cooperation: { phase: 'return' },
  })
  expect(t.load().entries.filter((e) => e.memberId === worker)).toHaveLength(1)
  expect(
    handoffHistory(t.load().entries)
      .get('return2')
      ?.map((e) => e.id),
  ).toEqual(['root', t.id, report.id, 'return2'])
  t.end('汇总完成')
  expect(t.load().entries).toHaveLength(4)
})

test('换岗后再恢复名单也不能复活失效的汇总。已委托部分工作时不重复向项目负责人发送整轮请求', async () => {
  const t = await setup()
  const report = t.end('仅原分工可读')
  t.end('', 'failed')
  const retry = (entryId: string) => ({
    type: 'retry' as const,
    roomId: 'home',
    entryId,
    version: 1,
  })
  t.save((s) => apply(s, { ...team, team: [{ memberId: lead }] }, 'remove', 11))
  t.save((s) => apply(s, team, 'restore', 12))
  expect(() => t.save((s) => apply(s, retry(report.id), 'replay', 13))).toThrow()
  t.save((s) => replaceEntry(s, { ...s.entries[0]!, status: 'failed' }))
  expect(() => t.save((s) => apply(s, retry('root'), 'dup', 14))).toThrow(/编辑|已委托/)
})

test('私聊已分工的成员，停止和重发都不会触发正式委托回传', () => {
  const state = apply(config, {
    type: 'chat', roomId: 'home', memberId: worker, direct:true, text:'直接确认',
  }, 'manual', 1)
  const work = state.entries[0]!
  const next = apply(replaceEntry(state, { ...work,status:'stopped' }), {
    type:'retry', roomId:'home',entryId:work.id,version:work.version,
  }, 'again', 2)
  const delivered = {...next.entries[1]!, status:'done' as const,result:'已答复'}
  const end = queueReport(replaceEntry(next, delivered), delivered, 3)
  expect(end.entries.map(e=>e.memberId)).toEqual([worker,worker])
  expect(end.entries.every(e=>!e.reportTo && !e.reportIds)).toBe(true)
})
