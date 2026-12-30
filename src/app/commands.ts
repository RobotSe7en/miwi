import {missingReport} from '../core/task-state.ts'
import {advanceTask,answerTask,retryTask,requestsImplementation,implementers,stopBatch} from '../core/group-tasks.ts'
import {changeBoard,references} from '../core/board.ts'
import { audience, configureChat, forgetRecipient, messageEntry, refreshOwner, renameChat, validateApprovals, validateQuote } from '../core/chat.ts'
import { arrange, discussionId, resumeDiscussion, stopDiscussion } from '../core/discussion.ts'
import { checkConnection, confirmedConnection, configureProvider } from '../core/providers.ts'
import { namedProject, newProjectChat, renameProject } from '../core/projects.ts'
import { projectKey } from '../core/labels.ts'
import { deleteChat, deleteProject, deleteRoom } from '../core/chat-removal.ts'
import { retryAccess } from '../core/approval.ts'
import {
  createCoordinator,
  deleteCoordinator,
  isCoordinator,
  setScope,
  stillCoordinated,
  holdRelaysForMember,
  holdRelaysForTeamChange,
} from '../core/relay.ts'
import { coordinatorChatProblem, configureTeam, messageGrant, projectLeadId, switchLead, withAuthority } from '../core/team.ts'
import { messageProject } from '../core/scheduling.ts'
import type { Command, Entry, Member, ProjectInfo, Request, Room, Snapshot } from './public.ts'
import { checkMemberName, recipient, retire, savePersona } from '../core/routing.ts'
import { answerHelp, changeTeam, holdPendingTransfers, retryMode } from '../core/cooperation.ts'
import { requireStatus, stop, update } from '../core/turns.ts'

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
  checkConnection(fields)
  const member: Member = { id, ...fields, description: description || fields.driver }
  return { ...state, members: [...state.members, member] }
}

