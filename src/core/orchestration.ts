import type { Entry, Room, Snapshot } from './model.ts'
import { messageEntry } from './chat.ts'
import { recipient } from './routing.ts'
import { requireStatus, stop, suspended, update } from './turns.ts'
import { participants } from './team.ts'
import { lastTurn } from './sessions.ts'

export const MAX_DEPTH = 4
export const MAX_CHAIN_STEPS = 24
export const MAX_WAIT_SLOTS = 16

function latest(rows: Entry[]) {
  const slots = new Map<string, Entry>()
  // The store preserves insertion order even when a row is updated.
  for (const row of rows) slots.set(row.slotId ?? row.id, row)
  return [...slots.values()]
}
export function latestInBatch(entries: Entry[], batchId: string) {
  return latest(entries.filter((e) => e.batchId === batchId))
}
export function isSettled(e: Entry) {
  return (e.status === 'done' && !e.waitingBatchId) || (e.status === 'stopped' && !!e.absent)
}
export function blindSealed(entries: Entry[], blindBatchId: string) {
  return latest(entries.filter((e) => e.blindBatchId === blindBatchId)).some((e) => !isSettled(e))
}
// One pass over the latest attempts keeps listing and searching linear in history size.
export function visibleHistory(entries: Entry[], caller: Entry) {
  const sealed = new Set<string>()
  for (const e of latest(entries.filter((e) => e.blindBatchId))) {
    if (!isSettled(e)) sealed.add(e.blindBatchId!)
  }
  if (caller.blindBatchId) sealed.add(caller.blindBatchId)
  return entries.filter((e) => !e.blindBatchId || !sealed.has(e.blindBatchId))
}
export function validActor(state: Snapshot, e: Entry) {
  // A delegated turn must not outlive a revoked grant in a different room.
  for (let child = e; child.parentId;) {
    const parent = state.entries.find((row) => row.id === child.parentId)
    if (!parent) return false
    if (
      parent.roomId !== child.roomId &&
      state.rooms.find((r) => r.id === parent.roomId)?.authoritySeq !== parent.authoritySeq
    )
      return false
    child = parent
  }
  const room = state.rooms.find((r) => r.id === e.roomId)
  const member = state.members.find((m) => m.id === e.memberId && !m.archived)
  return (
    !!room &&
    !!member &&
    room.authoritySeq === e.authoritySeq &&
    (member.persona?.version ?? 0) === (e.actor?.version ?? 0) &&
    (room.kind === 'chat' || participants(room).includes(member.id))
  )
}
const root = (e: Entry) => e.rootId ?? e.id
// Each outstanding batch needs exactly one more entry, even when several sends
// share the batch. A nested request cannot spend its caller's last resume.
function committedSteps(entries: Entry[], caller: Entry) {
  const chain = entries.filter((e) => root(e) === root(caller))
  let count = 0
  for (const e of chain) {
    if (e.parentId || e.resumesEntryId || (e.slotId && e.slotId !== e.id)) count++
    if (e.waitingBatchId && (e.status !== 'done' || suspended(e, chain))) count++
  }
  return count
}
export function canSendWait(
  entries: Entry[],
  caller: Entry,
  room: Room,
  to: string[],
  wait: boolean,
) {
  if (caller.depth >= MAX_DEPTH) throw Error('协作深度已达上限')
  if (
    committedSteps(entries, caller) + to.length + Number(wait && !caller.waitingBatchId) >
    MAX_CHAIN_STEPS
  )
    throw Error('协作步数已达上限')
  if (wait && latestInBatch(entries, caller.id).length + to.length > MAX_WAIT_SLOTS)
    throw Error('等待人数已达上限')
  if (caller.roomId === room.id && to.includes(caller.memberId))
    throw Error('不能在当前聊天给自己发消息')
  for (let child = caller; child.parentId;) {
    const parent = entries.find((e) => e.id === child.parentId)
    if (!parent) break
    if (
      parent.roomId === caller.roomId &&
      parent.memberId === caller.memberId &&
      child.roomId === room.id &&
      to.includes(child.memberId)
    )
      throw Error('请勿沿相同路径重复派发')
    child = parent
  }
}
function patch(state: Snapshot, row: Entry) {
  return { ...state, entries: state.entries.map((e) => (e.id === row.id ? row : e)) }
}
function attach(state: Snapshot, caller: Entry, rows: Entry[], wait: boolean) {
  const next = wait ? patch(state, { ...caller, waitingBatchId: caller.id }) : state
  return { ...next, entries: [...next.entries, ...rows] }
}
export function enqueueBatch(
  state: Snapshot,
  caller: Entry,
  room: Room,
  input: {
    to: string[]
    text: string
    waitForReply?: boolean
    fresh?: boolean
    blind?: boolean
    allowWrite?: boolean
  },
  at: number,
) {
  const { to, text, blind, allowWrite, waitForReply = false } = input
  if (caller.blindBatchId) throw Error('独立只读期间不能派发消息')
  if (blind && to.length < 2) throw Error('独立评审至少需要两位成员')
  canSendWait(state.entries, caller, room, to, waitForReply)
  const sender = recipient(state.members, caller.memberId)
  const blindBatchId = blind ? crypto.randomUUID() : undefined
  const rows = to.map((target) => {
    const member = recipient(state.members, target)
    if (
      allowWrite &&
      (caller.readOnly || blind || !member.canWrite || member.driver === 'local' || !room.project)
    )
      throw Error('没有向该成员授予写入的权限')
    const id = crypto.randomUUID()
    return messageEntry(room, member, id, text, at, state.entries, {
      sender: { entryId: caller.id, memberId: caller.memberId, name: sender.name },
      parentId: caller.id,
      batchId: waitForReply ? caller.id : undefined,
      slotId: id,
      rootId: root(caller),
      depth: caller.depth + 1,
      readOnly: !allowWrite,
      fresh: blind || input.fresh,
      blindBatchId,
      paired: caller.paired,
    })
  })
  return attach(state, caller, rows, waitForReply)
}

