import { expect, test } from 'vitest'
import { apply } from '../src/app/commands.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import { commandSchema, parseRequest } from '../src/app/requests.ts'
import {
  assignmentRooms,
  type Command,
  type Member,
  type Snapshot,
  defaultAgentPresets,
  providerConnections,
  providerRoles,
} from '../src/app/public.ts'
import { registerAgents } from '../src/app/agents.ts'
import { connectionLabel, providerGroups } from '../src/ui/providers.ts'
import { memberBrand } from '../src/ui/workspace-view.ts'

const catalog = defaultAgentPresets.map((p) =>
  ['codex', 'agy', 'dsh'].includes(p.key) ? { ...p, executable: '/bin/' + p.key } : p,
)
test('首次手动接入可以同时用于当前助理或项目，不能覆盖后来指定的角色', () => {
  const empty = initialSnapshot()
  const create = {
    type: 'addMember',
    name: '研发角色',
    driver: 'codex',
    executable: '/bin/codex',
    canWrite: false,
  } as const
  const attach = (state: Snapshot, leadFor: string, driver = 'codex') =>
    apply(state, commandSchema.parse({ ...create, leadFor, driver }), 'manual', 1)
  const current = empty.rooms[0]!
  expect(apply(empty, create, 'provider-only', 1).rooms[0]!.leadId).toBe('')
  const assigned = attach(empty, current.id)
  expect(assigned.rooms[0]!.leadId).toBe('manual')
  expect(assigned.members[0]).not.toHaveProperty('leadFor')
  expect(assigned.entries).toHaveLength(0)
  expect(() => attach(empty, current.id, 'pi')).toThrow(/跨项目/)
  expect(() => attach(registerAgents(empty, catalog), current.id)).toThrow(/已指定/)
  expect(() => attach(empty, 'removed')).toThrow(/不存在/)
  const project = apply(empty, { type: 'createRoom', name: '作品' }, 'first', 1)
  expect(attach(project, 'first', 'pi').rooms.map((r) => r.leadId)).toEqual(['', 'manual'])
  expect(empty.members).toHaveLength(0)
})

function setup() {
  let state = registerAgents(initialSnapshot(), catalog)
  const send = (command: Command, id = 'request') =>
    (state = apply(state, commandSchema.parse(command), id, 1))
  const dev = 'installed-codex'
  send(
    {
      type: 'savePersona',
      version: 0,
      memberId: dev,
      mode: 'create',
      name: '评审',
      instructions: '检查细节',
      approval: 'user',
      effort: 'high',
      model: 'm',
    },
    'review',
  )
  send(
    {
      type: 'addMember',
      name: '个人',
      driver: 'codex',
      description: 'Codex',
      canWrite: true,
      home: '/solo',
      executable: '/bin/codex',
    },
    'solo',
  )
  const load = () => state
  const group = () => providerConnections(state.members).find((g) => g[0]?.id === dev)!
  const change = (exe = '/new/codex') => ({
    type: 'configureProvider' as const,
    roles: providerRoles(group()),
    executable: exe,
    home: '/team',
    canWrite: false,
  })
  return { load, group, change, send, dev }
}

