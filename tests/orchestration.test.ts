import { apply } from '../src/app/commands.ts'
import { chatRemoval, deleteChat } from '../src/core/chat-removal.ts'
import { expect, test } from 'vitest'
import {
  blindSealed,
  enqueueBatch,
  latestInBatch,
  retryEntry,
  settleAndWake,
  skipEntry,
  stopTree,
  askUser,
  answerQuestion,
} from '../src/core/orchestration.ts'
import { sessionKeyFor } from '../src/core/sessions.ts'
import { messageEntry } from '../src/core/chat.ts'
import { updateNote } from '../src/core/note.ts'
import { inUse, savePersona } from '../src/core/routing.ts'
import { interrupted } from '../src/core/turns.ts'
import { nextReady } from '../src/core/scheduling.ts'
import type { Entry, Member, Room, Snapshot } from '../src/core/model.ts'

const members: Member[] = ['lead', 'worker', 'third'].map((id) => ({
  id,
  name: id,
  description: '',
  driver: 'codex',
  model: 'gpt-6.3-astra',
  canWrite: true,
}))
const rooms: Room[] = ['a', 'b', 'c'].map((id) => ({
  id,
  name: id,
  leadId: 'lead',
  kind: 'group',
  participants: members.map((m) => m.id),
  chatVersion: 1,
  authoritySeq: 0,
  projectKey: 'a',
  createdAt: 1,
  project: { root: '/work', kind: 'folder' },
}))
const first = {
  ...messageEntry(rooms[0]!, members[0]!, 'caller', 'hi', 1, []),
  status: 'running' as const,
}
const base: Snapshot = { rooms, members, entries: [first], revision: 1 }
function send(
  s: Snapshot,
  who: Entry,
  to = ['worker'],
  room = rooms[0]!,
  blind = false,
  waitForReply = true,
) {
  return enqueueBatch(s, who, room, { to, blind, text: 'work', waitForReply }, 3)
}
function end(s: Snapshot, e: Entry, status: Entry['status'] = 'done') {
  const row = { ...s.entries.find((r) => r.id === e.id)!, status }
  return settleAndWake({ ...s, entries: s.entries.map((r) => (r.id === e.id ? row : r)) }, row, 4)
}
test('同一调用方跨房派发，快速子任务和多跳等待都只唤醒一次', () => {
  let s = send(base, first)
  const child = s.entries[1]!
  s = send(s, s.entries[0]!, ['third'], rooms[1])
  s = end(s, s.entries[2]!)
  s = send(s, child, ['lead'], rooms[2])
  s = end(end(s, first), child)
  expect(s.entries).toHaveLength(4)
  s = end(s, s.entries[3]!)
  const resume = s.entries[4]!
  expect(resume).toMatchObject({
    resumesEntryId: child.id,
    sessionKey: child.sessionKey,
    batchId: first.id,
    slotId: child.id,
    depth: 1,
  })
  expect(inUse(s, 'lead')).toBe(true)
  s = end(s, resume)
  expect(s.entries[5]).toMatchObject({
    resumesEntryId: first.id,
    sessionKey: first.sessionKey,
    depth: 0,
  })
  expect(settleAndWake(s, resume, 8).entries).toHaveLength(6)
  expect(latestInBatch(s.entries, first.id)).toContainEqual(
    expect.objectContaining({ id: resume.id, status: 'done' }),
  )
})
test('快速回复等到调用方完成，撤权或角色变化禁止续接', () => {
  let s = send(base, first)
  s = end(s, s.entries[1]!)
  expect(s.entries).toHaveLength(2)
  expect(end(s, first).entries).toHaveLength(3)
  expect(
    end({ ...s, rooms: rooms.map((r) => ({ ...r, authoritySeq: 1 })) }, first).entries,
  ).toHaveLength(2)
  expect(end({ ...s, members: members.slice(1) }, first).entries).toHaveLength(2)
  expect(
    end(
      {
        ...s,
        members: members.map((m) => ({
          ...m,
          persona: { version: 1, instructions: '', originalName: m.name },
        })),
      },
      first,
    ).entries,
  ).toHaveLength(2)
})
test('允许反向求助，拒绝重复有向边、自等、过深、过长与超额等待', () => {
  let s = send(base, first)
  s = send(s, s.entries[1]!, ['lead'])
  expect(() => send(s, s.entries[2]!)).toThrow()
  expect(() => send(base, first, ['lead'])).toThrow()
  expect(() => send(base, { ...first, depth: 4 })).toThrow()
  const rows = Array.from({ length: 24 }, (_, i) => ({
    ...s.entries[1]!,
    id: String(i),
    slotId: String(i),
  }))
  expect(() => send({ ...s, entries: rows }, first)).toThrow()
  expect(() => send({ ...s, entries: rows.slice(0, 16) }, first)).toThrow()
})
test('盲审失败与停止保持封存，重试新会话同槽位，跳过后唤醒。全员缺席不唤醒', () => {
  let s = send(base, first, ['worker', 'third'], rooms[0], true)
  const [, a, b] = s.entries as [Entry, Entry, Entry]
  expect(a).toMatchObject({ fresh: true, readOnly: true })
  s = end(end(end(s, first), a, 'failed'), b, 'stopped')
  expect(blindSealed(s.entries, a.blindBatchId!)).toBe(true)
  expect(skipEntry(skipEntry(s, s.entries[1]!, 5), s.entries[2]!, 6).entries).toHaveLength(3)
  s = retryEntry(s, s.entries[1]!, 'again', 5)
  const retry = s.entries.at(-1)!
  expect(retry).toMatchObject({
    slotId: a.id,
    blindBatchId: a.blindBatchId,
    parentId: first.id,
    batchId: first.id,
    depth: 1,
  })
  expect(retry.sessionKey).not.toBe(a.sessionKey)
  s = end(s, retry)
  expect(s.entries).toHaveLength(4)
  s = skipEntry(s, s.entries[2]!, 6)
  expect(blindSealed(s.entries, a.blindBatchId!)).toBe(false)
  expect(s.entries[4]?.resumesEntryId).toBe(first.id)
})
test('失败与停止只级联等待树，未知状态保持待核对', () => {
  let s = send(base, first)
  s = send(s, s.entries[0]!, ['third'], rooms[1], false, false)
  expect(end(s, first, 'unknown').entries[1]?.status).toBe('queued')
  expect(end(s, first, 'failed').entries.map((e) => e.status)).toEqual([
    'failed',
    'stopped',
    'queued',
  ])
  expect(stopTree(s, s.entries[0]!, 5).entries.map((e) => e.status)).toEqual([
    'stopping',
    'stopped',
    'queued',
  ])
})
test('向用户提问保留父等待，收到用户回复后只续接提问者', () => {
  let s = send(base, first)
  const child = s.entries[1]!
  s = askUser(s, child, '哪些文件？', 3)
  s = end(end(s, first), child)
  expect(s.entries).toHaveLength(3)
  s = answerQuestion(s, s.entries[2]!, '全部', 4)
  expect(s.entries[3]?.resumesEntryId).toBe(child.id)
  expect(end(s, s.entries[3]!).entries[4]?.resumesEntryId).toBe(first.id)
})
test('会话在运行、等待、换权限、强制 fresh 时隔离，fresh 的完成记录可续接', () => {
  const e = { ...first, status: 'done' as const }
  const next = { ...e, id: 'next' }
  expect(sessionKeyFor(next, [e])).toBe(first.sessionKey)
  for (const prev of [
    first,
    { ...e, waitingBatchId: 'x' },
    { ...e, readOnly: true },
    { ...e, authoritySeq: 2 },
  ])
    expect(sessionKeyFor(next, [prev])).not.toBe(e.sessionKey)
  const fresh = { ...next, fresh: true, sessionKey: sessionKeyFor({ ...next, fresh: true }, [e]) }
  expect(fresh.sessionKey).not.toBe(e.sessionKey)
  expect(sessionKeyFor({ ...next, id: '3' }, [fresh])).toBe(fresh.sessionKey)
})
test('置顶版本与用户红线，禁止空模型和自动路由，继承明确模型和安全审批', () => {
  const s = updateNote(base, rooms[0]!, { baseVersion: 0, body: '目标', locked: '约束' }, 'user', 2)
  expect(() => updateNote(s, s.rooms[0]!, { baseVersion: 0, body: '旧' }, 'lead', 3)).toThrow()
  expect(
    updateNote(s, s.rooms[0]!, { baseVersion: 1, body: '新' }, 'lead', 3).rooms[0]!.note,
  ).toMatchObject({ version: 2, locked: '约束' })
  const profile = { memberId: 'lead', name: '助手', version: 0, instructions: '' }
  for (const model of ['', '  ', 'router', 'auto', 'gpt-6-luna'])
    expect(() => savePersona(s, { ...profile, model }, 'new', 'lead')).toThrow()
  const privileged = {
    ...s,
    members: members.map((m) => ({
      ...m,
      persona: { version: 0, instructions: '', originalName: m.name, approval: 'full_access' },
    })),
  }
  expect(savePersona(privileged, profile, 'new', 'lead').members.at(-1)).toMatchObject({
    model: 'gpt-6.3-astra',
    persona: { createdBy: 'lead', approval: 'user' },
  })
  const expanded = { ...profile, approval: 'full_access' }
  expect(() => savePersona(privileged, expanded, 'new', 'lead')).toThrow()
  expect(() => savePersona(privileged, expanded, 'new', 'lead', 'turbo')).toThrow()
})
test('只读保护由宿主能力决定，未保护的 ACP 占用目录且崩溃待核对', () => {
  const other = {
    ...first,
    id: 'other',
    memberId: 'worker',
    readOnly: true,
    status: 'queued' as const,
  }
  const agents = members.map((m) => (m.id === 'worker' ? { ...m, driver: 'acp' as const } : m))
  const held = { ...first, readOnly: true }
  expect(nextReady([held, other], agents, ['codex'])).toBeUndefined()
  expect(nextReady([held, other], agents, ['codex', 'acp'])).toBe(other)
  expect(interrupted(held, 5, members[0], ['codex']).status).toBe('stopped')
  expect(interrupted({ ...other, status: 'running' }, 5, agents[1], ['codex']).status).toBe(
    'unknown',
  )
})
test('运行中的成员跳过后必须等到原进程退出才可解除盲审封存和唤醒', () => {
  let s = end(send(base, first, ['worker', 'third'], rooms[0], true), first)
  const a = s.entries[1]!
  a.status = 'running'
  s = skipEntry(s, a, 5)
  s = end(s, s.entries[2]!)
  expect(blindSealed(s.entries, a.blindBatchId!)).toBe(true)
  expect(s.entries).toHaveLength(3)
  expect(end(s, a, 'stopped').entries[3]?.resumesEntryId).toBe(first.id)
})

