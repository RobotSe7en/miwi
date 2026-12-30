import { acceptPeerAnswer, waitForPeer } from '../core/group-tasks.ts'
import { latestTasks } from '../core/task-state.ts'
import {
  peerAnswer,
  peerContext,
  peerEnvelopes,
  peerNotice,
  peerQuestion,
  peerVisible,
} from '../core/peer-chat.ts'
import { ToolInputError, type GroupRecords, type ResourceHandlers } from './ports.ts'
import type { Entry, Snapshot } from './public.ts'
import { page } from './page.ts'

type Save = (change: (s: Snapshot) => Snapshot) => void

function peerIndex(records: GroupRecords, entry: Entry, sinceSeq = 0) {
  const batchId = entry.task!.batchId
  return (
    records.peerHeaders?.(entry.roomId, batchId, sinceSeq) ??
    records.peerMessages(entry.roomId, batchId)
  )
}

// Spoken replies and explicit tool calls commit the same state transition.
export function recordPeerReply(
  entry: Entry,
  input: Parameters<NonNullable<ResourceHandlers['reply_peer_message']>>[0],
  records: GroupRecords,
  save: Save,
) {
  let id = ''
  save((state) => {
    const ctx = peerContext(state, entry)
    const question = records.peerMessage(ctx.roomId, input.inReplyTo)
    const at = Date.now()
    const reply = records.savePeerMessage(peerAnswer(ctx, input, question, at), {
      answerId: input.inReplyTo,
    })
    id = reply.id
    return acceptPeerAnswer(state, reply, at)
  })
  return '已答复 ' + input.inReplyTo + '，答复编号 ' + id
}

export function peerTools(
  entry: Entry,
  load: () => Snapshot,
  save: Save,
  handlers: ResourceHandlers,
  records: GroupRecords,
) {
  const task = entry.task!
  const messages = (sinceSeq?: number) => peerIndex(records, entry, sinceSeq)
  let seenPeerSeq = messages().at(-1)?.seq ?? 0

  handlers.read_peer_messages = (input) => {
    const ctx = peerContext(load(), entry)
    if (input.id) {
      const m = records.peerMessage(ctx.roomId, input.id)
      if (!m || m.batchId !== ctx.batchId || (!ctx.owner && !peerVisible(m, ctx.key)))
        throw new ToolInputError('找不到本任务可见的同伴消息')
      const { body, ...envelope } = m
      return JSON.stringify({ ...envelope, ...page(body, input) })
    }
    const { offset = 0, limit = 20, sinceSeq, includeAll } = input
    const visible = peerEnvelopes(messages(sinceSeq), {
      taskKey: ctx.key,
      owner: ctx.owner,
      sinceSeq,
      includeAll,
    })
    const end = offset + Math.min(limit, 40)
    const batch = visible.slice(offset, end)
    seenPeerSeq = Math.max(seenPeerSeq, batch.at(-1)?.seq ?? 0)
    return JSON.stringify({ messages: batch, nextOffset: end < visible.length ? end : undefined })
  }
  handlers.reply_peer_message = (input) => recordPeerReply(entry, input, records, save)
  if (task.phase === 'peer_reply') return
  if (task.phase === 'work') {
    handlers.ask_peer = (input) => {
      let id = ''
      save((state) => {
        const ctx = peerContext(state, entry)
        const at = Date.now()
        const question = records.savePeerMessage(
          peerQuestion(ctx, input, messages(), state.entries, at),
        )
        id = question.id
        return waitForPeer(state, ctx.row, question, at)
      })
      return '已发出提问 ' + id + '，请结束本轮等待答复。'
    }
  }
  handlers.notify_peer = (input) => {
    let id = ''
    save((state) => {
      const notice = peerNotice(peerContext(state, entry), input, messages(), Date.now())
      id = records.savePeerMessage(notice, { supersedeId: input.supersedes }).id
      return state
    })
    return '已通知同伴 ' + id
  }

  // Only non-terminal calls carry a reminder. Never echo a message body.
  const remind = (result: string) => {
    const added = messages(seenPeerSeq)
    const fresh = peerEnvelopes(
      added.filter((m) => m.fromMemberId !== entry.memberId),
      { taskKey: task.key, sinceSeq: seenPeerSeq },
    )
    seenPeerSeq = added.at(-1)?.seq ?? seenPeerSeq
    if (!fresh.length) return result
    return (
      result +
      '\n同伴新消息（read_peer_messages 按编号查阅） ' +
      fresh.map((m) => m.id + ' ' + m.fromTaskKey + ' ' + m.title).join('、')
    )
  }
  function wrap<T>(run: (input: T) => string) {
    return (input: T) => remind(run(input))
  }
  if (handlers.report_workspace) handlers.report_workspace = wrap(handlers.report_workspace)
  if (handlers.publish_progress) handlers.publish_progress = wrap(handlers.publish_progress)
  if (handlers.read_task) handlers.read_task = wrap(handlers.read_task)
  if (handlers.read_delivery) handlers.read_delivery = wrap(handlers.read_delivery)
  handlers.notify_peer = wrap(handlers.notify_peer)
  if (handlers.read_board) handlers.read_board = wrap(handlers.read_board)
  if (handlers.read_plan) handlers.read_plan = wrap(handlers.read_plan)
}

export function peerPrompt(entry: Entry, state: Snapshot, records: GroupRecords) {
  const task = entry.task!
  const read = (id: string) => {
    const message = records.peerMessage(entry.roomId, id)
    if (message?.batchId !== task.batchId) throw Error('未找到本批同伴消息')
    return [message.body, message.artifacts && JSON.stringify(message.artifacts)]
      .filter(Boolean)
      .join('\n')
  }
  if (task.phase === 'peer_reply') {
    const question = task.replyFor!
    const source = latestTasks(state.entries, task.batchId).find(
      (e) => e.task!.workId === task.workId,
    )?.task
    return [
      '仅只读核查并回答此问题，禁止修改文件或提交。请调用 reply_peer_message 或直接答复后结束本轮。',
      '任务 ' + task.key + ' · ' + task.title,
      JSON.stringify({ workspace: source?.workspace, delivery: source?.delivery }),
      question.messageId + ' 来自 ' + question.fromTaskKey + ' · ' + question.title,
      read(question.messageId),
    ].join('\n')
  }
  // A help turn shares the requesting task's identity, not its private inbox.
  const answer = task.phase === 'work' ? task.peerAnswer : undefined
  const envelopes = peerEnvelopes(peerIndex(records, entry), {
    taskKey: task.phase === 'work' ? task.key : 'chair',
    owner: task.ownerId === entry.memberId,
  })
  return [
    answer &&
      '来自 ' +
        answer.fromTaskKey +
        ' 的答复（' +
        answer.messageId +
        '）\n' +
        (answer.replyId ? read(answer.replyId) : answer.text),
    task.phase === 'work' &&
      task.multi &&
      '可用 notify_peer 共享约定或发现。确需等待同伴时用 ask_peer 并结束本轮，收到答复后自动继续。需要裁决时用 request_help。求助和群内回复均可公开查阅，勿转述定向消息中的私密内容。',
    envelopes.length &&
      '同批消息仅供参考。按需用 read_peer_messages({ id }) 分页读取，收到问题用 reply_peer_message 答复。\n' +
        envelopes.map((m) => JSON.stringify(m)).join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n')
}
