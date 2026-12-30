import {
  audience,
  configureChat,
  forgetRecipient,
  messageEntry,
  renameChat,
  validateApprovals,
  validateQuote,
} from '../core/chat.ts'
import { checkConnection, confirmedConnection, configureProvider } from '../core/providers.ts'
import { namedProject, newProjectChat, renameProject } from '../core/projects.ts'
import { projectKey } from '../core/labels.ts'
import { deleteChat, deleteProject, deleteRoom } from '../core/chat-removal.ts'
import { retryAccess } from '../core/approval.ts'
import { createCoordinator, deleteCoordinator, isCoordinator, setScope } from '../core/rooms.ts'
import { changeTeam, switchLead, teamFor } from '../core/team.ts'
import type { Command, Entry, Member, ProjectInfo, Request, Room, Snapshot } from './public.ts'
import { checkMemberName, checkModel, recipient, retire, savePersona } from '../core/routing.ts'
import { requireStatus, update } from '../core/turns.ts'
import {
  settleAndWake,
  answerQuestion,
  skipEntry,
  retryEntry,
  stopTree,
} from '../core/orchestration.ts'
import { updateNote } from '../core/note.ts'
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
  const { type, description, leadFor, ...fields } = command
  checkMemberName(state, fields.name)
  if (fields.driver === 'local') {
    if (!fields.model?.trim() || fields.model.toLowerCase().includes('cloud'))
      throw new Error('请填写本机已安装的 Ollama 模型名')
  }
  checkModel(fields.model)
  checkConnection(fields)
  const member: Member = { id, ...fields, description: description || fields.driver }
  return { ...state, members: [...state.members, member] }
}

export type Observed = { active?: boolean; finished?: boolean; recovery?: string }
export type Prepared = Request & { project?: ProjectInfo; facts?: Observed }

