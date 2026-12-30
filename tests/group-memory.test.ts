import { expect, test } from 'vitest'
import { apply } from '../src/app/commands.ts'
import { refreshOwner } from '../src/core/chat.ts'
import { groupMaterials } from '../src/core/group-memory.ts'
import type { Snapshot } from '../src/core/model.ts'
import { update } from '../src/core/turns.ts'

function project(): Snapshot {
  return {
    revision: 0,
    rooms: [{ id: 'room', name: '项目', leadId: 'owner', createdAt: 0 }],
    members: ['owner', 'A', 'B'].map((id) => ({
      id,
      name: id,
      driver: 'codex',
      description: id,
      canWrite: false,
    })),
    entries: [],
  }
}

const chat = { type: 'chat', roomId: 'room', memberId: 'owner' } as const

function decide(state: Snapshot) {
  const next = apply(state, { ...chat, text: '按青瓷方案' }, 'decision', 1)
  next.entries[next.entries.length - 1] = update(next.entries.at(-1)!, 2, 'done', {
    result: '已定案',
  })
  return next
}

function mention(state: Snapshot, memberId: string) {
  const at = 2 * state.entries.length + 2
  return apply(
    state,
    {
      ...chat,
      text: '@' + memberId,
      mentions: [{ memberId, version: 0 }],
    },
    'ask-' + at,
    at,
  )
}

function materials(state: Snapshot) {
  return groupMaterials(state.entries.at(-1)!, state).map((m) => m.text)
}

test('项目单聊定案后点名 A，再加 B 仍保留原话、答复及群内点名', () => {
  const first = mention(decide(project()), 'A')
  expect(first.entries[0]!.post).toMatchObject({ groupVersion: 0, authority: 0 })
  expect(materials(first)).toEqual(['按青瓷方案', '已定案'])
  first.entries[1] = update(first.entries[1]!, 5, 'done')
  expect(materials(mention(first, 'B'))).toEqual(['按青瓷方案', '已定案', '@A'])
})

test('换负责人再换回，即使期间无人发言也不恢复原单聊', () => {
  const first = mention(decide(project()), 'A')
  const change = { type: 'setLead' as const, roomId: 'room' }
  const other = apply(first, { ...change, memberId: 'A' }, 'swap', 5)
  const back = apply(other, { ...change, memberId: 'owner' }, 'back', 6)
  expect(materials(mention(back, 'A'))).toEqual([])
})

test('刷新负责人即使角色版本未变也截断单聊，新群消息仍可用', () => {
  const refreshed = refreshOwner(mention(decide(project()), 'A'), 'owner')
  const next = apply(refreshed, { ...chat, text: '新群决定' }, 'new', 5)
  next.entries[2] = update(next.entries[2]!, 6, 'done')
  expect(materials(mention(next, 'A'))).toEqual(['新群决定'])
})

test('增配项目成员即使原授权仍有效，也不能跨权限序号承接单聊', () => {
  const first = mention(decide(project()), 'A')
  const changed = apply(
    first,
    {
      type: 'setTeam',
      roomId: 'room',
      leadId: 'owner',
      team: [{ memberId: 'owner' }, { memberId: 'B' }],
    },
    'team',
    5,
  )
  expect.soft(materials(changed)).toEqual([])
  expect(materials(mention(changed, 'A'))).toEqual([])
})

test('移除项目成员使原授权失效，即使权限序号未变也不承接单聊', () => {
  const team = { type: 'setTeam' as const, roomId: 'room', leadId: 'owner' }
  const state = apply(
    project(),
    {
      ...team,
      team: [{ memberId: 'owner' }, { memberId: 'B' }],
    },
    'add',
    0,
  )
  const first = mention(decide(state), 'A')
  const changed = apply(first, { ...team, team: [{ memberId: 'owner' }] }, 'remove', 5)
  expect(changed.rooms[0]!.authority?.seq).toBe(first.rooms[0]!.authority?.seq)
  expect(materials(mention(changed, 'A'))).toEqual([])
})

test('侧栏私聊和配对设备消息均不能混入普通交接', () => {
  const contact = apply(project(), { ...chat, text: '私聊', contact: true }, 'private', 1)
  const next = apply(contact, { ...chat, text: '配对', paired: true }, 'paired', 2)
  next.entries = next.entries.map((row) => update(row, 3, 'done', { result: '仅限原会话' }))
  expect(materials(mention(next, 'A'))).toEqual([])
})

test('已有聊天版本及权限时只承接绑定本次升群的单聊，继续加人不改变基线', () => {
  const state = project()
  state.rooms[0]!.chat = { memberId: 'owner', version: 4 }
  state.rooms[0]!.authority = { seq: 3, lead: 1 }
  const first = mention(decide(state), 'A')
  expect(first.entries[0]!.post).toMatchObject({ groupVersion: 4, authority: 3 })
  expect(first.rooms[0]!.chat?.joined?.owner).toBe(5)
  expect(materials(first)).toEqual(['按青瓷方案', '已定案'])
  expect(materials(mention(first, 'B'))).toEqual(['按青瓷方案', '已定案'])
  expect(materials(mention(refreshOwner(first, 'owner'), 'A'))).toEqual([])
})

test('讨论续接首稿，不复用单发或普通转交会话', async () => {
  const { actorSession } = await import('../src/core/group-memory.ts')
  const s = mention(project(), 'A')
  const room = s.rooms[0]!,
    member = s.members[1]!
  const first = {
    ...s.entries[0]!,
    id: 'one',
    memberId: member.id,
    role: 'opinion' as const,
    status: 'done' as const,
  }
  const separate = { ...first, id: 'two', role: 'individual' as const }
  const next = { ...first, id: 'three' }
  expect(actorSession(separate, room, member, [first])?.append).toBe(false)
  expect(
    actorSession(
      {
        ...separate,
        role: undefined,
        post: { ...first.post!, sender: { entryId: 'one', memberId: 'owner', name: '主持' } },
      },
      room,
      member,
      [first],
    )?.append,
  ).toBe(false)
  for (const role of ['opinion', 'respond'] as const)
    expect(actorSession({ ...next, role }, room, member, [first, separate])?.previous).toBe(first)
})

test('首轮交接明确列出 sources 可选的数字，消息板 R1 和群消息 M1 不能当成资料编号', async () => {
  const { arrangementPrompt, readPlan } = await import('../src/app/handoff.ts')
  const state = mention(project(), 'A')
  const row = state.entries.at(-1)!
  const prompt = arrangementPrompt(row, state, undefined, '消息板 v1\nR1 用户要求 库存范围')
  expect(prompt).toContain('本轮没有可引用的历史资料，sources 必须填 []')
  const raw = { mode: 'forward', workspace: false, sources: ['R1'] }
  expect(readPlan(row, state, JSON.stringify(raw))).toBeUndefined()
  const prior = apply(decide(project()), {
    ...chat, text: '一起讨论', mentions: ['A', 'B'].map(memberId => ({memberId, version: 0})),
  }, 'multi', 4)
  const multi = prior.entries.at(-1)!
  expect(arrangementPrompt(multi, prior)).toContain('sources 只能从这些数字中选择 [1]')
  expect(readPlan(multi, prior, JSON.stringify({ ...raw, mode: 'discuss', sources: [2] }))).toBeUndefined()
})
