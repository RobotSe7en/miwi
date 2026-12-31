import { z } from 'zod'
import type { Entry, Room, Snapshot, Member } from '../core/model.ts'
import { authorizedProject, canRead, roleEditProblem } from '../core/project-history.ts'
import { projectName, threadTopic } from '../core/labels.ts'
import { isCoordinator } from '../core/rooms.ts'
import { participants, teamFor, teamIds, changeTeam } from '../core/team.ts'
import { configureChat, renameChat } from '../core/chat.ts'
import { newProjectChat } from '../core/projects.ts'
import { checkMemberName, concreteModel, recipient, savePersona } from '../core/routing.ts'
import {
  approvalLabel,
  approvalProvider,
  expandedAccess,
  roleApproval,
  validApproval,
} from '../core/approval.ts'
import { selectRoleModel, type ModelCatalog } from '../core/providers.ts'
import { askUser, enqueueBatch, validActor, visibleHistory } from '../core/orchestration.ts'
import { updateNote } from '../core/note.ts'
import { approval, modelName } from './requests.ts'
import { providerKey } from './public.ts'
import { page } from './page.ts'
import { ToolInputError, type Harness, type WimTools } from './ports.ts'

const id = z.string().trim().min(1).max(100)
const ids = z
  .array(id)
  .min(1)
  .max(64)
  .refine((items) => new Set(items).size === items.length)
const index = z.int().nonnegative()
const chatId = id.optional()
const text = z.string().trim().min(1).max(120000)
const title = z
  .string()
  .trim()
  .min(1)
  .max(70)
  .regex(/^[^\r\n]+$/)
const role = z.string().trim().min(1).max(56)
const instructions = z.string().trim().min(1).max(6000)
const effort = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.-]{0,32}$/)
const fields = {
  name: role.optional(),
  instructions: instructions.optional(),
  model: modelName.optional(),
  effort: effort.optional(),
}
const schemas = {
  list_chats: z.strictObject({
    project: z.string().trim().min(1).optional(),
    offset: index.optional(),
  }),
  read_chat: z.strictObject({
    chatId,
    query: z.string().trim().min(1).optional(),
    from: id.optional(),
    cursor: index.optional(),
    limit: z.int().min(1).max(20).optional(),
    entryId: id.optional(),
    offset: index.optional(),
  }),
  manage_chat: z
    .strictObject({
      action: z.enum(['create', 'update']),
      projectChatId: chatId,
      chatId,
      title: title.optional(),
      memberIds: ids.optional(),
      note: z.string().max(8000).optional(),
      expectedVersion: index.optional(),
    })
    .refine((a) =>
      a.action === 'create'
        ? !!a.title && !!a.memberIds && !a.chatId && a.expectedVersion === undefined
        : !!a.chatId &&
          a.expectedVersion !== undefined &&
          !!(a.title || a.memberIds) &&
          !a.projectChatId &&
          a.note === undefined,
    ),
  send_message: z.strictObject({
    chatId,
    to: ids,
    text,
    blind: z.boolean().optional(),
    fresh: z.boolean().optional(),
    allowWrite: z.boolean().optional(),
    waitForReply: z.boolean().optional(),
  }),
  ask_user: z.strictObject({ question: text.max(4000) }),
  update_note: z.strictObject({ chatId, baseVersion: index, body: z.string().max(8000) }),
  list_members: z.strictObject({ chatId }),
  manage_member: z
    .strictObject({
      action: z.enum([
        'role_options',
        'create_role',
        'update_role',
        'add_to_project',
        'remove_from_project',
      ]),
      baseMemberId: id.optional(),
      memberId: id.optional(),
      ...fields,
      approval: approval.optional(),
      expectedVersion: index.optional(),
      chatId,
      duty: role.optional(),
    })
    .refine((a) => {
      const hasProfile = !!(a.name || a.instructions || a.model || a.approval) || a.effort !== undefined
      if (a.action === 'role_options' || a.action === 'create_role') {
        if (!a.baseMemberId || a.memberId || a.chatId || a.duty || a.expectedVersion !== undefined)
          return false
        return a.action === 'create_role' ? !!a.name && !!a.instructions : !hasProfile
      }
      if (!a.memberId || a.baseMemberId) return false
      if (a.action === 'update_role')
        return !a.chatId && !a.duty && a.expectedVersion !== undefined && hasProfile
      return !hasProfile && a.expectedVersion === undefined
    }),
}
type Name = keyof typeof schemas
const help: Record<Name, string> = {
  list_chats: '列出可见聊天、参与者、版本与待答问题，支持 project 和 offset。',
  read_chat:
    '按需查阅当前或指定聊天与置顶笔记，用 query、from、cursor 分页。指定 entryId 和 offset 阅读原文。',
  manage_chat:
    'create 用 title 和 memberIds 创建单聊或包含负责人的群聊。助理须指定 projectChatId。update 需 chatId 和 expectedVersion。',
  send_message:
    '向 to 指定的成员发消息。默认只读。blind 独立评审，fresh 新会话，waitForReply 后结束本轮等待自动续接。',
  ask_user: '向用户提问并结束本轮，收到答案后自动续接。',
  update_note: '用 baseVersion 和完整 body 更新本聊天或获授权项目的置顶笔记，保留用户红线。',
  list_members: '查看连接、角色、供应商、审批方式、项目团队和聊天成员的编号与版本。',
  manage_member:
    '从 list_members 的 baseConnections 选择供应商账号，用 memberId 作为 baseMemberId。' +
    'role_options 用 baseMemberId 查询模型、思考强度和审批选项。' +
    '助理或负责人用 create_role、baseMemberId、name、instructions 创建独立角色，无需项目授权，不传 chatId。' +
    '可选 model、effort、approval。省略模型时沿用已保存模型或目录中的 current。扩大权限需用户确认。' +
    '助理更新独立角色无需项目授权。update_role 用 memberId、列表中的版本 expectedVersion 和要改的字段，不传 chatId。' +
    '只改思考强度时只传 effort，空字符串恢复默认。add_to_project 或 remove_from_project 用 memberId 调整项目分工。',
}
export const definitions = (Object.keys(schemas) as Name[]).map((name) => ({
  name,
  description: help[name],
  input: schemas[name],
}))
function deny(message = '本轮没有此操作的权限'): never {
  throw new ToolInputError(message)
}

