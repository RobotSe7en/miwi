import { expect, test } from 'vitest'
import { initialSnapshot } from '../src/app/ports.ts'
import { registerAgents } from '../src/app/agents.ts'
import { apply } from '../src/app/commands.ts'
import { askUser } from '../src/core/orchestration.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { finish, interrupted } from '../src/core/turns.ts'

const agents = registerAgents(initialSnapshot(), [
  { key: 'agy', name: 'Antigravity', driver: 'acp', executable: '/test/agy' },
  { key: 'codex', name: 'Codex', driver: 'codex', executable: '/test/codex' },
  { key: 'pi', name: 'Pi', driver: 'pi', executable: '/test/pi' },
])
const [lead, coder] = agents.members.map((m) => m.id) as [string, string, string]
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
  expect(parent.sessionKey).toContain(parent.id)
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
  expect(sent.entries[1]).toMatchObject({ quote: {entryId:'q'}, memberId: coder, text: '按方案实施' })
  expect(() => apply(done, { ...quote, roomId: 'home' }, 'leak', 4)).toThrow()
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

test('自建助理提问后被停止，追问和重试沿用提问前的会话，旧消息不能串入新会话', () => {
  const roomId = 'helper'
  const custom = apply(
    agents,
    { type: 'createCoordinator', leadId: lead, name: '助手', projects: [] },
    roomId,
    1,
  )
  const message = { ...chat, roomId }
  const state = apply(custom, message, 'first', 2)
  const first = { ...state.entries[0]!, status: 'running' as const }
  const asking = askUser({ ...state, entries: [first] }, first, '请确认', 3)
  const done = { ...asking.entries[0]!, status: 'done' as const }
  const stopped = apply(
    { ...asking, entries: [done, asking.entries[1]!] },
    { type: 'stop', roomId, entryId: done.id, version: done.version },
    'stop',
    4,
  )
  const retry = {
    type: 'retry', roomId, entryId: done.id, version: stopped.entries[0]!.version,
  } as const
  expect(apply(stopped, message, 'next', 5).entries.at(-1)?.sessionKey).toBe(first.sessionKey)
  expect(apply(stopped, retry, 'retry', 5).entries.at(-1)?.sessionKey).toBe(first.sessionKey)
  const newer = apply(stopped, { ...message, fresh: true }, 'fresh', 5)
  const latest = newer.entries.at(-1)!
  expect(latest.sessionKey).not.toBe(first.sessionKey)
  latest.status = 'done'
  expect(apply(newer, retry, 'retry', 6).entries.at(-1)?.sessionKey).not.toBe(latest.sessionKey)
})

test('失败的助理会话不能跨手机范围、审批或授权变更，普通聊天仍独立重试', () => {
  const message = { ...chat, roomId: 'coordinator', memberId: coder }
  const state = apply(agents, { type: 'setLead', roomId: message.roomId, memberId: coder }, 'set', 1)
  const sent = apply(state, message, 'first', 2)
  const failed = { ...sent.entries[0]!, status: 'failed' as const }
  const same = { ...sent, entries: [failed] }
  const retry = {
    type: 'retry', roomId: message.roomId, entryId: failed.id, version: failed.version,
  } as const
  expect(apply(same, retry, 'retry', 3).entries.at(-1)?.sessionKey).toBe(failed.sessionKey)
  const phone = apply(same, { ...retry, paired: 'main' }, 'phone', 3)
  expect(phone.entries.at(-1)?.sessionKey).not.toBe(failed.sessionKey)
  const approvals = [{ memberId: coder, version: 0, approval: 'user' }]
  const changed = apply(same, { ...message, approvals }, 'approval', 3)
  expect(changed.entries.at(-1)?.sessionKey).not.toBe(failed.sessionKey)
  for (const previous of [
    { ...failed, authoritySeq: failed.authoritySeq + 1 },
    { ...failed, status: 'unknown' as const },
    { ...failed, status: 'stopping' as const },
    { ...failed, waitingBatchId: 'wait', status: 'done' as const },
  ]) {
    const next = apply({ ...sent, entries: [previous] }, message, 'next', 3)
    expect(next.entries.at(-1)?.sessionKey).not.toBe(failed.sessionKey)
  }
  const old = finish(parent, 3, { error: '中断' })
  const projectState = { ...active, entries: [old] }
  const again = { ...retry, roomId: old.roomId, entryId: old.id, version: old.version }
  expect(apply(projectState, again, 'retry', 4).entries.at(-1)?.sessionKey).not.toBe(old.sessionKey)
  expect(apply(projectState, chat, 'next', 4).entries.at(-1)?.sessionKey).not.toBe(old.sessionKey)
})
