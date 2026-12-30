import type { Entry, Member, Post, Room, Snapshot } from './model.ts'
import type { GroupTask, TaskSpec } from './task-model.ts'
import { messageEntry } from './chat.ts'
import { recipient } from './routing.ts'
import type { PeerMessage } from './peer-chat.ts'
import { activePeerReply, batchComplete, canAnswerPeer, latestTasks } from './task-state.ts'
import { stop } from './turns.ts'

export function requestsImplementation(text: string) {
  return /^(?:请|现在|请立即|可以)?(?:按(?:照)?(?:当前|刚才的|已发布的|这个)?方案)?(?:开始实施|开始开发|开始实现|直接实施|实施|执行方案|implement the (?:proposed )?plan)(?:[。！!.]|[，,：:]\s*\S.*)?$/iu.test(
    text.trim(),
  )
}
export function implementers(state: Snapshot, room: Room, selected?: string[]) {
  return state.members.filter(
    (m) =>
      !m.archived &&
      m.driver !== 'local' &&
      m.canWrite &&
      room.chat?.participants?.includes(m.id) &&
      (!selected || selected.includes(m.id)),
  )
}
function makeTask(
  room: Room,
  root: Entry,
  member: Member,
  task: GroupTask,
  at: number,
  id: string,
) {
  const post: Post = {
    id,
    group: true,
    authority: root.post!.authority,
    groupVersion: root.post!.groupVersion,
    phaseEpoch: root.post!.phaseEpoch,
    paired: root.post!.paired,
    approvals: root.post!.approvals,
    planVersion: task.planVersion,
    sender: { entryId: root.id, memberId: root.memberId, name: root.actor?.name ?? '群负责人' },
  }
  return { ...messageEntry(room, member, id, '', at, { post }), task }
}
export function dispatchTasks(state: Snapshot, root: Entry, tasks: TaskSpec[], at: number) {
  const room = state.rooms.find((r) => r.id === root.roomId)
  const post = root.post
  const active = state.entries.find((row) => row.id === root.id)
  if (
    !room?.chat?.participants ||
    !room.project ||
    !post?.implementation ||
    post.panel ||
    post.sender ||
    room.chat.memberId !== root.memberId ||
    room.chat.version !== post.groupVersion ||
    active?.status !== 'running'
  )
    throw Error('本轮没有用户发起的群实施任务')
  if (!tasks.length || state.entries.some((e) => e.task?.batchId === root.id))
    throw Error('请一次性提交本轮分工，勿重复分派')
  if (post.planVersion && post.planVersion !== room.publication?.version)
    throw Error('方案版本已更新，请用户重新发起')
  const allowed = implementers(state, room, post.implementation.assignees)
  const keys = new Set(tasks.map((t) => t.key))
  if (keys.size !== tasks.length || ['integrate', 'chair', 'user'].some((key) => keys.has(key)))
    throw Error('任务编号需唯一，integrate、chair 和 user 是保留编号')
  const ready = new Set<string>()
  while (ready.size < tasks.length) {
    const before = ready.size
    for (const task of tasks) if (!task.dependsOn?.some((k) => !ready.has(k))) ready.add(task.key)
    if (before === ready.size) throw Error('任务依赖不存在或有循环')
  }
  const base = active.project ?? room.project
  const multi = new Set(tasks.map((t) => t.memberId)).size > 1
  const rows = tasks.map(({ memberId, ...spec }) => {
    const worker = allowed.find((m) => m.id === memberId)
    if (!worker) throw Error('只能选择本轮允许的可写群成员')
    const workId = crypto.randomUUID()
    return makeTask(
      room,
      root,
      worker,
      {
        ...spec,
        workId,
        batchId: root.id,
        phase: 'work',
        ownerId: root.memberId,
        planVersion: post.planVersion,
        boardVersion: room.board?.version ?? 0,
        multi,
        baseBranch: base.branch,
        baseHead: base.head,
        dirty: base.dirty,
      },
      at,
      workId,
    )
  })
  return { ...state, entries: [...state.entries, ...rows] }
}