function refreshIdentity(state:Snapshot,memberId:string,at:number) {
  const updated = refreshOwner(state,memberId)
  return holdPendingTransfers(holdRelaysForMember(updated,memberId,at), memberId)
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
    if (state.rooms.find(r => r.id === roomId)?.leadId)
      throw Error('已指定其他角色，请返回聊天确认')
    // Register the first provider and assign it together, or keep neither change.
    return apply(next, { type:'setLead', roomId, memberId:id }, id, at)
  }
  if (command.type === 'configureProvider' || command.type === 'removeProvider') {
    const group = confirmedConnection(state, command.roles)
    if (command.type === 'removeProvider')
      return group.reduce((next,m) => forgetRecipient(retire(next,m.id,m.persona?.version ?? 0),m.id,at),state)
    const configured = configureProvider(state,group,command)
    if (configured === state) return state
    return group.reduce((next,m) => refreshIdentity(next,m.id,at),configured)
  }
  if (command.type === 'createCoordinator')
    return createCoordinator(state,id,at,command.name,command.leadId,command.projects)
  if (command.type === 'savePersona') {
    const next = savePersona(state, command, command.mode === 'create' ? id : undefined)
    if (command.mode !== 'edit' || next === state) return next
    return refreshIdentity(next,command.memberId,at)
  }
  if (command.type === 'archive') return forgetRecipient(retire(state, command.memberId,command.version), command.memberId, at)
  if (command.type === 'createRoom') {
    const source = state.rooms.find((r) => r.id === command.fromRoomId)
    if (command.fromRoomId && (!source || isCoordinator(source) || source.project?.root !== project?.root))
      throw Error('请从当前项目新建聊天')
    const leadId =
      source?.leadId ?? command.leadId ?? state.members.find((m) => !m.archived)?.id ?? ''
    if (leadId) recipient(state.members, leadId)
    const memberId = command.memberId ?? source?.leadId
    if (memberId) recipient(state.members, memberId)
    const sameProject = source ?? (project && state.rooms.find(r=>r.project?.root===project.root))
    const name = sameProject?.name ?? command.name
    const info = project && namedProject(project, sameProject ? sameProject.project?.displayName ?? '' : name)
    if (source) return { ...state, rooms:[...state.rooms, newProjectChat({...source,project:info},id,at,memberId)] }
    const chat = memberId !== undefined ? {memberId,version:1} : undefined
    const next: Room = { id, name, leadId, chat, project: info, createdAt: at }
    const owner = sameProject ? projectLeadId(sameProject) : leadId
    return {
      ...state,
      rooms: [...state.rooms, owner === leadId ? next : withAuthority(next, next, owner)],
    }
  }
  const room = state.rooms.find((r) => r.id === command.roomId)
  if (!room) throw new Error('项目不存在')
  if ((command.type === 'chat' || command.type === 'setChat') && command.newChatId) {
    if (isCoordinator(room) || (command.type === 'chat' ? command.paired : !command.participants))
      throw Error('请从当前项目新建聊天')
    const {newChatId, ...first} = command
    if (state.rooms.some(r=>r.id === newChatId)) throw Error('聊天已存在')
    const next = newProjectChat(room,newChatId,at,command.type === 'chat' && command.contact ? room.leadId : command.memberId)
    // The first message or group and its new room commit in one transaction.
    return apply({...state,rooms:[...state.rooms,next]}, {...first,roomId:newChatId}, id,at)
  }
  if(command.type==='editBoard') return changeBoard(state,room,command,'user',at)
  if (command.type === 'deleteCoordinator') return deleteCoordinator(state,room,command.name)
  if (command.type === 'setChat') return configureChat(state, room, command, at)
  if (command.type === 'renameProject') {
    if (isCoordinator(room)) throw Error('请在助理设置中修改称呼')
    return renameProject(state, room, command)
  }
  if (command.type === 'renameChat') return renameChat(state, room, command)
  if (command.type === 'setScope') {
    const { projects, leadId, handoverText } = command
    if (handoverText !== undefined && (!leadId || leadId === room.leadId || !handoverText.trim()))
      throw Error('请为助理选择新角色并填写交接内容')
    const next = setScope(state, room, projects, at, leadId, command.name)
    if (!handoverText || !leadId) return next
    return apply(next, { type: 'chat', roomId: room.id, memberId: leadId, text: handoverText }, id, at)
  }
  if (command.type === 'deleteChat') return deleteChat(state, room, command, at)
  if (command.type === 'deleteProject') return deleteProject(state, room, command.revision, at)
  if (command.type === 'deleteRoom') return deleteRoom(state, room, at)
  if (isCoordinator(room) && command.type === 'setTeam')
    throw Error('请在助理设置中修改或删除助理')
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
      return setScope(state, room, room.coordinated ?? [], at, command.memberId)
    }
    const next = switchLead(state.members, room, command.memberId)
    return changeTeam(holdRelaysForTeamChange(state, [room], next, at), next, at)
  }
  if (command.type === 'setTeam') {
    const config = configureTeam(state.members, command.team, command.leadId)
    const next = { ...room, ...config }
    const whole = command.scope === 'project'
    const targets = whole ? state.rooms.filter(r => projectKey(r) === projectKey(room)) : [room]
    const updated = changeTeam(holdRelaysForTeamChange(state, targets, next, at), next, at, command.scope)
    return command.rename ? renameProject(updated, room, command.rename) : updated
  }
  const create = (memberId: string, text: string, options: Partial<Entry> = {}) => {
    const row: Entry = {
      id,
      roomId: room.id,
      memberId,
      text,
      status: 'queued',
      version: 1,
      createdAt: at,
      updatedAt: at,
      result: '',
      error: '',
      ...options,
    }
    if (!row.reportTo && !row.reportIds)
      row.grant = messageGrant(room, memberId, !!row.direct, row.post?.contact,
        command.type === 'retry' ? command.paired || options.grant?.paired : undefined)
    return { ...state, entries: [...state.entries, row] }
  }
  if (command.type === 'chat') {
    const { targets, group, state: next } = audience(state, room, command, at)
    if (isCoordinator(room)) {
      const problem = coordinatorChatProblem(room, targets[0]!, command.direct)
      if (problem) throw Error(problem)
    }
    const quote = command.quote && validateQuote(state.entries, room.id, command.quote)
    let end = 0
    const mentions = command.mentions?.flatMap(({memberId,start}) => {
      if (start === undefined) return []
      const label = '@' + targets.find(m => m.id === memberId)!.name
      if (start < end || !command.text.startsWith(label,start)) throw Error('点名的位置已更改，请重新选择角色')
      end = start + label.length
      return [{start,end}]
    })
    const targetRoom = next.rooms.find(r => r.id === room.id)!
    const contact = !group ? command.contact : undefined
    const approvals = command.approvals && validateApprovals(command.approvals,targets,group ? targetRoom : undefined,state.members)
    const body = mentions?.reduceRight(
      (text, { start, end }) => text.slice(0, start) + text.slice(end),
      command.text,
    ) ?? command.text
    const implement = group && (command.implement || (targetRoom.project && requestsImplementation(body)))
    if(command.implement && (!group || !targetRoom.project))throw Error('请从关联项目目录的群聊发起实施')
    const assignees=command.mentions?.length?targets.map(m=>m.id):undefined
    if(implement && !implementers(next,targetRoom,assignees).length) throw Error('请指定可以写入项目的群成员')
    const post = {
      id, group, contact, mentions, quote, approvals,
      ...(group && targetRoom.chat?.phaseEpoch && { phaseEpoch: targetRoom.chat.phaseEpoch }),
      ...(group && {context:command.context,...references(command,next,targetRoom)}),
      ...(implement && {implementation:{assignees},planVersion:command.planVersion??targetRoom.publication?.version}),
      ...(!contact && !isCoordinator(targetRoom) && {
        groupVersion: targetRoom.chat?.version ?? 0,
        authority: targetRoom.authority?.seq ?? 0,
        paired: command.paired,
      }),
    }
    const directed = group && targets.some(m=>m.id!==targetRoom.chat!.memberId)
    if(implement){
      const owner=recipient(next.members,targetRoom.chat!.memberId)
      const entry=messageEntry(targetRoom,owner,id,command.text,at,{post})
      return {...next,entries:[...next.entries,entry]}
    }
    const entry = directed
      ? arrange(targetRoom, state.members, targets, post, command.text, at)
      : messageEntry(targetRoom, targets[0]!, id, command.text, at, {direct: command.direct, post, paired: command.paired})
    return { ...next, entries: [...next.entries, entry] }
  }
  const entry = currentEntry(state, command)
  switch (command.type) {
    case 'answerTask':return answerTask(state,room,entry,command.text,id,at)
    case 'answerHelp':
      return answerHelp(state, entry, command.text, id, at)
    case 'skipOpinion': {
      if (!['opinion','alternative','respond'].includes(entry.role ?? '')) throw Error('只能跳过讨论中的发言')
      requireStatus(entry,'running')
      const next = stop(entry,at)
      next.inference = {...entry.inference, absent:'skipped'}
      return replaceEntry(state,next)
    }
    case 'stop':
      if(entry.task || entry.post?.implementation) {
        requireStatus(entry,'running','queued')
        return stopBatch(state,entry.task?.batchId??entry.id,at)
      }
      if (discussionId(entry)) return stopDiscussion(state,entry,at)
      return replaceEntry(state, stop(entry, at))
    case 'resolve':
      requireStatus(entry, 'unknown')
      if (facts.active) throw Error('原生程序仍在运行，请先停止后再核对')
      return replaceEntry(state, update(entry, at, 'stopped'))
    case 'reconcile': {
      requireStatus(entry,'unknown')
      if (!facts.recovery) throw Error('本次操作没有可用的核对记录')
      const finished=facts.finished && !facts.active
      const issue=finished && missingReport(entry,state.entries)
      const resolved={...update(entry,at,!finished?'unknown':issue?'failed':'done'),recovery:facts.recovery}
      if(issue) resolved.error=issue
      const next=replaceEntry(state,resolved)
      return finished && (entry.task || entry.post?.implementation) ? advanceTask(next,resolved,at) : next
    }
    case 'retry': {
      requireStatus(entry, 'failed', 'stopped')
      const mode = retryMode(entry, room, state.members, state.entries)
      if (!mode || (entry.relay && !stillCoordinated(state, entry.relay))) throw Error('此交接已重试或分工已更改，请查看最新消息')
      if (mode === 'edit') throw Error('角色或转交范围需重新确认，请编辑后发送')
      if (!command.confirmAccess && retryAccess(entry, state.members, state.entries).length)
        throw Error('请在电脑上确认原消息的执行权限后重试')
      if ((entry.role === 'opinion' || entry.role === 'respond') && entry.status === 'stopped')
        return resumeDiscussion(state, room, entry, id, at)
      const c = entry.cooperation
      const member = recipient(state.members, entry.memberId)
      return create(entry.memberId, entry.text, {
        task: entry.task && retryTask(entry.task, room),
        actor: entry.actor,
        post: entry.post?.implementation ? { ...entry.post, id } : entry.post,
        grant: entry.grant,
        direct: entry.direct,
        originId: entry.originId,
        project:
          entry.task?.phase === 'help' || (entry.post?.panel && !entry.project)
            ? undefined
            : messageProject(member, room),
        relay: entry.relay,
        role: entry.role,
        reportIds: entry.reportIds,
        cooperation: c
          ? {
              contact: c.contact,
              teamEpoch: c.teamEpoch,
              rootId: c.rootId,
              workId: c.workId,
              leadId: c.leadId,
              workerId: c.workerId,
              duty: c.duty,
              phase: c.phase,
            }
          : undefined,
      })
    }
  }
}