test('跨设备重试不能将原聊天权限扩大到项目单聊', () => {
  const stopped = { ...first, paired: 'main' as const, status: 'failed' as const }
  const s = retryEntry({ ...base, entries: [stopped] }, stopped, 'another', 3, 'all')
  expect(s.entries[1]?.paired).toBe('main')
})
test('等待父回合已结束时，旧问题不能再次跳过或重试', () => {
  const s = askUser(base, first, '继续吗？', 2)
  expect(() => skipEntry(s, s.entries[1]!, 3)).toThrow()
  const cancelled = stopTree(s, s.entries[0]!, 4)
  expect(() => retryEntry(cancelled, cancelled.entries[1]!, 'retry', 5)).toThrow()
})
test('重试消耗同一条协作链的预算', () => {
  let s = end(base, first, 'failed')
  for (let i = 0; i < 24; i++) {
    const next = retryEntry(s, s.entries.at(-1)!, String(i), 2)
    s = end(next, next.entries.at(-1)!, 'failed')
  }
  expect(() => retryEntry(s, s.entries.at(-1)!, 'more', 2)).toThrow(/上限/)
})

test.each([
  ['codex', 'full_access', 'user'],
  ['claude', 'bypassPermissions', 'default'],
  ['copilot', 'allow-all', 'manual'],
  ['agy', 'turbo', 'default'],
  ['grok', 'bypassPermissions', 'default'],
  ['acp', 'full-access', undefined],
] as const)('自动创建的 %s 角色不继承高权限', (provider, approval, safe) => {
  const agent: Member = {
    ...members[0]!,
    driver: provider === 'agy' || provider === 'grok' ? 'acp' : provider,
    executable: provider,
    args: provider === 'agy' ? ['acp'] : ['agent', 'stdio'],
    persona: { instructions: '', version: 1, originalName: 'lead', approval },
  }
  const clone = () =>
    savePersona(
      { ...base, members: [agent] },
      { name: '新角色', memberId: agent.id, instructions: '审核', version: 1 },
      'clone',
      'owner',
    )
  if (!safe) expect(clone).toThrow()
  else expect(clone().members[1]?.persona).toMatchObject({ approval: safe, createdBy: 'owner' })
})