export function askUser(state: Snapshot, caller: Entry, question: string, at: number) {
  if (caller.blindBatchId) throw Error('独立评审期间不能向用户提问')
  if (
    latestInBatch(state.entries, caller.id).length >= MAX_WAIT_SLOTS ||
    committedSteps(state.entries, caller) + 1 + Number(!caller.waitingBatchId) > MAX_CHAIN_STEPS
  )
    throw Error('等待数量或步数已达上限')
  const room = state.rooms.find((r) => r.id === caller.roomId)!
  const member = recipient(state.members, caller.memberId)
  const id = crypto.randomUUID()
  const row = messageEntry(room, member, id, question, at, state.entries, {
    waitingUser: true,
    rootId: root(caller),
    parentId: caller.id,
    batchId: caller.id,
    slotId: id,
    depth: caller.depth,
    sender: { entryId: caller.id, memberId: member.id, name: member.name },
    paired: caller.paired,
    readOnly: true,
  })
  return attach(state, caller, [row], true)
}
function narrowerScope(current: Entry['paired'], incoming: Entry['paired']): Entry['paired'] {
  return current === 'main' || incoming === 'main' ? 'main' : (current ?? incoming)
}
export function answerQuestion(
  state: Snapshot,
  entry: Entry,
  text: string,
  at: number,
  paired?: Entry['paired'],
) {
  if (!entry.waitingUser) throw Error('问题已处理')
  requireStatus(entry, 'queued')
  const next = {
    ...update(entry, at, 'done', { result: text }),
    waitingUser: false,
    paired: narrowerScope(entry.paired, paired),
  }
  return settleAndWake(patch(state, next), next, at)
}

function wake(state: Snapshot, caller: Entry, at: number): Snapshot {
  if (!suspended(caller, state.entries)) return state
  const slots = latestInBatch(state.entries, caller.id)
  if (!slots.length || !slots.every(isSettled)) return state
  if (
    !slots.some((e) => e.status === 'done') ||
    !validActor(state, caller) ||
    committedSteps(state.entries, caller) > MAX_CHAIN_STEPS
  ) {
    return patch(state, {
      ...update(caller, at, 'stopped', { error: '没有可用答复、权限已变更或达到协作上限' }),
      waitingBatchId: undefined,
    })
  }
  const room = state.rooms.find((r) => r.id === caller.roomId)!
  const member = recipient(state.members, caller.memberId)
  const row = messageEntry(room, member, crypto.randomUUID(), '汇总答复', at, state.entries, {
    resumesEntryId: caller.id,
    parentId: caller.parentId,
    batchId: caller.batchId,
    slotId: caller.slotId ?? caller.id,
    rootId: root(caller),
    depth: caller.depth,
    readOnly: caller.readOnly,
    approvals: caller.approvals,
    paired: slots.reduce((scope, row) => narrowerScope(scope, row.paired), caller.paired),
  })
  return { ...state, entries: [...state.entries, row] }
}

