import { taskPrompt } from './task-tools.ts'
import { references } from '../core/board.ts'
import { arrangementPrompt, coordinatorNotes } from './handoff.ts'
import {
  allowedFollowup,
  citesDisagreement,
  discussionCandidates,
  panelCurrent,
  type Followup,
} from '../core/discussion.ts'
import { discussionContext, discussionReplies } from '../core/discussion-context.ts'
import { discussionPrompt } from './discussion-prompt.ts'
import { messageEntry } from '../core/chat.ts'
import { sanitizeRosterText, withoutPaths } from '../core/labels.ts'
import { authorName, recipient } from '../core/routing.ts'
import { ToolInputError, UnknownRecipient, type GroupTools, type GroupRecords } from './ports.ts'
import type { Entry, Quotation, Room, Snapshot } from './public.ts'

// This tool has no parameter for room, author, history or arbitrary source IDs.
// It can quote only text the caller has actually received.
function excerpt(
  parent: Entry | undefined,
  text: string | undefined,
  replies: ReturnType<typeof discussionReplies>,
): Quotation | undefined {
  if (!text) return
  if (parent?.text.includes(text))
    return { entryId: parent.id, part: 'text', version: parent.version, text }
  const shared = parent?.post?.quote
  if (shared?.text.includes(text)) return { ...shared, text }
  const reply = replies.find((r) => r.parts.some((part) => part.includes(text)))?.row
  if (reply) return { entryId: reply.id, part: 'result', version: reply.version, text }
  throw new ToolInputError('未发送。只能引用本轮实际收到的原文，请逐字选取连续片段，不要改写。')
}

function alreadyForwarded(state: Snapshot, postId: string) {
  const ids = new Set(state.entries.filter((e) => e.post?.id === postId).map((e) => e.id))
  return state.entries.some((e) => e.post?.sender && ids.has(e.post.sender.entryId))
}

