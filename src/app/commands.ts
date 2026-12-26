import type { Command, Entry, Member, ProjectInfo, Request, Snapshot } from './public.ts'
import { recipient, retire, rolesOf } from '../core/routing.ts'
import { authorizeTask, reviewed } from '../core/authorization.ts'
import { queueReport } from './coordination.ts'
import { requireStatus, stop, update } from '../core/tasks.ts'

export function replaceEntry(state: Snapshot, next: Entry): Snapshot {
  return { ...state, entries: state.entries.map((item) => (item.id === next.id ? next : item)) }
}

export function currentEntry(
  state: Snapshot,
  ref: { entryId: string; roomId: string; version: number },
) {
  const entry = state.entries.find((e) => e.roomId === ref.roomId && e.id === ref.entryId)
  if (!entry || entry.version !== ref.version) throw new Error('记录已更新，请检查最新内容')
  return entry
}

function addMember(state: Snapshot, command: Extract<Command, { type: 'addMember' }>, id: string) {
  const { type, description, ...fields } = command
  if (state.members.some((m) => !m.archived && m.name === fields.name))
    throw new Error('已有同名成员，请使用不同的显示名')
  if (fields.driver === 'local') {
    if (!fields.model?.trim() || fields.model.toLowerCase().includes('cloud'))
      throw new Error('请填写本机已安装的 Ollama 模型名')
  } else if (!fields.executable?.startsWith('/')) {
    throw new Error('请选择本机程序的绝对路径')
  }
  if (fields.home && !fields.home.startsWith('/')) throw new Error('配置目录需使用绝对路径')
  if (
    fields.args?.some((arg) => /^(?:--?(?:api[-_]?key|token|password|secret)(=|$)|sk-)/i.test(arg))
  )
    throw new Error('请通过官方程序登录，不要在参数中填写密钥')
  const member: Member = { id, ...fields, description: description || fields.driver }
  return { ...state, members: [...state.members, member] }
}

export type Observed = Pick<Partial<Entry>, 'capability' | 'recovery' | 'tests' | 'changes'> & {
  finished?: boolean
  active?: boolean
}
export type Prepared = Request & { project?: ProjectInfo; facts?: Observed }

// A test or an external app can edit the copy, even after a previous apply.
function checkedChanges(entry: Entry, changes: Entry['changes']) {
  return {
    changes,
    applied: entry.applied && !!changes?.diff && changes.diff === entry.changes?.diff,
  }
}