function context(state: Snapshot, entryId: string) {
  const caller = state.entries.find((e) => e.id === entryId)
  if (!caller || caller.status !== 'running' || !validActor(state, caller))
    return deny('本轮已结束或权限已变更')
  const origin = state.rooms.find((r) => r.id === caller.roomId)!
  const lead = caller.memberId === origin.leadId && !caller.blindBatchId && !caller.paired
  function target(id = origin.id) {
    const room = state.rooms.find((r) => r.id === id)
    if (!room || !canRead(state, origin, caller!, room)) return deny()
    return room
  }
  function manage(id?: string) {
    const room = target(id)
    if (!lead || !authorizedProject(state, origin, room)) return deny()
    return room
  }
  return { caller, origin, lead, target, manage }
}

function readChat(
  state: Snapshot,
  caller: Entry,
  room: Room,
  input: z.infer<typeof schemas.read_chat>,
) {
  const { entryId, query, from, cursor = 0, limit = 20, offset } = input
  const rows = visibleHistory(state.entries, caller).filter((e) => e.roomId === room.id)
  const note = room.note ?? { version: 0, body: '', locked: '' }
  function content(e: Entry) {
    const incoming = e.sender?.memberId ?? 'user'
    const author = e.waitingUser === false ? 'user' : e.memberId
    const text = !e.resumesEntryId && (!from || from === incoming) ? e.text : ''
    const reply = e.status === 'done' && (!from || from === author) ? e.result : ''
    return [text, reply].filter(Boolean).join('\n\n')
  }
  if (entryId) {
    const row = rows.find((e) => e.id === entryId)
    if (!row) return deny('消息不存在或尚不可见')
    return { entryId, ...page(content(row), { offset }), note }
  }
  const matches = rows.filter((e) => {
    if (!from && !query) return true
    const body = content(e)
    return !!body && (!query || body.toLowerCase().includes(query.toLowerCase()))
  })
  const end = Math.max(0, matches.length - cursor)
  return {
    chatId: room.id,
    chatVersion: room.chatVersion,
    note,
    nextCursor: end > limit ? cursor + limit : undefined,
    entries: matches
      .slice(Math.max(0, end - limit), end)
      .map((e) => ({
        entryId: e.id,
        memberId: e.memberId,
        from: from ?? e.sender?.memberId ?? 'user',
        status: e.status,
        waitingUser: e.waitingUser,
        absent: e.absent,
        updatedAt: e.updatedAt,
        ...page(content(e), { limit: 2000 }),
      })),
  }
}
function summary(m: Member) {
  return {
    memberId: m.id,
    name: m.name,
    driver: m.driver,
    provider: providerKey(m),
    model: m.model,
    effort: m.persona?.effort,
    approval: roleApproval(m),
    version: m.persona?.version ?? 0,
    createdBy: m.persona?.createdBy,
    canWrite: m.canWrite,
  }
}
function roleOptions(base: Member, catalog: ModelCatalog) {
  const provider = approvalProvider(base)
  const models = catalog.models
    .filter(({ id }) => concreteModel(id) && modelName.safeParse(id).data === id)
    .map(({ id, label, efforts, preferred }) => ({ id, label, efforts, preferred }))
  const approvals = catalog.approvals
    ?.filter(({ id }) => validApproval(provider, id))
    .map(({ id, label }) => ({ id, label, requiresConfirmation: expandedAccess(provider, id) }))
  return {
    ...summary(base),
    models,
    current: models.find((m) => m.id === catalog.current)?.id,
    efforts: catalog.efforts,
    approvals,
    approvalCurrent: approvals?.find((a) => a.id === catalog.approvalCurrent)?.id,
  }
}
function listMembers(state: Snapshot, room: Room, lead: boolean) {
  const people = participants(room)
  const allowed = state.members.filter((m) => !m.archived && (lead || people.includes(m.id)))
  return {
    baseConnections: allowed.filter((m) => !m.persona?.createdBy).map(summary),
    roles: allowed.filter((m) => m.persona).map(summary),
    projectTeam: lead && !isCoordinator(room) ? teamFor(room) : undefined,
    chatParticipants: people,
    leadId: room.leadId,
  }
}
function listChats(
  state: Snapshot,
  origin: Room,
  caller: Entry,
  { offset = 0, project }: z.infer<typeof schemas.list_chats>,
) {
  const rooms = state.rooms.filter(
    (r) => canRead(state, origin, caller, r) && (!project || project === projectName(r)),
  )
  const page = rooms.slice(offset, offset + 40)
  const byRoom = new Map(page.map((r) => [r.id, [] as Entry[]]))
  for (const e of visibleHistory(state.entries, caller)) byRoom.get(e.roomId)?.push(e)
  return {
    chats: page.map((r) => {
      const rows = byRoom.get(r.id)!
      return {
        chatId: r.id,
        kind: r.kind,
        project: isCoordinator(r) ? undefined : projectName(r),
        title: r.title ?? (rows[0] ? threadTopic(rows[0]) : r.name),
        participants: participants(r),
        chatVersion: r.chatVersion,
        noteVersion: r.note?.version ?? 0,
        updatedAt: rows.reduce(
          (v, e) => Math.max(v, e.updatedAt),
          r.note?.updatedAt ?? r.createdAt,
        ),
        waitingUser: rows.some((e) => e.waitingUser),
      }
    }),
    nextOffset: rooms.length > offset + 40 ? offset + 40 : undefined,
  }
}
function manageChat(
  state: Snapshot,
  ctx: ReturnType<typeof context>,
  input: z.infer<typeof schemas.manage_chat>,
) {
  const create = input.action === 'create'
  const room = ctx.manage(create ? input.projectChatId : input.chatId)
  const ids = input.memberIds
  if (ids?.some((id) => !teamIds(room).has(id))) return deny('只能邀请项目成员')
  if (create) {
    const next = newProjectChat(room, crypto.randomUUID(), Date.now())
    const group = ids!.length > 1
    if (group && !ids!.includes(room.leadId)) return deny('群聊必须包含项目负责人')
    const chat: Room = {
      ...next,
      kind: group ? 'group' : 'dm',
      title: input.title,
      participants: group ? ids : undefined,
      dmMemberId: group ? undefined : ids![0],
    }
    state = { ...state, rooms: [...state.rooms, chat] }
    if (input.note !== undefined)
      state = updateNote(
        state,
        chat,
        { body: input.note, baseVersion: 0 },
        ctx.caller.memberId,
        Date.now(),
      )
    return { state, value: { chatId: chat.id, chatVersion: chat.chatVersion } }
  }
  if (room.chatVersion !== input.expectedVersion) return deny('聊天版本已更新')
  if (ids) {
    if (room.kind !== 'group' || ids.length < 2) return deny('仅可调整群聊成员')
    state = configureChat(state, input.title ? { ...room, title: input.title } : room, {
      memberId: room.leadId,
      version: room.chatVersion,
      participants: ids,
    })
  }
  if (input.title && !ids) {
    const current = state.rooms.find((r) => r.id === room.id)!
    state = renameChat(state, current, { from: current.title ?? '', title: input.title })
  }
  return {
    state,
    value: { chatId: room.id, chatVersion: state.rooms.find((r) => r.id === room.id)!.chatVersion },
  }
}
type MemberInput = z.infer<typeof schemas.manage_member>
function roleBase(state: Snapshot, ctx: ReturnType<typeof context>, a: MemberInput) {
  if (!ctx.lead) return deny()
  const base = recipient(state.members, (a.baseMemberId ?? a.memberId)!)
  if (a.expectedVersion !== undefined && (base.persona?.version ?? 0) !== a.expectedVersion)
    return deny('角色已更新，请用 list_members 读取最新版本')
  if (a.action !== 'update_role') return base
  const problem = roleEditProblem(state, ctx.origin, base)
  if (problem) return deny(problem)
  if (a.approval && !isCoordinator(ctx.origin)) return deny('请让助理修改角色审批方式')
  return base
}
function manageMember(
  state: Snapshot,
  ctx: ReturnType<typeof context>,
  a: MemberInput,
  confirmedApproval?: string,
) {
  const create = a.action === 'create_role'
  if (create || a.action === 'update_role') {
    const base = roleBase(state, ctx, a)
    const memberId = create ? crypto.randomUUID() : base.id
    state = savePersona(
      state,
      {
        memberId: base.id,
        version: base.persona?.version ?? 0,
        name: a.name ?? base.name,
        instructions: a.instructions ?? base.persona?.instructions ?? '',
        model: a.model,
        effort: a.effort,
        approval: a.approval,
      },
      create ? memberId : undefined,
      ctx.caller.memberId,
      confirmedApproval,
    )
    return { state, value: summary(recipient(state.members, memberId)) }
  }
  const room = ctx.manage(a.chatId)
  const member = recipient(state.members, a.memberId!)
  const team = teamFor(room).filter((m) => m.memberId !== member.id)
  if (a.action === 'add_to_project') team.push({ memberId: member.id, duty: a.duty })
  else if (member.id === room.leadId) return deny('不能移除项目负责人')
  state = changeTeam(state, room, team, room.leadId)
  return { state, value: { memberId: member.id } }
}