test('跨房答复在续接排队期间不能删除，交付完成后可以删除', () => {
  let s = send(base, first, ['worker'], rooms[1])
  s = end(end(s, first), s.entries[1]!)
  expect(s.entries[2]?.resumesEntryId).toBe(first.id)
  const room = rooms[1]!
  const remove = () => deleteChat(s, room, chatRemoval(room, s.entries), 6)
  expect(() => remove()).toThrow(/等待/)
  s = end(s, s.entries[2]!)
  expect(remove().rooms.some((r) => r.id === room.id)).toBe(false)
})

test('同一条链预留内外两次续接，拒绝挤掉汇总的最后一次派发', () => {
  let s = send(base, first)
  s = end(s, first)
  const worker = s.entries[1]!
  for (let i = 0; i < 20; i++) s = send(s, worker, ['third'], rooms[1], false, false)
  s = send(s, worker, ['third'])
  const current = s.entries[1]!
  expect(() => send(s, current, ['third'], rooms[2], false, false)).toThrow(/步数/)
  expect(() => send(s, current, ['third'], rooms[2])).toThrow(/步数/)
  expect(() => askUser(s, current, '继续吗？', 5)).toThrow(/步数/)
  s = end(end(s, current), s.entries.at(-1)!)
  s = end(s, s.entries.at(-1)!)
  expect(s.entries.at(-1)).toMatchObject({ resumesEntryId: first.id, status: 'queued' })
  expect(s.entries.length - 1).toBe(24)
})
test('重试也不能占用已承诺的上游续接名额', () => {
  let s = send(base, first)
  const child = s.entries[1]!
  for (let i = 0; i < 22; i++) s = send(s, s.entries[0]!, ['third'], rooms[1], false, false)
  s = end(end(s, first), child, 'failed')
  expect(() => retryEntry(s, s.entries[1]!, 'retry', 6)).toThrow(/步数/)
})