export function reportTask(
  state: Snapshot,
  entry: Entry,
  patch: Partial<Pick<GroupTask, 'workspace' | 'progress' | 'help' | 'delivery'>>,
  at: number,
) {
  const row = state.entries.find((r) => r.id === entry.id)
  const task = row?.task
  if (
    !row ||
    !task ||
    task.phase === 'help' ||
    task.phase === 'peer_reply' ||
    row.status !== 'running'
  )
    throw Error('任务已结束')
  if (task.delivery || task.help || task.waitingPeer)
    throw Error('已经报告交付、求助或提问，请结束本轮')
  if (patch.workspace?.mode === 'isolated' && row.project?.kind === 'folder')
    throw Error('普通目录按顺序实施，请在当前目录工作')
  if (task.workspace?.mode === 'isolated' && patch.workspace?.mode === 'current')
    throw Error('已放行其他任务，不能再切回原工作区')
  const d = patch.delivery
  if (d) {
    const git = row.project?.kind !== 'folder'
    const final = task.phase === 'integrate' || !task.multi
    if (git && !d.commit) throw Error('请先提交本次变更，报告实际提交号')
    if (git && final && !d.integrated)
      throw Error('请由执行成员集成到启动时的本地分支并报告结果，若受阻请使用 request_help')
    if (task.multi && task.phase === 'work' && d.integrated)
      throw Error('多人任务请先报告各自交付，最后统一集成')
    if (final && d.cleanup === 'pending')
      throw Error('请完成清理，无法安全清理时报告 retained 和原因')
    if (d.cleanup === 'retained' && !d.notes) throw Error('请记录保留工作区的原因')
  }
  return {
    ...state,
    entries: state.entries.map((e) =>
      e === row ? { ...row, updatedAt: at, task: { ...task, ...patch } } : e,
    ),
  }
}

export function stopBatch(state: Snapshot, batchId: string, at: number) {
  return {
    ...state,
    entries: state.entries.map((e) => {
      if (
        (e.task?.batchId !== batchId && e.id !== batchId) ||
        (e.status !== 'running' && e.status !== 'queued')
      )
        return e
      return stop(e, at)
    }),
  }
}

function resume(
  task: GroupTask,
  room: Room,
  answer: string | NonNullable<GroupTask['peerAnswer']>,
): GroupTask {
  return {
    ...task,
    checks: undefined,
    help: undefined,
    waitingPeer: undefined,
    boardVersion: room.board?.version ?? task.boardVersion,
    answer: typeof answer === 'string' ? answer : undefined,
    peerAnswer: typeof answer === 'string' ? undefined : answer,
  }
}

function resumeAnswered(task: GroupTask, room: Room) {
  const waiting = task.waitingPeer!
  return resume(task, room, {
    messageId: waiting.messageId,
    replyId: waiting.replyId,
    fromTaskKey: waiting.answeredBy ?? waiting.toTaskKey,
  })
}

export function retryTask(task: GroupTask, room: Room): GroupTask {
  if (task.waitingPeer?.replyId) return resumeAnswered(task, room)
  return {
    ...task,
    checks: undefined,
    delivery: undefined,
    help: task.phase === 'help' ? task.help : undefined,
  }
}

export function waitForPeer(state: Snapshot, row: Entry, question: PeerMessage, at: number) {
  const waitingPeer = {
    messageId: question.id,
    title: question.title,
    toTaskKey: question.toTaskKeys![0]!,
  }
  return {
    ...state,
    entries: state.entries.map((e) =>
      e === row ? { ...e, updatedAt: at, task: { ...e.task!, waitingPeer } } : e,
    ),
  }
}

// The reply and the original turn may finish in either order. The second
// one to finish creates the continuation, in the same write transaction.
export function acceptPeerAnswer(state: Snapshot, reply: PeerMessage, at: number) {
  const source = latestTasks(state.entries, reply.batchId).find(
    (e) => e.roomId === reply.roomId && e.task!.waitingPeer?.messageId === reply.inReplyTo,
  )
  if (
    !source ||
    !source.task?.waitingPeer ||
    source.task.waitingPeer.replyId ||
    (source.status !== 'running' && source.status !== 'done')
  )
    throw Error('提问已结束')
  const waitingPeer = {
    ...source.task.waitingPeer,
    replyId: reply.id,
    answeredBy: reply.fromTaskKey,
  }
  const updated = { ...source, task: { ...source.task, waitingPeer }, updatedAt: at }
  const entries = state.entries.map((e) => {
    if (e === source) return updated
    const task = e.task
    if (
      task?.batchId !== reply.batchId ||
      !task.replyFor ||
      task.replyFor.messageId !== reply.inReplyTo
    )
      return e
    const marked = { ...e, task: { ...task, replyFor: { ...task.replyFor, replyId: reply.id } } }
    return e.status === 'queued' ? stop(marked, at) : marked
  })
  const next = { ...state, entries }
  return updated.status === 'done' ? advanceTask(next, updated, at) : next
}