test('供应商按编程工具和账号组织，派生角色不重复计数，未发现时可以接入', () => {
  const { load } = setup()
  const groups = providerGroups(load().members, catalog)
  expect(
    groups.find((g) => g.preset.key === 'codex')!.connections.map((c) => c.map((m) => m.name)),
  ).toEqual([['Codex', '评审'], ['个人']])
  expect(groups.find((g) => g.preset.key === 'claude')!.connections).toHaveLength(0)
  expect(
    groups
      .filter((g) => g.preset.driver === 'acp' && g.connections.length)
      .map((g) => g.preset.key)
      .sort(),
  ).toEqual(['agy', 'dsh'])
  expect(memberBrand(load().members.find((m) => m.id === 'installed-dsh')!)).toBe('dsh')
  const all = load().members.concat([{ ...load().members[0]!, id: 'old', archived: true }])
  expect(providerConnections(all).flat()).toHaveLength(all.length - 1)
})
test('相同 ACP 程序的启动参数按顺序区分，空参数归并', () => {
  const member: Member = {
    id: 'one',
    driver: 'acp',
    executable: '/bin/one',
    description: '自定义 ACP',
    canWrite: true,
    name: '一',
  }
  const all = [
    member,
    { ...member, id: 'plain', args: [] },
    { ...member, id: 'two', args: ['x', 'y'] },
    { ...member, id: 'three', args: ['y', 'x'] },
  ]
  expect(providerConnections(all).map((c) => c.length)).toEqual([2, 1, 1])
})
test('编辑接入同步使用它的角色，保留各角色的模型、职责、权限及旧身份，其他账号保持原样', () => {
  const { dev, send, group, change, load } = setup()
  const other = load().members.find((m) => m.id === 'solo')
  const previous = group()
  const cmd = change()
  const next = send(cmd)
  expect(group()).toHaveLength(2)
  expect(group()[0]).toMatchObject({
    id: dev,
    home: '/team',
    executable: '/new/codex',
    canWrite: false,
    persona: { version: 1, originalName: 'Codex' },
  })
  expect(group()[1]).toMatchObject({
    model: 'm',
    persona: { instructions: '检查细节', approval: 'user', effort: 'high', version: 2 },
  })
  expect(previous[0]!.persona).toBeUndefined()
  expect(next.members.find((m) => m.id === 'solo')).toBe(other)
  expect(send(change())).toBe(next)
  expect(() => send(cmd)).toThrow(/更新/)
})
test('有新角色、角色已变更、仍在执行，或会覆盖其他账号时不修改接入', () => {
  const { dev, send, change, load } = setup()
  const cmd = change()
  send(
    {
      type: 'savePersona',
      version: 0,
      memberId: dev,
      mode: 'create',
      instructions: '',
      name: '新角色',
    },
    'fresh',
  )
  expect(() => send(cmd)).toThrow(/更新/)
  expect(() =>
    send({ ...change(), executable: '/bin/codex', home: '/solo', canWrite: true }),
  ).toThrow(/已添加相同的配置/)
  const updated = change()
  send({
    type: 'savePersona',
    version: 1,
    memberId: 'review',
    mode: 'edit',
    instructions: '再复核',
    name: '核验',
  })
  expect(() => send(updated)).toThrow(/更新/)
  send({ type: 'chat', roomId: 'coordinator', memberId: dev, text: '稍等' }, 'busy')
  const original = load()
  expect(() => send(change())).toThrow(/未完成/)
  expect(load()).toBe(original)
})
test('编辑接入沿用路径和凭证校验，不允许不同供应商或权限策略被悄悄替换', () => {
  const { send, change, load } = setup()
  for (const part of [
    { home: 'relative' },
    { executable: 'relative' },
    { args: ['--token=secret'] },
  ])
    expect(() => send({ ...change(), ...part })).toThrow()
  expect(commandSchema.safeParse({ ...change(), driver: 'local' }).success).toBe(false)
  const agy = load().members.find((m) => m.id === 'installed-agy')!
  expect(() =>
    send({
      ...change(),
      roles: providerRoles([agy]),
      args: ['acp'],
      executable: '/different/agent',
    }),
  ).toThrow(/供应商/)
})
test('移除配置需核对使用者，不能移除正在承担助理工作的角色，也不会影响另一账号', () => {
  const { group, send, load } = setup()
  const remove = { type: 'removeProvider' as const, roles: providerRoles(group()) }
  const initial = load()
  expect(() => send(remove)).toThrow(/角色|项目|助理/)
  expect(load()).toBe(initial)
  send({ type: 'setScope', roomId: 'coordinator', leadId: 'solo', projects: [] })
  send(remove)
  const members = load().members
  for (const id of ['installed-codex', 'review'])
    expect(members.find((m) => m.id === id)?.archived).toBe(true)
  expect(members.find((m) => m.id === 'solo')?.archived).toBeFalsy()
  expect(registerAgents(load(), catalog)).toBe(load())
})

test('从供应商和角色库同时编辑同一角色时，旧身份不能覆盖新的批准方式或创建副本', () => {
  const { send, load } = setup()
  const pending = {
    type: 'savePersona',
    mode: 'edit',
    memberId: 'review',
    version: 1,
    name: '评审',
    instructions: '之前的草稿',
    approval: 'user',
  } as const
  send({ ...pending, instructions: '已生效', approval: 'auto_review' })
  for (const command of [
    pending,
    { ...pending, mode: 'create' as const, name: '旧配置副本' },
    { type: 'archive' as const, memberId: 'review', version: 1 },
  ]) {
    expect(() => send(command)).toThrow(/角色已更新/)
  }
  expect(load().members.find((m) => m.id === 'review')?.persona).toMatchObject({
    instructions: '已生效',
    approval: 'auto_review',
  })
})

test('默认账号和手动配置的账号名称可区分，不把角色改名当作更换账号', () => {
  const { load, group, send, dev } = setup()
  expect(connectionLabel(group()[0]!)).toBe('默认账号')
  send({
    type: 'savePersona',
    version: 0,
    memberId: dev,
    mode: 'edit',
    name: '工程师',
    instructions: '开发',
  })
  expect(connectionLabel(group()[0]!)).toBe('默认账号')
  expect(connectionLabel(load().members.find((m) => m.id === 'solo')!)).toBe('个人')
})

test('移除前列出需要调整的项目和助理，同一聊天里兼任多职只列一次', () => {
  const { load, dev } = setup()
  const state = load()
  const project = {kind:'chat' as const,chatVersion:0,authoritySeq:0,
    id: 'p',
    name: '应用',
    leadId: 'solo',
    createdAt: 1,
    team: [{ memberId: dev, reviewerId: 'review' }, { memberId: 'solo' }],
  }
  const rooms = [...state.rooms, project]
  expect(assignmentRooms(rooms, [dev, 'review']).map((r) => r.id)).toEqual(['coordinator', 'p'])
  expect(assignmentRooms(rooms, ['review'])).toEqual([])
  expect(assignmentRooms(rooms, ['retired'])).toEqual([])
})

test('错误请求拒绝投递，桌面和后台验证不回显内部字段或请求内容', () => {
  const command = { type: 'archive', memberId: 'installed-codex', version: 0 }
  const requestId = '00112233-4455-4677-8899-aabbccddeeff'
  expect(parseRequest({ command, requestId })).toEqual({ requestId, command })
  expect(() =>
    parseRequest({ command: { ...command, version: undefined, privateField: 'no' }, requestId }),
  ).toThrow(/^请检查输入内容和接收成员$/)
})