export function apply(
  state: Snapshot,
  command: Command,
  id: string,
  at: number,
  project?: ProjectInfo,
  facts: Observed = {},
): Snapshot {
  if (command.type === 'addMember') {
    const next = addMember(state, command, id)
    const roomId = command.leadFor
    if (!roomId) return next
    if (state.rooms.find((r) => r.id === roomId)?.leadId)
      throw Error('已指定其他角色，请返回聊天确认')
    // Register the first provider and assign it together, or keep neither change.
    return apply(next, { type: 'setLead', roomId, memberId: id }, id, at)
  }
  if (command.type === 'configureProvider' || command.type === 'removeProvider') {
    const group = confirmedConnection(state, command.roles)
    if (command.type === 'removeProvider')
      return group.reduce(
        (next, m) => forgetRecipient(retire(next, m.id, m.persona?.version ?? 0), m.id),
        state,
      )
    return configureProvider(state, group, command)
  }
  if (command.type === 'createCoordinator')
    return createCoordinator(state, id, at, command.name, command.leadId, command.projects)
  if (command.type === 'savePersona') {
    return savePersona(state, command, command.mode === 'create' ? id : undefined)
  }
  if (command.type === 'archive')
    return forgetRecipient(retire(state, command.memberId, command.version), command.memberId)
  if (command.type === 'createRoom') {
    const source = state.rooms.find((r) => r.id === command.fromRoomId)
    if (
      command.fromRoomId &&
      (!source || isCoordinator(source) || source.project?.root !== project?.root)
    )
      throw Error('请从当前项目新建聊天')
    const leadId =
      source?.leadId ?? command.leadId ?? state.members.find((m) => !m.archived)?.id ?? ''
    if (leadId) recipient(state.members, leadId)
    const memberId = command.memberId ?? source?.leadId
    if (memberId) recipient(state.members, memberId)
    const sameProject =
      source ?? (project && state.rooms.find((r) => r.project?.root === project.root))
    const name = sameProject?.name ?? command.name
    const info =
      project &&
      namedProject(project, sameProject ? (sameProject.project?.displayName ?? '') : name)
    if (source) {
      const chat = newProjectChat({ ...source, project: info }, id, at, memberId)
      if (command.dm && memberId) {
        chat.kind = 'dm'
        chat.dmMemberId = memberId
      }
      return { ...state, rooms: [...state.rooms, chat] }
    }
    const owner = sameProject?.leadId ?? leadId
    const next: Room = {
      id,
      name,
      leadId: owner,
      project: info,
      team: sameProject?.team,
      createdAt: at,
      kind: 'chat',
      projectKey: sameProject ? projectKey(sameProject) : (info?.root ?? id),
      authoritySeq: 0,
      chatVersion: 0,
    }
    return {
      ...state,
      rooms: [...state.rooms, memberId ? newProjectChat(next, id, at, memberId) : next],
    }
  }
  const room = state.rooms.find((r) => r.id === command.roomId)
  if (!room) throw new Error('项目不存在')
  if ((command.type === 'chat' || command.type === 'setChat') && command.newChatId) {
    if (isCoordinator(room) || (command.type === 'chat' ? command.paired : !command.participants))
      throw Error('请从当前项目新建聊天')
    const { newChatId, ...first } = command
    if (state.rooms.some((r) => r.id === newChatId)) throw Error('聊天已存在')
    const next = newProjectChat(room, newChatId, at, command.memberId)
    // The first message or group and its new room commit in one transaction.
    return apply(
      { ...state, rooms: [...state.rooms, next] },
      { ...first, roomId: newChatId },
      id,
      at,
    )
  }
  if (command.type === 'updateNote') return updateNote(state, room, command, 'user', at)
  if (command.type === 'deleteCoordinator') return deleteCoordinator(state, room, command.name)
  if (command.type === 'setChat') return configureChat(state, room, command)
  if (command.type === 'renameProject') {
    if (isCoordinator(room)) throw Error('请在助理设置中修改称呼')
    return renameProject(state, room, command)
  }
  if (command.type === 'renameChat') return renameChat(state, room, command)
  if (command.type === 'setScope') {
    const { projects, leadId, handoverText } = command
    if (handoverText !== undefined && (!leadId || leadId === room.leadId || !handoverText.trim()))
      throw Error('请为助理选择新角色并填写交接内容')
    const next = setScope(state, room, projects, leadId, command.name)
    if (!handoverText || !leadId) return next
    return apply(
      next,
      { type: 'chat', roomId: room.id, memberId: leadId, text: handoverText },
      id,
      at,
    )
  }
  if (command.type === 'deleteChat') return deleteChat(state, room, command, at)
  if (command.type === 'deleteProject') return deleteProject(state, room, command.revision, at)
  if (command.type === 'deleteRoom') return deleteRoom(state, room, at)
  if (isCoordinator(room) && command.type === 'setTeam') throw Error('请在助理设置中修改或删除助理')
  if (command.type === 'handover') {
    const changed = apply(
      state,
      { type: 'setLead', roomId: room.id, memberId: command.memberId },
      id,
      at,
    )
    return apply(
      changed,
      {
        type: 'chat',
        roomId: room.id,
        memberId: command.memberId,
        text: command.text,
      },
      id,
      at,
    )
  }
  if (command.type === 'setLead') {
    if (isCoordinator(room)) {
      // Explicit selection still checks eligibility, even when scope settings would be a no-op.
      if (command.memberId === room.leadId) {
        switchLead(state.members, room, command.memberId)
        return state
      }
      return setScope(state, room, room.coordinated ?? [], command.memberId)
    }
    const next = switchLead(state.members, room, command.memberId)
    return changeTeam(state, room, room.team ?? teamFor(next), next.leadId)
  }
  if (command.type === 'setTeam') {
    const updated = changeTeam(state, room, command.team, command.leadId)
    return command.rename ? renameProject(updated, room, command.rename) : updated
  }
  if (command.type === 'chat') {
    const { targets, state: next } = audience(state, room, command)
    const quote = command.quote && validateQuote(state.entries, room.id, command.quote)
    let end = 0
    const mentions = command.mentions?.flatMap(({ memberId, start }) => {
      if (start === undefined) return []
      const label = '@' + targets.find((m) => m.id === memberId)!.name
      if (start < end || !command.text.startsWith(label, start))
        throw Error('点名的位置已更改，请重新选择角色')
      end = start + label.length
      return [{ start, end }]
    })
    const targetRoom = next.rooms.find((r) => r.id === room.id)!

    const approvals =
      command.approvals && validateApprovals(command.approvals, targets, state.members)
    const multiple = targets.length >= 2
    if (
      command.allowWrite &&
      (!multiple || !room.project || targets.some((m) => !m.canWrite || m.driver === 'local'))
    )
      throw Error('请确认多人修改权限和项目目录')
    const blind = multiple && !command.allowWrite
    const rows = targets.map((agent, index) =>
      messageEntry(
        targetRoom,
        agent,
        index ? crypto.randomUUID() : id,
        command.text,
        at,
        state.entries,
        {
          mentions,
          quote,
          approvals,
          paired: command.paired,
          rootId: id,
          blindBatchId: blind ? id : undefined,
          fresh: blind || command.fresh,
          readOnly: blind || !room.project || !agent.canWrite || agent.driver === 'local',
        },
      ),
    )
    return { ...next, entries: [...next.entries, ...rows] }
  }
  const entry = currentEntry(state, command)
  switch (command.type) {
    case 'answerQuestion':
      return answerQuestion(state, entry, command.text, at)
    case 'skipEntry':
      return skipEntry(state, entry, at)
    case 'stop':
      return stopTree(state, entry, at)
    case 'resolve':
    case 'reconcile': {
      requireStatus(entry, 'unknown')
      if (command.type === 'resolve' && facts.active)
        throw Error('原生程序仍在运行，请先停止后再核对')
      if (command.type === 'reconcile' && !facts.recovery) throw Error('本次操作没有可用的核对记录')
      const row =
        command.type === 'resolve'
          ? update(entry, at, 'stopped')
          : {
              ...update(entry, at, facts.finished && !facts.active ? 'done' : 'unknown'),
              recovery: facts.recovery,
            }
      return settleAndWake(replaceEntry(state, row), row, at)
    }
    case 'retry':
      if (!command.confirmAccess && retryAccess(entry, state.members).length)
        throw Error('请在电脑上确认原消息的执行权限后重试')
      return retryEntry(state, entry, id, at, command.paired)
  }
}
