import type { Entry, Snapshot, Room, References } from './model.ts'
import { publicEntry } from './chat.ts'
import { discussionRecord } from './discussion.ts'

import {
  boardSections,
  prefixes,
  type BoardChange,
  type GroupBoard,
  type PublishedPlan,
} from './board-model.ts'
export {
  boardSections,
  type BoardSection,
  type BoardItem,
  type GroupBoard,
  type PublishedPlan,
} from './board-model.ts'
// The public conversation is the source of truth. Never read provider logs or
// forward internal routing decisions as a member's public answer.
export function groupMessages(entries: Entry[], roomId: string) {
  const rows = entries.filter((e) => e.roomId === roomId && e.post?.group && !e.post.contact)
  const { asked } = discussionRecord(rows)
  const messages: {
    messageId: string
    entryId: string
    version: number
    memberId: string
    part: 'result' | 'text'
    text: string
  }[] = []
  for (const row of rows) {
    const e = publicEntry(row)
    const sender = e.post?.sender
    if (e.questionId && e.text)
      messages.push({
        messageId: e.questionId,
        entryId: e.id,
        version: e.version,
        memberId: sender?.memberId ?? 'user',
        part: 'text',
        text: e.text,
      })
    if (
      e.messageId &&
      e.status === 'done' &&
      !asked.has(e.id) &&
      e.role !== 'arrange' &&
      e.role !== 'audit' &&
      e.result
    )
      messages.push({
        messageId: e.messageId,
        entryId: e.id,
        version: e.version,
        memberId: e.memberId,
        part: 'result',
        text: e.result,
      })
  }
  return messages
}

export function changeBoard(
  state: Snapshot,
  room: Room,
  patch: BoardChange,
  author: string,
  at: number,
) {
  if (!room.chat?.participants) throw Error('请在群聊中编辑消息板')
  const old = room.board
  if ((old?.version ?? 0) !== patch.baseVersion)
    throw Error('消息板版本已更新，请读取最新版本后再编辑')
  const user = author === 'user'
  if (old?.goalByUser && !user && patch.goal !== undefined && old.goal !== patch.goal)
    throw Error('不能改写用户指定的目标')
  const items = old?.items.slice() ?? []
  const counters = { ...old?.counters }
  const editable = (id: string) => {
    const index = items.findIndex((item) => item.id === id)
    if (index === -1) throw Error('消息板条目不存在')
    const current = items[index]!
    if (!user && (current.confirmed || current.author === 'user'))
      throw Error('不能改写用户编辑或已确认的条目')
    return index
  }
  for (const id of patch.remove ?? []) items.splice(editable(id), 1)
  let messages: ReturnType<typeof groupMessages> | undefined
  for (const row of patch.items ?? []) {
    const index = row.id ? editable(row.id) : items.length
    if (row.id && items[index]?.section !== row.section) throw Error('不能更改条目所属栏目')
    if (row.sources?.length) {
      messages ??= groupMessages(state.entries, room.id)
      if (row.sources.some((id) => !messages!.some((m) => m.messageId === id)))
        throw Error('引用的本群消息不存在')
    }
    if (
      !user &&
      row.section === 'requirement' &&
      !row.sources?.some((id) => messages?.some((m) => m.messageId === id && m.memberId === 'user'))
    )
      throw Error('用户要求需要引用用户原话')
    const id =
      row.id ?? prefixes[row.section] + (counters[row.section] = (counters[row.section] ?? 0) + 1)
    items[index] = {
      id,
      section: row.section,
      text: row.text,
      sources: row.sources,
      confirmed: (user && row.confirmed) || undefined,
      author,
    }
  }
  const board: GroupBoard = {
    version: patch.baseVersion + 1,
    items,
    counters,
    at,
    author,
    goal: patch.goal ?? old?.goal ?? '',
    goalByUser: old?.goalByUser || (user && patch.goal !== undefined),
  }
  return { ...state, rooms: state.rooms.map((r) => (r === room ? { ...room, board } : r)) }
}

export function publishPlan(
  state: Snapshot,
  room: Room,
  input: Pick<PublishedPlan, 'title' | 'body' | 'boardVersion'> & {
    baseVersion: number
    allowUnresolved?: boolean
  },
  author: string,
  at: number,
) {
  if (!room.chat?.participants || room.chat.memberId !== author) throw Error('请由当前群负责人定稿')
  if (
    (room.publication?.version ?? 0) !== input.baseVersion ||
    (room.board?.version ?? 0) !== input.boardVersion
  )
    throw Error('方案或消息板版本已更新，请先读取最新版本')
  const { baseVersion, allowUnresolved, ...content } = input
  const disputes = room.board?.items.filter((i) => i.section === 'dispute').map((i) => i.id)
  if (disputes?.length && !allowUnresolved)
    throw Error(
      '消息板仍有未解决的分歧点（' +
        disputes.join('、') +
        '），请先收敛解决或传 allowUnresolved=true 显式确认',
    )
  const publication: PublishedPlan = { ...content, version: baseVersion + 1, author, at }
  return { ...state, rooms: state.rooms.map((r) => (r === room ? { ...room, publication } : r)) }
}

export function boardMarkdown(board: GroupBoard) {
  return (
    [
      '# 群消息板 v' + board.version,
      '## 目标',
      board.goal,
      ...Object.entries(boardSections).flatMap(([key, name]) => [
        '## ' + name,
        ...board.items
          .filter((i) => i.section === key)
          .map(
            (i) =>
              '- ' +
              i.id +
              ' ' +
              (i.confirmed ? '[用户确认] ' : '') +
              i.text +
              (i.sources?.length ? ' · ' + i.sources.join(' ') : ''),
          ),
      ]),
    ].join('\n\n') + '\n'
  )
}

export function references(input: References, state: Snapshot, room: Room): References {
  const { refs, boardRefs, planVersion, section } = input
  if (!refs && !boardRefs && !planVersion && !section) return {}
  if (!room.chat?.participants) throw Error('群引用只能在本群使用')
  if (refs) {
    const available = groupMessages(state.entries, room.id)
    if (refs.some((id) => !available.some((m) => m.messageId === id)))
      throw Error('引用的本群消息不存在')
  }
  if (
    boardRefs &&
    ((input.boardVersion && input.boardVersion !== room.board?.version) ||
      boardRefs.some((id) => !room.board?.items.some((i) => i.id === id)))
  )
    throw Error('请重新确认消息板条目和版本')
  if ((planVersion && planVersion !== room.publication?.version) || (section && !planVersion))
    throw Error('请重新确认方案版本')
  return {
    refs,
    boardRefs,
    boardVersion: boardRefs ? room.board?.version : undefined,
    planVersion,
    section,
  }
}
