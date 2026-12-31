import { canRead } from '../core/project-history.ts'
import type { Entry, Snapshot } from '../core/model.ts'
import { formatNote } from '../core/note.ts'
import { latestInBatch } from '../core/orchestration.ts'
import { visibleReply } from '../core/message-text.ts'

function replies(state: Snapshot, entry: Entry, resumed: boolean) {
  const origin = state.rooms.find((r) => r.id === entry.roomId)!
  const rows = latestInBatch(state.entries, entry.resumesEntryId!).filter((row) => {
    if (!entry.paired || row.roomId === entry.roomId) return true
    const target = state.rooms.find((r) => r.id === row.roomId)
    return target && canRead(state, origin, entry, target)
  })
  let original: Entry | undefined
  if (!resumed) {
    original = state.entries.find((e) => e.id === entry.resumesEntryId)
    while (original?.resumesEntryId) {
      const id = original.resumesEntryId
      original = state.entries.find((e) => e.id === id)
    }
  }
  if (rows.some((e) => e.blindBatchId)) rows.sort((a, b) => a.id.localeCompare(b.id))
  return [
    ...(original?.quote ? ['引用原文\n' + original.quote.text] : []),
    ...(original ? ['原始请求\n' + original.text] : []),
    '请根据以下答复继续处理原请求，指出分歧、证据与缺席情况。',
    ...rows.map((e) => {
      if (e.waitingUser === false) return '你的问题：' + e.text + '\n用户答复：' + e.result
      return (
        (e.actor?.name ?? e.memberId) +
        '\n' +
        (e.absent
          ? '缺席（' + (e.absent === 'timeout' ? '超时' : '已跳过') + '）'
          : visibleReply(e.result))
      )
    }),
  ].join('\n\n')
}
export function buildPrompt(
  state: Snapshot,
  entry: Entry,
  resumed: boolean,
  nativeReadOnly: boolean,
  tools = true,
) {
  const room = state.rooms.find((r) => r.id === entry.roomId)!
  const agent = state.members.find((m) => m.id === entry.memberId)!
  const previous =
    resumed &&
    state.entries.findLast(
      (e) =>
        e.id !== entry.id &&
        e.sessionKey === entry.sessionKey &&
        e.status === 'done' &&
        e.waitingUser == null,
    )
  const note = room.note
  const duty = room.team?.find((m) => m.memberId === agent.id)?.duty
  const message =
    entry.mentions
      ?.reduceRight((text, { start, end }) => text.slice(0, start) + text.slice(end), entry.text)
      .trim() || entry.text
  const guidance = entry.blindBatchId
    ? '独立只读评审。独立推理，不与其他评审交流，不派发任务或提问。只按需查阅当前聊天。'
    : tools
      ? '使用 list_chats、list_members 查找明确的聊天和成员编号，read_chat 按需查阅记录。send_message 默认只读，blind 独立评审，fresh 新会话。waitForReply 或 ask_user 后结束本轮，系统将自动续接。负责人可用 manage_chat、manage_member 和 update_note。直接回复用户请写正文。'
      : ''
  return [
    note && (!previous || previous.noteSeenVersion !== note.version) && formatNote(note),
    !resumed &&
      agent.persona &&
      '你的角色是「' + agent.name + '」。\n' + agent.persona.instructions,
    !resumed && duty && '本项目分工为「' + duty + '」。',
    !resumed && guidance,
    entry.sender && !entry.resumesEntryId && '来自「' + entry.sender.name + '」的消息',
    entry.quote && '引用原文\n' + entry.quote.text,
    entry.resumesEntryId ? replies(state, entry, resumed) : message,
    entry.readOnly && !nativeReadOnly && '本轮只读，请勿修改任何文件或执行写入操作。',
  ]
    .filter(Boolean)
    .join('\n\n')
}
