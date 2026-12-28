import { expect, test, vi } from 'vitest'
import { initialSnapshot } from '../src/app/ports.ts'
import { registerAgents } from '../src/app/agents.ts'
import { apply } from '../src/app/commands.ts'
import { leadTools } from '../src/app/lead.ts'
import { lane, queueReport } from '../src/app/coordination.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { finish, interrupted } from '../src/core/turns.ts'
import type { Snapshot } from '../src/app/public.ts'

const agents = registerAgents(initialSnapshot(), [
  { key: 'agy', name: 'Antigravity', driver: 'acp', executable: '/test/agy' },
  { key: 'codex', name: 'Codex', driver: 'codex', executable: '/test/codex' },
  { key: 'pi', name: 'Pi', driver: 'pi', executable: '/test/pi' },
])
const [lead, coder, other] = agents.members.map((m) => m.id) as [string, string, string]
const project = { root: '/code', head: 'base', branch: 'main', dirty: false }
const room = apply(agents, { type: 'createRoom', name: 'editor', leadId: lead }, 'room', 1, project)
const chat = { type: 'chat', roomId: 'room', memberId: lead, text: '先设计' } as const
const started = apply(room, chat, 'q', 2)
const parent = { ...started.entries[0]!, status: 'running' as const }
const active = { ...started, entries: [parent] }

test('原生会话沿用同一个成员的上下文，按目录串行执行，崩溃不重发', () => {
  expect(parent).toMatchObject({ project, status: 'running' })
  const next = apply(active, { ...chat, memberId: coder }, 'direct', 3)
  expect(nextReady(next.entries)).toBeUndefined()
  expect(interrupted(parent, 4).status).toBe('unknown')
  expect(finish(parent, 4, { result: 'OK' }).status).toBe('done')
  expect(lane({ ...parent, direct: true })).toBe(lane(parent))
})

test('只允许引用同项目、指定版本的已完成答复，禁止串项目或带入未完成文本', () => {
  const quote = {
    ...chat,
    memberId: coder,
    text: '按方案实施',
    quote: { entryId: 'q', version:2, part:'result' as const, text:'方案' },
  }
  expect(() => apply(active, quote, 'implementation', 3)).toThrow()
  const done = { ...active, entries: [finish(parent, 3, { result: '方案正文' })] }
  expect(() =>
    apply({ ...done, entries: [{ ...done.entries[0]!, result: '  \n ' }] }, quote, 'empty', 4),
  ).toThrow()
  const sent = apply(done, quote, 'implementation', 4)
  expect(sent.entries[1]).toMatchObject({ originId: 'q', memberId: coder, text: '按方案实施' })
  expect(() => apply(done, { ...quote, roomId: 'home' }, 'leak', 4)).toThrow()
})

test('只向项目配置的协作成员交接，执行结果自动回到主会话', async () => {
  let state: Snapshot = apply(
    room,
    {
      type: 'setTeam',
      roomId: 'room',
      leadId: lead,
      team: [{ memberId: lead }, { memberId: coder }],
    },
    'team',
    3,
  )
  state = apply(state, chat, 'q', 4)
  const parent = state.entries[0]!
  parent.status = 'running'
  const save = vi.fn(async (change: (s: Snapshot) => Snapshot) => {
    state = change(state)
  })
  const tools = leadTools(parent, () => state, save)
  await expect(tools.delegate({ text: '无关', memberId: other })).rejects.toThrow()
  const id = await tools.delegate({ text: '完成导出', memberId: coder })
  const worker = state.entries.at(-1)!
  expect(worker).toMatchObject({
    status: 'queued',
    memberId: coder,
    reportTo: lead,
    originId: 'q',
    id,
  })
  const done = finish({ ...worker, status: 'running' }, 5, { result: '修改完成' })
  const reported = queueReport({ ...state, entries: [parent, done] }, done, 6)
  expect(reported.entries.at(-1)).toMatchObject({
    memberId: lead,
    status: 'queued',
    originId: id,
  })
  expect(reported.entries.at(-1)?.text).toContain('修改完成')
  expect(reported.entries.at(-1)?.reportTo).toBeUndefined()
})

test('单人点名由负责人原样交接，不触发项目委托的复核和回传', () => {
  const sent = apply(room, { ...chat, text:'@Codex 处理', mentions:[{memberId:coder,version:0}] }, 'work', 3)
  const root = sent.entries[0]!
  expect(root).toMatchObject({role:'arrange',memberId:lead})
  const routed = finish({...root,status:'running'},4,{result:'',plan:{mode:'forward',workspace:true}})
  const next=queueReport({...sent,entries:[routed]},routed,4)
  const work=next.entries[1]!
  expect(work.memberId).toBe(coder)
  expect(work.reportTo).toBeUndefined()
  const done = finish({ ...work,status:'running' },5,{result:'实施结果'})
  expect(queueReport({...next,entries:[routed,done]},done,6).entries).toEqual([routed,done])
})

test('同仓库新聊天沿用已配置的协作成员，不会把配置带到别的仓库', () => {
  const withTeam = apply(
    room,
    {
      type: 'setTeam',
      roomId: 'room',
      leadId: lead,
      team: [{ memberId: lead }, { memberId: coder }],
    },
    'setup',
    2,
  )
  const create = { type: 'createRoom', name: 'access', fromRoomId: 'room' } as const
  expect(apply(withTeam, create, 'next', 3, project).rooms.at(-1)).toMatchObject({
    leadId: lead,
    team: [{ memberId: lead }, { memberId: coder }],
  })
  expect(() => apply(withTeam, create, 'next', 3, { ...project, root: '/other' })).toThrow()
})

test('手工添加的 Ollama 也能在同一时间线回复，但不会被当成可操作仓库的程序', () => {
  const state = apply(
    room,
    { type: 'addMember', driver: 'local', name: '文本', model: 'offline', canWrite: true },
    'local',
    0,
  )
  const row = apply(state, { ...chat, memberId: 'local' }, 'ask', 4).entries.at(-1)
  expect(row?.status).toBe('queued')
  expect(row?.project).toBeUndefined()
})
