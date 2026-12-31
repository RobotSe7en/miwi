import { approvalProvider, type ApprovalOption } from './approval.ts'
import type { Member, Snapshot } from './model.ts'
import { concreteModel, inUse, recipient } from './routing.ts'

export interface ModelOption {
  id: string
  label: string
  efforts: string[]
  preferred?: string
}
export interface ModelCatalog {
  approvals?: ApprovalOption[]
  approvalCurrent?: string
  current?: string
  models: ModelOption[]
  efforts?: string[]
}

export function selectRoleModel(
  base: Member,
  choice: { model?: string; effort?: string; approval?: string },
  catalog: ModelCatalog,
  create: boolean,
) {
  if (choice.approval && !catalog.approvals?.some((a) => a.id === choice.approval)) return
  const needsCurrent = create && !choice.model && !base.model
  const model = needsCurrent ? catalog.current : choice.model ?? base.model
  if (create && !model) return
  if (model && !concreteModel(model)) return
  if (!needsCurrent && !choice.model && !choice.effort) return { model }
  const levels =
    !needsCurrent && !choice.model && !catalog.models.length
      ? catalog.efforts
      : catalog.models.find((m) => m.id === (model ?? catalog.current))?.efforts
  const effort = choice.effort ?? base.persona?.effort
  if (levels && (!effort || levels.includes(effort))) return { model }
}

type Connection = Pick<Member, 'driver' | 'executable' | 'args' | 'home' | 'canWrite'>
type Reference = { memberId: string; version: number }

export function checkConnection(fields: Connection) {
  if (fields.driver === 'local') {
    if (fields.executable || fields.home || fields.args?.length)
      throw Error('本机模型不需要启动程序')
    return
  }
  if (!fields.executable?.startsWith('/')) throw Error('请选择本机程序的绝对路径')
  if (fields.home && !fields.home.startsWith('/')) throw Error('配置目录需使用绝对路径')
  if (fields.args?.length && fields.driver !== 'acp') throw Error('只有 ACP 程序可自定义启动参数')
  if (
    fields.args?.some((arg) =>
      /^(?:--?(?:api[-_]?key|token|password|secret)(?:=|$)|sk-)/i.test(arg),
    )
  )
    throw Error('请通过官方程序登录，不要在参数中填写密钥')
}

// A connection consists of the native program, the account it starts with
// and the directory grant. Names, models and prompts belong to the role.
export function sameConnection(a: Connection, b: Connection) {
  const first = a.args ?? [],
    second = b.args ?? []
  return (
    a.driver === b.driver &&
    a.executable === b.executable &&
    a.home === b.home &&
    a.canWrite === b.canWrite &&
    first.length === second.length &&
    first.every((arg, i) => arg === second[i])
  )
}

export function providerConnections(members: Member[]) {
  const connections: Member[][] = []
  for (const member of members) {
    if (member.archived) continue
    const group = connections.find((items) => sameConnection(member, items[0]!))
    if (group) group.push(member)
    else connections.push([member])
  }
  return connections
}

export function providerRoles(members: Member[]): Reference[] {
  return members.map((m) => ({ memberId: m.id, version: m.persona?.version ?? 0 }))
}

// Never apply changes to a new or edited role that wasn't on the confirmation screen.
export function confirmedConnection(state: Snapshot, refs: Reference[]) {
  const source = refs[0] && recipient(state.members, refs[0].memberId)
  if (!source) throw Error('请选择接入')
  const group = state.members.filter((m) => !m.archived && sameConnection(m, source))
  const versions = new Map(refs.map((r) => [r.memberId, r.version]))
  if (
    group.length !== refs.length ||
    group.some((m) => versions.get(m.id) !== (m.persona?.version ?? 0))
  )
    throw Error('关联角色已更新，请返回供应商确认')
  return group
}

export function configureProvider(
  state: Snapshot,
  group: Member[],
  { executable, home, args, canWrite }: Omit<Connection, 'driver'>,
): Snapshot {
  const source = group[0]!
  const fields = { driver: source.driver, executable, home, args, canWrite }
  if (source.driver === 'local') throw Error('请在角色库设置本机模型')
  checkConnection(fields)
  if (sameConnection(source, fields)) return state
  if (approvalProvider(source) !== approvalProvider(fields))
    throw Error('不能更换供应商类型，请重新接入对应的程序')
  if (state.members.some((m) => !m.archived && sameConnection(m, fields)))
    throw Error('已添加相同的配置，可直接新建角色')
  for (const m of group)
    if (inUse(state, m.id)) throw Error(m.name + ' 还有未完成的消息，请在结束后修改供应商')
  const affected = new Set(group)
  return {
    ...state,
    members: state.members.map((member) => {
      if (!affected.has(member)) return member
      const persona = member.persona ?? { instructions: '', originalName: member.name, version: 0 }
      return { ...member, ...fields, persona: { ...persona, version: persona.version + 1 } }
    }),
  }
}