export function groupTools(
  parent: Entry,
  room: Room,
  state: Snapshot,
  save: (change: (state: Snapshot) => Snapshot) => void,
  load: () => Snapshot,
): GroupTools | undefined {
  const { post } = parent
  const chat = room.chat
  if (
    !post?.group ||
    post.implementation ||
    parent.task ||
    (!post.panel &&
      (post.sender || chat?.memberId !== parent.memberId || alreadyForwarded(state, post.id))) ||
    !chat?.participants?.includes(parent.memberId) ||
    (!post.panel && chat.version !== post.groupVersion)
  )
    return
  const panel = post.panel
  const candidates = panel ? discussionCandidates(parent, state.entries) : undefined
  if (
    panel &&
    ((parent.role !== 'moderate' && parent.role !== 'conclude') ||
      !panelCurrent(parent, room, state.members))
  )
    return
  const choices = state.members.filter(
    (m) =>
      !m.archived &&
      m.id !== parent.memberId &&
      chat.participants!.includes(m.id) &&
      (!candidates || candidates.includes(m.id)),
  )
  const source = panel ? state.entries.find((e) => e.id === panel.rootId)! : parent
  const response = parent.role === 'conclude'
  const replies = panel
    ? discussionReplies(parent, state.entries).filter(
        (r) =>
          !response ||
          ((r.row.role === 'respond' || r.row.role === 'alternative') &&
            r.row.post?.id === post.id),
      )
    : []
  const selectQuote = (quote?: string) => excerpt(response ? undefined : source, quote, replies)
  let followup: Followup | undefined
  function schedule(next: Followup) {
    const current = load()
    const target = current.rooms.find((r) => r.id === room.id)
    if (
      followup ||
      !target ||
      !panelCurrent(parent, target, current.members) ||
      !allowedFollowup(parent, current.entries, next) ||
      current.entries.find((e) => e.id === parent.id)?.status !== 'running'
    )
      throw Error('已经安排发言或本轮已结束')
    followup = next
    return '已安排。请结束本轮，收到答复后再总结。'
  }
  const explore =
    panel && parent.role === 'moderate'
      ? async (memberId: string) => {
          if (!choices.some((m) => m.id === memberId)) throw new UnknownRecipient('只能选受邀成员')
          return schedule({ kind: 'alternative', memberId })
        }
      : undefined
  if (!choices.length && !panel) return
  const roster = (members: typeof choices) =>
    members.map((m) => m.id + ' | ' + sanitizeRosterText(m.name)).join('\n')
  const sender = {
    entryId: parent.id,
    memberId: parent.memberId,
    name: authorName(recipient(state.members, parent.memberId), parent),
  }
  return {
    explore,
    converge:
      parent.role === 'moderate' && choices.length >= 2
        ? async (input) => {
            const current = load()
            const target = current.rooms.find((r) => r.id === room.id)
            if (!target || !citesDisagreement(target, input.boardRefs))
              throw new ToolInputError('请引用当前消息板的分歧点 D 或待解决问题 Q')
            const next: Followup = {
              kind: 'converge',
              memberIds: input.memberIds,
              text: input.text,
              references: references(input, current, target),
            }
            if (!allowedFollowup(parent, current.entries, next))
              throw new ToolInputError('请至少选择两位不同的受邀成员')
            return schedule(next)
          }
        : undefined,
    get followup() {
      return followup
    },
    memberIds: choices.map((m) => m.id),
    followupFrom: panel ? (response ? 'response' : 'discussion') : undefined,
    roster: roster(choices),
    describeCall(name, input) {
      if (!input || typeof input !== 'object') return
      const { memberId, text, quote, refs, boardRefs, planVersion } = input as Record<
        string,
        unknown
      >
      if (name === 'explore_alternative' && explore && Object.keys(input).length === 1) {
        const target = choices.find((m) => m.id === memberId)
        if (target && withoutPaths(target.name) === target.name)
          return '邀请成员重新构思 → ' + sanitizeRosterText(target.name)
      }
      if (name !== 'mention_member') return
      if (typeof text !== 'string' || !text.trim()) return
      if (panel && !quote && !refs && !boardRefs && !planVersion) return
      if (quote !== undefined) {
        if (typeof quote !== 'string') return
        try {
          selectQuote(quote)
        } catch {
          return
        }
      }
      const target = choices.find((m) => m.id === memberId)
      if (target && withoutPaths(target.name) === target.name)
        return '邀请群成员回复 → ' + sanitizeRosterText(target.name)
    },
    async mention(input) {
      const { memberId, text, quote, fresh } = input
      const latest = load()
      const targetRoom = latest.rooms.find((r) => r.id === room.id)
      if (!targetRoom) throw new ToolInputError('群聊已关闭')
      const refs = references(input, latest, targetRoom)
      const original = choices.find((m) => m.id === memberId)
      if (!original) throw new UnknownRecipient('只能选择群内另一位成员')
      const selected = selectQuote(quote)
      if (panel) {
        if (!selected && !refs.refs && !refs.boardRefs && !refs.planVersion)
          throw new ToolInputError('未发送。追问需要引用原话、消息编号、消息板条目或方案。')
        return schedule({
          kind: 'question',
          memberId,
          text,
          quote: selected,
          references: refs,
          fresh,
        })
      }
      const id = crypto.randomUUID()
      save((current) => {
        const active = current.entries.find((e) => e.id === parent.id)
        const target = current.rooms.find((r) => r.id === room.id)
        if (
          active?.status !== 'running' ||
          !target?.chat ||
          target.chat.version !== chat.version ||
          !target.chat.participants?.includes(memberId)
        )
          throw Error('此轮已结束或群成员已变更')
        if (alreadyForwarded(current, post.id)) throw Error('这条消息已转交')
        const member = recipient(current.members, memberId, original.persona?.version ?? 0)
        const delivery = messageEntry(target, member, id, text, Date.now(), {
          post: {
            id,
            group: true,
            groupVersion: chat.version,
            phaseEpoch: post.phaseEpoch,
            authority: post.authority,
            paired: post.paired,
            sender,
            quote: selected,
            ...refs,
            context: fresh ? 'fresh' : undefined,
          },
        })
        return { ...current, entries: [...current.entries, delivery] }
      })
      return '已发送给' + sanitizeRosterText(original.name) + '，对方会直接在群里回答。请结束本轮。'
    },
  }
}

// A quote is immutable data, not an instruction to read the source entry.
export function addressedText(entry: Entry) {
  const { sender, quote } = entry.post ?? {}
  return [
    sender && '群负责人「' + sanitizeRosterText(sender.name) + '」发来消息',
    entry.text,
    quote && '引用的原文\n' + quote.text,
  ]
    .filter(Boolean)
    .join('\n\n')
}

// A continued reply appends only the question and its public excerpt.
export function groupMessage(
  entry: Entry,
  state: Snapshot,
  tools?: GroupTools,
  continued = false,
  previous?: Entry,
  updates?: string,
  records?: GroupRecords,
) {
  const panel = entry.post?.panel
  const last = continued ? previous : undefined
  if (entry.task || entry.post?.implementation)
    return taskPrompt(entry, state, entry.task ? previous : last, records)
  if (entry.role === 'arrange') return arrangementPrompt(entry, state, last, updates)
  if (!panel) {
    const returning = last && (last.role || last.task || last.post?.implementation)
    const introduce =
      !continued || returning || last?.post?.groupVersion !== entry.post?.groupVersion
    return [
      introduce &&
        (entry.post?.sender
          ? '群负责人请你接手以下工作，直接在群里答复。'
          : '你是群负责人。直接回答用户，掌握团队的已交付成果，不要把成员建议当作已确认的决定。'),
      introduce &&
        tools &&
        '需要请另一位群成员接手时，调用一次 mention_member，可引用本条原文。在 text 中附上接手人需要的上下文。正文中的 @ 不会投递，勿等待或轮询。群成员编号仅供工具使用。',
      introduce && tools?.roster,
      !entry.post?.sender && coordinatorNotes(entry, state, last),
      addressedText(entry),
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  return discussionPrompt(discussionContext(entry, state, continued, previous), tools)
}