export function advanceTask(state: Snapshot, row: Entry, at: number) {
  if (row.post?.implementation) {
    if (row.status !== 'done') return stopBatch(state, row.id, at)
    return state
  }
  const task = row.task!
  // A tool reply commits before its read-only process exits. If the process
  // then fails, releasing its directory may be the last step before integration.
  const answered = task.phase === 'peer_reply' && task.replyFor?.replyId
  if (row.status !== 'done' && !(answered && row.status === 'failed')) return state
  const room = state.rooms.find((r) => r.id === row.roomId)
  const root = state.entries.find((e) => e.id === task.batchId)
  if (
    !root ||
    root.status !== 'done' ||
    !room?.chat?.participants ||
    room.chat.version !== root.post?.groupVersion ||
    room.chat.memberId !== task.ownerId
  )
    return state
  const latest = latestTasks(state.entries, task.batchId)
  const append = (member: Member, next: GroupTask) => {
    const e = makeTask(room, root, member, next, at, crypto.randomUUID())
    if (next.phase === 'help') e.project = undefined
    return { ...state, entries: [...state.entries, e] }
  }
  if (task.phase === 'help') {
    const source = latest.find((e) => e.task?.workId === task.workId)
    if (!source || !source.task?.help || !row.result.trim()) return state
    return append(recipient(state.members, source.memberId), resume(source.task, room, row.result))
  }
  if (task.phase !== 'peer_reply' && !latest.includes(row)) return state
  if (task.phase !== 'peer_reply' && batchComplete(latest)) {
    const chat = { ...room.chat, phaseEpoch: (room.chat.phaseEpoch ?? 0) + 1 }
    return { ...state, rooms: state.rooms.map((r) => (r === room ? { ...room, chat } : r)) }
  }
  if (task.waitingPeer?.replyId)
    return append(recipient(state.members, row.memberId), resumeAnswered(task, room))
  if (task.phase === 'work') {
    // A live target may still answer during its own turn. Only dispatch a
    // separate read-only turn once both original turns have finished.
    const replies: Entry[] = []
    for (const source of latest) {
      const pending = source.task!.waitingPeer
      if (source.status !== 'done' || !pending || pending.replyId) continue
      const target = latest.find((e) => e.task!.key === pending.toTaskKey)
      if (target?.status !== 'done' || (target !== row && source !== row)) continue
      if (
        state.entries.some(
          (e) =>
            e.task?.batchId === task.batchId && e.task.replyFor?.messageId === pending.messageId,
        )
      )
        continue
      const reply = makeTask(
        room,
        root,
        recipient(state.members, target.memberId),
        {
          ...target.task!,
          phase: 'peer_reply',
          dependsOn: undefined,
          help: undefined,
          checks: undefined,
          waitingPeer: undefined,
          peerAnswer: undefined,
          answer: undefined,
          delivery: undefined,
          replyFor: {
            messageId: pending.messageId,
            fromTaskKey: source.task!.key,
            title: pending.title,
          },
        },
        at,
        crypto.randomUUID(),
      )
      replies.push(reply)
    }
    if (replies.length) state = { ...state, entries: [...state.entries, ...replies] }
  }
  if (task.help) {
    if (row.memberId === task.ownerId || task.answer) return state
    return append(recipient(state.members, task.ownerId), {
      ...task,
      phase: 'help',
      checks: undefined,
    })
  }
  if (
    !task.multi ||
    task.phase === 'integrate' ||
    activePeerReply(state.entries, task.batchId) ||
    latest.some((e) => e.task!.phase === 'integrate' || e.status !== 'done' || !e.task!.delivery)
  )
    return state
  const workers = implementers(state, room, root.post!.implementation!.assignees)
  const member =
    workers.find((m) => m.id === task.ownerId) ??
    workers.find((m) => latest.some((e) => e.memberId === m.id))
  if (!member) return state
  return append(member, {
    workId: crypto.randomUUID(),
    batchId: task.batchId,
    ownerId: task.ownerId,
    phase: 'integrate',
    key: 'integrate',
    title: '集成与清理',
    instruction: '按各任务交付合并成果、提交并清理本批临时工作区。',
    multi: true,
    baseBranch: task.baseBranch,
    baseHead: task.baseHead,
    dirty: task.dirty,
    planVersion: task.planVersion,
    boardVersion: room.board?.version ?? 0,
    dependsOn: latest.map((e) => e.task!.key),
  })
}

// A user can unblock a task in the same room after the leader has had an
// opportunity to help. The original workId and frozen plan stay intact.
export function answerTask(
  state: Snapshot,
  room: Room,
  source: Entry,
  text: string,
  id: string,
  at: number,
) {
  const task = source.task
  const root = state.entries.find((e) => e.id === task?.batchId)
  if (
    !task ||
    (!task.help && !canAnswerPeer(source, state.entries)) ||
    source.status !== 'done' ||
    !root ||
    room.chat?.version !== root.post?.groupVersion ||
    !latestTasks(state.entries, task.batchId).includes(source) ||
    state.entries.some(
      (e) =>
        e.task?.workId === task.workId &&
        e.task.phase === 'help' &&
        ['queued', 'running', 'stopping', 'unknown'].includes(e.status),
    )
  )
    throw Error('任务正在处理或已收到答复')
  const actor = recipient(state.members, source.memberId, source.actor?.version ?? 0)
  if (!implementers(state, room).includes(actor)) throw Error('请重新确认成员')
  const answer = task.waitingPeer
    ? { messageId: task.waitingPeer.messageId, fromTaskKey: 'user', text }
    : text
  const next = makeTask(room, root, actor, resume(task, room, answer), at, id)
  return { ...state, entries: [...state.entries, next] }
}
