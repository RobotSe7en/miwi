import type { Entry, Snapshot } from './model.ts'
import { batchComplete, latestTasks, taskStatus } from './task-state.ts'

export type PeerMessageKind = 'contract' | 'finding' | 'question' | 'answer'
export type PeerMessageStatus = 'open' | 'answered' | 'superseded'
export interface PeerArtifacts {
  branch?: string
  commit?: string
  files?: string[]
}
export interface PeerMessage {
  id: string
  seq: number
  roomId: string
  batchId: string
  fromTaskKey: string
  fromWorkId?: string
  fromMemberId: string
  toTaskKeys?: string[]
  kind: PeerMessageKind
  title: string
  body: string
  artifacts?: PeerArtifacts
  inReplyTo?: string
  supersedes?: string
  status: PeerMessageStatus
  createdAt: number
}
export type NewPeerMessage = Omit<PeerMessage, 'id' | 'seq'>
export type PeerHeader = Omit<PeerMessage, 'body'> & { bodyLength: number }
type IndexedMessage = PeerHeader | PeerMessage
export const maxPeerQuestions = 3
export const maxPeerNotices = 20

// Only a live delivery can act. Derive the sender, room and batch from the
// committed row, even when a native tool handle has outlived its turn.
export function peerContext(state: Snapshot, entry: Entry) {
  const row = state.entries.find((e) => e.id === entry.id)
  const task = row?.task
  const room = state.rooms.find((r) => r.id === entry.roomId)
  const root = state.entries.find((e) => e.id === task?.batchId && e.roomId === entry.roomId)
  if (
    !row ||
    !task ||
    !room?.chat?.participants?.includes(row.memberId) ||
    row.status !== 'running' ||
    row.memberId !== entry.memberId ||
    row.roomId !== entry.roomId ||
    task.batchId !== entry.task?.batchId ||
    task.workId !== entry.task.workId ||
    task.phase !== entry.task.phase ||
    task.key !== entry.task.key ||
    root?.status !== 'done' ||
    !root.post?.implementation ||
    root.memberId !== task.ownerId ||
    room.chat.memberId !== task.ownerId ||
    room.chat.version !== root.post.groupVersion ||
    (room.authority?.seq ?? 0) !== (root.post.authority ?? 0)
  )
    throw Error('本轮已结束或不属于本群当前实施批次')
  const tasks = latestTasks(state.entries, task.batchId).filter((e) => e.roomId === room.id)
  const owner = row.memberId === task.ownerId
  const source = tasks.find((e) => e.task!.workId === task.workId)
  if (
    !source ||
    batchComplete(tasks) ||
    (task.phase === 'help'
      ? !owner || !source.task!.help
      : task.phase === 'peer_reply'
        ? source.memberId !== row.memberId
        : source !== row)
  )
    throw Error('任务已结束或不属于本批次')
  const key = task.phase === 'help' || task.phase === 'integrate' ? 'chair' : task.key
  return { row, task, tasks, owner, key, roomId: room.id, batchId: task.batchId }
}

type Context = ReturnType<typeof peerContext>
type Notice = Pick<NewPeerMessage, 'toTaskKeys' | 'title' | 'body' | 'artifacts' | 'supersedes'> & {
  kind: 'contract' | 'finding'
}
type Question = Pick<NewPeerMessage, 'title' | 'body' | 'artifacts'> & { toTaskKey: string }
type Answer = Pick<NewPeerMessage, 'body' | 'artifacts'> & { inReplyTo: string }

function sender(ctx: Context, createdAt: number) {
  return {
    roomId: ctx.roomId,
    batchId: ctx.batchId,
    fromTaskKey: ctx.key,
    fromMemberId: ctx.row.memberId,
    fromWorkId: ctx.task.workId,
    createdAt,
    status: 'open' as const,
  }
}

function target(ctx: Context, key: string) {
  const to = ctx.tasks.find((e) => e.task!.key === key && e.task!.phase === 'work')
  if (!to || to.memberId === ctx.row.memberId || key === ctx.key)
    throw Error('只能发送给同批次其他成员的任务')
  return to
}

function count(ctx: Context, messages: IndexedMessage[], question: boolean) {
  return messages.filter(
    (m) =>
      m.batchId === ctx.batchId &&
      m.roomId === ctx.roomId &&
      (m.fromWorkId ? m.fromWorkId === ctx.task.workId : m.fromTaskKey === ctx.key) &&
      (question ? m.kind === 'question' : m.kind === 'contract' || m.kind === 'finding'),
  ).length
}