export function createTools(
  entryId: string,
  load: () => Snapshot,
  record: (change: (s: Snapshot) => Snapshot) => void,
  adapter: (id: string) => Harness,
  onPermission?: (description: string, action: 'create_role' | 'update_role') => Promise<boolean>,
): WimTools {
  let waiting = false
  async function call(name: string, raw: unknown) {
    if (!Object.hasOwn(schemas, name)) return deny('未知工具')
    const state = load()
    const ctx = context(state, entryId)
    function write(
      change: (
        state: Snapshot,
        ctx: ReturnType<typeof context>,
      ) => { state: Snapshot; value: unknown },
    ) {
      let value: unknown
      record((s) => {
        const next = change(s, context(s, entryId))
        value = next.value
        return next.state
      })
      return value
    }
    switch (name) {
      case 'list_chats':
        return listChats(state, ctx.origin, ctx.caller, schemas.list_chats.parse(raw))
      case 'read_chat': {
        const input = schemas.read_chat.parse(raw)
        return readChat(state, ctx.caller, ctx.target(input.chatId), input)
      }
      case 'list_members':
        return listMembers(state, ctx.target(schemas.list_members.parse(raw).chatId), ctx.lead)
      case 'manage_chat': {
        const input = schemas.manage_chat.parse(raw)
        return write((s, c) => manageChat(s, c, input))
      }
      case 'manage_member': {
        const a = schemas.manage_member.parse(raw)
        if (a.action === 'add_to_project' || a.action === 'remove_from_project')
          return write((s, c) => manageMember(s, c, a))
        const base = roleBase(state, ctx, a)
        const create = a.action === 'create_role'
        const needsOptions = a.action === 'role_options' || (create && !base.model) ||
          a.model || a.effort || a.approval
        if (!needsOptions)
          return write((s, c) => manageMember(s, c, a))
        const provider = approvalProvider(base)
        if (a.model && !concreteModel(a.model)) return deny('请指定明确的模型，禁止自动路由或降级')
        if (a.approval && !validApproval(provider, a.approval))
          return deny('该供应商不支持此审批方式，请用 role_options 查询')
        const expand = (create || a.approval !== roleApproval(base)) && expandedAccess(provider, a.approval)
        if (expand && !onPermission) return deny('无法向用户确认扩大权限')
        const checked = { ...a, expectedVersion: base.persona?.version ?? 0 }
        const catalog = await adapter(base.id).models?.().catch(() => undefined)
        if (!catalog) return deny('无法获取此连接的角色选项')
        if (a.action === 'role_options' || expand) {
          const current = load()
          roleBase(current, context(current, entryId), checked)
          if (a.action === 'role_options') return roleOptions(base, catalog)
          checkMemberName(current, a.name ?? base.name, create ? undefined : base.id)
        }
        const selected = selectRoleModel(base, a, catalog, create)
        if (!selected || (selected.model && modelName.safeParse(selected.model).data !== selected.model))
          return deny('请用 role_options 查询该连接支持的模型、思考强度和审批方式')
        if (expand) {
          const label = approvalLabel(provider, a.approval)
          const description = [
            `将「${label}」设为${create ? '新角色' : '角色'}「${a.name ?? base.name}」的默认审批方式？`,
            '该角色执行后续任务时可以跳过逐次审批，包括其他成员委派的任务。',
            `连接 ${base.name} · 模型 ${selected.model ?? '默认'} · 思考强度 ${(a.effort ?? base.persona?.effort) || '默认'}`,
            `职责\n${a.instructions ?? base.persona?.instructions ?? ''}`,
          ].join('\n')
          if ((await onPermission?.(description, create ? 'create_role' : 'update_role')) !== true)
            return deny('未获用户授权，未保存角色')
        }
        return write((s, c) =>
          manageMember(s, c, { ...checked, ...selected }, expand ? a.approval : undefined),
        )
      }
      case 'update_note': {
        const input = schemas.update_note.parse(raw)
        return write((s, c) => {
          const own = c.lead && (!input.chatId || input.chatId === c.origin.id)
          const room = own ? c.origin : c.manage(input.chatId)
          return {
            state: updateNote(s, room, input, c.caller.memberId, Date.now()),
            value: { version: input.baseVersion + 1 },
          }
        })
      }
      case 'send_message': {
        const a = schemas.send_message.parse(raw)
        const result = write((s, c) => {
          const room = c.lead ? c.manage(a.chatId) : c.target(a.chatId)
          if (!c.lead && room.id !== c.origin.id) return deny()
          const allowed = c.lead ? teamIds(room) : new Set(participants(room))
          if (
            (room.kind === 'dm' || room.kind === 'group') &&
            a.to.some((id) => !participants(room).includes(id))
          )
            return deny('收件人不在目标聊天中，请先选择对应单聊或将成员加入群聊')
          if (a.to.some((id) => !allowed.has(id))) return deny('请选择授权范围内的收件人')
          const next = enqueueBatch(s, c.caller, room, a, Date.now())
          return {
            state: next,
            value: {
              entryIds: next.entries.slice(s.entries.length).map((e) => e.id),
              message: a.waitForReply ? '已发送，请结束本轮等待自动续接' : '已发送',
            },
          }
        })
        waiting ||= !!a.waitForReply
        return result
      }
      case 'ask_user': {
        const a = schemas.ask_user.parse(raw)
        const result = write((s, c) => ({
          state: askUser(s, c.caller, a.question, Date.now()),
          value: { message: '请结束本轮等待用户答复' },
        }))
        waiting = true
        return result
      }
    }
  }
  return {
    definitions,
    get waiting() {
      return waiting
    },
    async call(name, raw) {
      try {
        return JSON.stringify(await call(name, raw))
      } catch (error) {
        if (error instanceof ToolInputError) throw error
        throw new ToolInputError(
          error instanceof z.ZodError
            ? '工具参数有误，请检查必填字段和输入范围'
            : '操作未完成，请检查成员、权限和当前版本',
        )
      }
    },
  }
}