export function apply(
  state: Snapshot,
  command: Command,
  id: string,
  at: number,
  project?: ProjectInfo,
  facts: Observed = {},
): Snapshot {
  if (command.type === 'addMember') return addMember(state, command, id)
  if (command.type === 'archive') return retire(state, command.memberId)
  if (command.type === 'createRoom') {
    const leadId = command.leadId ?? state.members.find((m) => !m.archived)?.id ?? ''
    if (leadId) recipient(state.members, leadId)
    return {
      ...state,
      rooms: [...state.rooms, { id, name: command.name, leadId, project, createdAt: at }],
    }
  }
  const room = state.rooms.find((r) => r.id === command.roomId)
  if (!room) throw new Error('项目不存在')
  if (command.type === 'deleteRoom') {
    if (state.rooms.length < 2) throw Error('请至少保留一个项目')
    const rows = state.entries.filter((e) => e.roomId === room.id)
    if (rows.some((e) => ['draft', 'running', 'stopping', 'queued', 'unknown'].includes(e.status)))
      throw Error('请先处理待确认的任务、草案和外部交接')
    return {
      ...state,
      rooms: state.rooms.filter((r) => r.id !== room.id),
      entries: state.entries.filter((e) => e.roomId !== room.id),
    }
  }
  if (command.type === 'handover') {
    const changed = apply(
      state,
      { type: 'setLead', roomId: room.id, memberId: command.memberId },
      id,
      at,
    )
    return apply(
      changed,
      { type: 'chat', roomId: room.id, memberId: command.memberId, text: command.text },
      id,
      at,
    )
  }
  if (command.type === 'roles' || command.type === 'setLead') {
    const next =
      command.type === 'setLead'
        ? { ...room, leadId: command.memberId }
        : {
            ...room,
            leadId: command.leadId,
            designerId: command.designerId,
            executorId: command.executorId,
            reviewerId: command.reviewerId,
          }
    for (const role of rolesOf(next)) if (role) recipient(state.members, role)
    if (next.executorId) recipient(state.members, next.executorId, true)
    return { ...state, rooms: state.rooms.map((r) => (r === room ? next : r)) }
  }
  const targetProject = project ?? room.project
  type Assignment = Pick<
    Entry,
    'memberId' | 'reportTo' | 'role' | 'criteria' | 'returnResult' | 'inPlace'
  >
  const assignment = ({
    memberId,
    reportTo,
    role,
    criteria,
    returnResult,
    inPlace,
  }: Assignment) => {
    const write = !role || role === 'execute'
    const target = recipient(state.members, memberId, write)
    if (write) authorizeTask(target, targetProject)
    if (inPlace && (!write || target.driver !== 'codex' || !targetProject))
      throw Error('仅本机 Codex 可在选定仓库直接实施')
    if (reportTo) {
      recipient(state.members, reportTo)
      if (reportTo !== room.leadId) throw Error('汇报对象已变更，请确认当前主 Agent')
    }
    if (returnResult && !reportTo) throw Error('请先确认回传对象')
    return {
      memberId,
      reportTo,
      role,
      criteria,
      returnResult,
      inPlace,
      capability: facts.capability,
      project: write && target.driver ? targetProject : undefined,
    }
  }
  const create = (
    kind: Entry['kind'],
    memberId: string,
    text: string,
    options: Partial<Entry> = {},
  ) => {
    recipient(state.members, memberId)
    const row: Entry = {
      id,
      kind,
      roomId: room.id,
      memberId,
      text,
      status: kind === 'task' ? 'draft' : 'queued',
      version: 1,
      createdAt: at,
      updatedAt: at,
      result: '',
      error: '',
      ...options,
    }
    return { ...state, entries: [...state.entries, row] }
  }
  if (command.type === 'chat')
    return create('chat', command.memberId, command.text, {
      direct: command.direct || command.memberId !== room.leadId,
    })
  if (command.type === 'draft')
    return create('task', command.memberId, command.text, assignment(command))
  const entry = currentEntry(state, command)
  switch (command.type) {
    case 'edit':
      requireStatus(entry, 'draft')
      return replaceEntry(state, {
        ...update(entry, at, 'draft', { text: command.text }),
        ...assignment(command),
      })
    case 'approve':
      requireStatus(entry, 'draft')
      if (entry.reportTo && entry.reportTo !== room.leadId)
        throw Error('主控已更换，请先编辑汇报对象')
      if (!entry.role || entry.role === 'execute')
        authorizeTask(recipient(state.members, entry.memberId, true), entry.project)
      else recipient(state.members, entry.memberId)
      return replaceEntry(state, update(entry, at, 'queued'))
    case 'stop':
      return replaceEntry(state, stop(entry, at))
    case 'resolve':
      requireStatus(entry, 'unknown')
      if (entry.external) throw Error('请先带回外部结果')
      if (facts.active) throw Error('原生任务仍在运行，请先停止后再核对')
      return replaceEntry(state, update(entry, at, 'stopped'))
    case 'verify': {
      requireStatus(entry, 'review')
      if (!entry.worktree || !facts.tests) throw Error('缺少测试记录')
      const checked = {
        ...update(entry, at, 'review'),
        tests: facts.tests,
        ...checkedChanges(entry, facts.changes),
      }
      return queueReport(
        replaceEntry(state, checked),
        { ...checked, returnResult: false },
        at,
        'check-' + id,
      )
    }
    case 'reconcile': {
      requireStatus(entry, 'unknown')
      if (entry.external || !facts.recovery) throw Error('本次操作没有可用的核对记录')
      const checked = {
        ...update(entry, at, facts.finished && !facts.active ? 'review' : 'unknown'),
        recovery: facts.recovery,
        tests: facts.tests ?? entry.tests,
        changes: facts.changes ?? entry.changes,
      }
      return queueReport(replaceEntry(state, checked), { ...checked, returnResult: false }, at)
    }
    case 'returnExternal': {
      requireStatus(entry, 'unknown')
      if (!entry.external || !facts.recovery) throw Error('请先核对外部工作区')
      const externalNote = [entry.externalNote, command.text].filter(Boolean).join('\n')
      // Never extend an earlier text grant to a subsequent manual handoff.
      const reportTo =
        entry.startedAt || entry.previousStatus === 'review' || entry.previousStatus === 'accepted'
          ? entry.reportTo
          : undefined
      const next = {
        ...update(entry, at, entry.kind === 'task' ? 'review' : 'done', { error: '' }),
        externalNote,
        reportTo,
        returnResult: undefined,
        external: undefined,
        previousStatus: undefined,
        recovery: facts.recovery,
        tests: undefined,
        ...checkedChanges(entry, facts.changes),
      }
      return queueReport(replaceEntry(state, next), next, at, 'external-' + id)
    }
    case 'retry':
      requireStatus(entry, 'stopped', 'failed', 'done', 'review', 'accepted')
      return create(entry.kind, entry.memberId, entry.text, {
        originId: entry.kind === 'chat' ? entry.originId : entry.id,
        ...(entry.kind === 'task'
          ? assignment({ memberId: entry.memberId, role: entry.role, criteria: entry.criteria })
          : { direct: entry.direct }),
      })
    case 'accept':
      requireStatus(entry, 'review')
      return replaceEntry(state, update(entry, at, 'accepted'))
    case 'review':
      requireStatus(entry, 'review', 'accepted')
      return create('chat', command.memberId, command.text, { originId: entry.id, direct: true })
    case 'apply':
      reviewed(entry)
      return replaceEntry(state, { ...update(entry, at, 'accepted'), applied: true })
    case 'cleanup':
      reviewed(entry)
      return replaceEntry(state, { ...update(entry, at, 'accepted'), worktree: undefined })
  }
}