export function peerNotice(
  ctx: Context,
  input: Notice,
  messages: IndexedMessage[],
  at: number,
): NewPeerMessage {
  if (ctx.task.phase === 'peer_reply') throw Error('本轮只能答复指定问题')
  for (const key of input.toTaskKeys ?? []) target(ctx, key)
  if (count(ctx, messages, false) >= maxPeerNotices) throw Error('本任务已达到 20 次通知上限')
  if (input.supersedes) {
    const old = messages.find((m) => m.id === input.supersedes)
    if (
      !old ||
      old.roomId !== ctx.roomId ||
      old.batchId !== ctx.batchId ||
      (old.kind !== 'contract' && old.kind !== 'finding') ||
      old.status === 'superseded' ||
      (!ctx.owner && old.fromMemberId !== ctx.row.memberId)
    )
      throw Error('只能由原作者或项目负责人替代同批未被替代的约定或发现')
  }
  return { ...input, ...sender(ctx, at) }
}

export function peerQuestion(
  ctx: Context,
  input: Question,
  messages: IndexedMessage[],
  entries: Entry[],
  at: number,
): NewPeerMessage {
  const { task, tasks } = ctx
  if (task.phase !== 'work' || task.help || task.delivery || task.waitingPeer)
    throw Error('已经报告交付、求助或提问，请结束本轮')
  const escalate = '，请用 request_help 交项目负责人裁决'
  if (count(ctx, messages, true) >= maxPeerQuestions) throw Error('本任务已提问 3 次' + escalate)
  const { toTaskKey, ...question } = input
  const to = target(ctx, toTaskKey)
  if (['waiting', 'failed', 'stopped', 'stopping', 'unknown'].includes(taskStatus(to, entries)))
    throw Error('目标任务尚未就绪或已中断' + escalate)

  // Dependencies and unanswered questions share a single wait graph.
  const byKey = new Map(tasks.map((e) => [e.task!.key, e.task!]))
  const visited = new Set<string>()
  function reaches(key: string): boolean {
    if (key === task.key) return true
    if (visited.has(key)) return false
    visited.add(key)
    const node = byKey.get(key)
    const pending = node?.waitingPeer
    return (
      !!node?.dependsOn?.some(reaches) ||
      (!!pending && !pending.replyId && reaches(pending.toTaskKey))
    )
  }
  if (reaches(toTaskKey)) throw Error('提问与当前依赖形成循环' + escalate)
  return { ...question, ...sender(ctx, at), kind: 'question', toTaskKeys: [toTaskKey] }
}

export function peerAnswer(
  ctx: Context,
  input: Answer,
  question: PeerMessage | undefined,
  at: number,
): NewPeerMessage {
  const pending = ctx.tasks.find((e) => e.task!.waitingPeer?.messageId === input.inReplyTo)
  if (
    !question ||
    question.roomId !== ctx.roomId ||
    question.batchId !== ctx.batchId ||
    question.id !== input.inReplyTo ||
    question.kind !== 'question' ||
    question.status !== 'open' ||
    !pending ||
    pending.task!.waitingPeer?.replyId ||
    pending.task!.key !== question.fromTaskKey ||
    (pending.status !== 'done' && pending.status !== 'running') ||
    (ctx.task.phase === 'peer_reply' && ctx.task.replyFor?.messageId !== question.id) ||
    (!ctx.owner && !question.toTaskKeys?.includes(ctx.task.key))
  )
    throw Error('只能答复本批发给当前任务且尚未回答的问题')
  return {
    ...input,
    ...sender(ctx, at),
    kind: 'answer',
    status: 'answered',
    title: question.title,
    toTaskKeys: [question.fromTaskKey],
  }
}

export function peerVisible(message: IndexedMessage, taskKey: string) {
  return (
    !message.toTaskKeys || message.fromTaskKey === taskKey || message.toTaskKeys.includes(taskKey)
  )
}

export function peerEnvelopes(
  messages: IndexedMessage[],
  options: {
    taskKey: string
    sinceSeq?: number
    includeAll?: boolean
    owner?: boolean
  },
) {
  return messages
    .filter(
      (m) =>
        m.seq > (options.sinceSeq ?? 0) &&
        (options.owner || peerVisible(m, options.taskKey)) &&
        (options.includeAll ||
          m.status === 'open' ||
          ((m.kind === 'contract' || m.kind === 'finding') && m.status !== 'superseded')),
    )
    .map((m) => ({
      id: m.id,
      seq: m.seq,
      kind: m.kind,
      fromTaskKey: m.fromTaskKey,
      toTaskKeys: m.toTaskKeys,
      title: m.title,
      bodyLength: 'body' in m ? m.body.length : m.bodyLength,
      status: m.status,
      inReplyTo: m.inReplyTo,
      supersedes: m.supersedes,
      artifacts: m.artifacts,
      createdAt: m.createdAt,
    }))
}