function cancelChildren(state: Snapshot, entry: Entry, at: number) {
  if (!entry.waitingBatchId) return state
  for (const row of latestInBatch(state.entries, entry.waitingBatchId)) {
    if (isSettled(row)) continue
    state = cancelChildren(state, row, at)
    if (row.status === 'unknown') continue
    const next =
      row.status === 'running'
        ? stop(row, at)
        : row.status === 'stopping'
          ? row
          : update(row, at, 'stopped')
    state = patch(state, {
      ...next,
      waitingBatchId: undefined,
      waitingUser: next.waitingUser ? false : next.waitingUser,
    })
  }
  return patch(state, { ...entry, waitingBatchId: undefined })
}
export function stopTree(state: Snapshot, entry: Entry, at: number) {
  if (entry.waitingUser) throw Error('请停止提问者或答复问题')
  if (!suspended(entry, state.entries)) requireStatus(entry, 'queued', 'running')
  const next = entry.status === 'running' ? stop(entry, at) : update(entry, at, 'stopped')
  return cancelChildren(patch(state, next), next, at)
}
export function settleAndWake(state: Snapshot, entry: Entry, at: number): Snapshot {
  if (entry.status === 'failed' || entry.status === 'stopped')
    state = cancelChildren(state, entry, at)
  const parent = entry.parentId && state.entries.find((e) => e.id === entry.parentId)
  if (parent) state = wake(state, parent, at)
  return wake(state, entry, at)
}
export function replacedDelivery(entry: Entry, entries: Entry[]) {
  return entries.findLast((e) => (e.slotId ?? e.id) === (entry.slotId ?? entry.id))?.id !== entry.id
}
export function retryMode(entry: Entry, state: Snapshot) {
  const { entries } = state
  if (
    !['failed', 'stopped'].includes(entry.status) ||
    entry.absent ||
    entry.waitingUser != null ||
    replacedDelivery(entry, entries)
  )
    return
  if (
    entry.batchId &&
    !entries.some((e) => e.id === entry.parentId && e.waitingBatchId === entry.batchId)
  )
    return
  if (!validActor(state, entry)) return 'edit'
  return 'retry'
}
export function retryEntry(
  state: Snapshot,
  entry: Entry,
  id: string,
  at: number,
  paired?: Entry['paired'],
) {
  const room = state.rooms.find((r) => r.id === entry.roomId)!
  if (retryMode(entry, state) !== 'retry')
    throw Error('此消息已重试或角色与分工已更改，请编辑后发送')
  if (committedSteps(state.entries, entry) >= MAX_CHAIN_STEPS) throw Error('协作步数已达上限')
  const {
    parentId,
    batchId,
    blindBatchId,
    depth,
    readOnly,
    approvals,
    sender,
    quote,
    mentions,
    resumesEntryId,
  } = entry
  const retry = messageEntry(
    room,
    recipient(state.members, entry.memberId),
    id,
    entry.text,
    at,
    state.entries,
    {
      parentId,
      batchId,
      blindBatchId,
      depth,
      readOnly,
      approvals,
      sender,
      quote,
      mentions,
      resumesEntryId,
      fresh:
        room.kind !== 'assistant' || entry.fresh || lastTurn(entry, state.entries)?.id !== entry.id,
      slotId: entry.slotId ?? entry.id,
      rootId: root(entry),
      paired: narrowerScope(entry.paired, paired),
    },
  )
  return { ...state, entries: [...state.entries, retry] }
}
export function skipEntry(state: Snapshot, entry: Entry, at: number) {
  if (
    entry.waitingUser != null ||
    (!entry.batchId && !entry.blindBatchId) ||
    entry.absent ||
    replacedDelivery(entry, state.entries)
  )
    throw Error('无法跳过此消息')
  requireStatus(entry, 'failed', 'stopped', 'queued', 'running')
  // A running process retains its workspace until abort is acknowledged.
  const next = {
    ...update(entry, at, entry.status === 'running' ? 'stopping' : 'stopped'),
    absent: 'skipped' as const,
    waitingUser: undefined,
  }
  const changed = patch(state, next)
  return next.status === 'stopping' ? changed : settleAndWake(changed, next, at)
}

export function affectedWaits(entries: Entry[], rooms: Room[]) {
  const ids = new Set(rooms.map((r) => r.id))
  return entries.filter(
    (e) =>
      ids.has(e.roomId) && !!e.waitingBatchId && (e.status === 'running' || suspended(e, entries)),
  ).length
}