test('核对原生任务完成但未保存答复时，不把空槽位当作成功唤醒', () => {
  let state = end(send(base, first), first)
  const child = { ...state.entries[1]!, status: 'unknown' as const }
  state = { ...state, entries: [state.entries[0]!, child] }
  const reconcile = {
    type: 'reconcile' as const,
    roomId: child.roomId,
    entryId: child.id,
    version: child.version,
  }
  const facts = { finished: true, active: false, recovery: '任务已完成，原进程已退出' }
  const result = apply(state, reconcile, 'verify', 8, undefined, facts)
  expect(result.entries).toHaveLength(2)
  expect(result.entries[1]).toMatchObject({
    status: 'stopped',
    recovery: expect.stringContaining('答复'),
  })
  const next = apply(
    { ...state, entries: [state.entries[0]!, { ...child, result: '已保存的答复' }] },
    reconcile,
    'verify',
    8,
    undefined,
    facts,
  )
  expect(next.entries[2]?.resumesEntryId).toBe(first.id)
})
test('停止上游保留待核对状态，同时撤销其下游等待，之后核对不会重新派发', () => {
  let state = send(base, first)
  const child = state.entries[1]!
  state = send(state, child, ['third'])
  state = end(end(state, first), child, 'unknown')
  state = stopTree(state, state.entries[0]!, 6)
  expect(state.entries[1]?.status).toBe('unknown')
  expect(state.entries[2]?.status).toBe('stopped')
  expect(state.entries[1]?.waitingBatchId).toBeUndefined()
})
test('手机答复触发权限收窄，即使中途有另一条手机消息也不能复用它的会话', () => {
  const parent = { ...first, status: 'done' as const, waitingBatchId: first.id }
  const other = {
    ...first,
    status: 'done' as const,
    id: 'other',
    paired: 'main' as const,
    sessionKey: 'mobile',
  }
  const resume = { ...other, id: 'resume', resumesEntryId: first.id }
  expect(sessionKeyFor(resume, [parent, other])).toBe('a_lead_resume')
})
