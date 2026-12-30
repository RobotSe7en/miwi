import { existsSync, mkdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  boardMarkdown,
  type GroupBoard,
  type PublishedPlan,
  type Room,
  type Snapshot,
} from '../app/public.ts'
import { modified, type NewPeerMessage, type PeerMessage, type PeerHeader } from '../app/ports.ts'

function decodeMessage(data: unknown): PeerMessage {
  const { bodyLength, ...message } = JSON.parse(String(data))
  return message
}

// The database owns every version. Markdown files are derived views for
// editors and native agents, never inputs to a transaction.
export class GroupArchive {
  private root?: string
  constructor(
    private db: DatabaseSync,
    file: string,
  ) {
    if (file !== ':memory:') this.root = join(dirname(file), 'groups')
    db.exec(
      'CREATE TABLE IF NOT EXISTS group_peer_messages(roomId TEXT,seq INTEGER,id TEXT,batchId TEXT,data TEXT NOT NULL,PRIMARY KEY(roomId,seq));' +
        // This covering index keeps full message bodies off the tool reminder path.
        "CREATE INDEX IF NOT EXISTS group_peer_headers ON group_peer_messages(roomId,batchId,seq,json_remove(data,'$.body'));" +
        'CREATE TABLE IF NOT EXISTS group_board_versions(roomId TEXT,version INTEGER,data TEXT NOT NULL,PRIMARY KEY(roomId,version));' +
        'CREATE TABLE IF NOT EXISTS group_publications(roomId TEXT,version INTEGER,data TEXT NOT NULL,PRIMARY KEY(roomId,version));' +
        'CREATE TABLE IF NOT EXISTS group_message_refs(entryId TEXT PRIMARY KEY,roomId TEXT,seq INTEGER,questionId TEXT,messageId TEXT,UNIQUE(roomId,seq));',
    )
    // Only older group rows missing a reference need numbering.
    const missing = db
      .prepare(
        "SELECT e.id,e.roomId,e.text,e.role,p.id AS postId,json_extract(p.data,'$.sender.memberId') AS sender FROM entries e JOIN deliveries d ON e.id=d.entryId JOIN posts p ON p.id=d.postId LEFT JOIN group_message_refs r ON e.id=r.entryId WHERE r.entryId IS NULL AND json_extract(p.data,'$.group')=1 ORDER BY e.rowid",
      )
      .all()
    for (const row of missing)
      this.number(
        String(row.id),
        String(row.roomId),
        !!row.text && row.id === row.postId && (!row.sender || row.role === 'respond'),
        row.role !== 'arrange',
      )
    if (this.root) this.restore()
  }

  private number(id: string, roomId: string, question: boolean, reply: boolean) {
    let seq = Number(
      this.db.prepare('SELECT max(seq) AS n FROM group_message_refs WHERE roomId=?').get(roomId)
        ?.n ?? 0,
    )
    const questionId = question ? 'M' + ++seq : undefined
    const messageId = reply ? 'M' + ++seq : undefined
    if (!question && !reply) seq++
    this.db
      .prepare('INSERT INTO group_message_refs VALUES (?,?,?,?,?)')
      .run(id, roomId, seq, questionId ?? null, messageId ?? null)
    return { questionId, messageId }
  }

  save(next: Snapshot, previous: Snapshot) {
    for (let i = previous.entries.length; i < next.entries.length; i++) {
      const e = next.entries[i]!
      if (e.post?.group) {
        const ids = this.number(
          e.id,
          e.roomId,
          !!e.text && e.id === e.post.id && (!e.post.sender || e.role === 'respond'),
          e.role !== 'arrange',
        )
        const answer = e.task?.peerAnswer
        if (e.task && answer?.text && !answer.replyId) {
          const question = this.peerMessage(e.roomId, answer.messageId)
          if (
            !question ||
            question.batchId !== e.task.batchId ||
            question.fromTaskKey !== e.task.key
          )
            throw Error('找不到本任务的同伴提问')
          const reply = this.savePeerMessage(
            {
              roomId: e.roomId,
              batchId: e.task.batchId,
              fromMemberId: 'user',
              fromTaskKey: 'user',
              toTaskKeys: [e.task.key],
              title: question.title,
              kind: 'answer',
              status: 'answered',
              body: answer.text,
              createdAt: e.createdAt,
              inReplyTo: question.id,
            },
            { answerId: question.id },
          )
          const index = next.entries.findLastIndex(
            (row) =>
              row.task?.workId === e.task!.workId &&
              row.task?.waitingPeer?.messageId === question.id,
          )
          const source = next.entries[index]
          if (!source?.task?.waitingPeer) throw Error('提问任务已不存在')
          const waitingPeer = { ...source.task.waitingPeer, replyId: reply.id, answeredBy: 'user' }
          next.entries[index] = { ...source, task: { ...source.task, waitingPeer } }
          next.entries[i] = {
            ...e,
            ...ids,
            task: { ...e.task, peerAnswer: { ...answer, replyId: reply.id } },
          }
        } else next.entries[i] = { ...e, ...ids }
      }
    }
    for (const room of modified(previous.rooms, next.rooms)) {
      const old = previous.rooms.find((r) => r.id === room.id)
      if (room.board && room.board !== old?.board)
        this.db
          .prepare('INSERT INTO group_board_versions VALUES (?,?,?)')
          .run(room.id, room.board.version, JSON.stringify(room.board))
      if (room.publication && room.publication !== old?.publication)
        this.db
          .prepare('INSERT INTO group_publications VALUES (?,?,?)')
          .run(room.id, room.publication.version, JSON.stringify(room.publication))
    }
  }

  remove(id: string) {
    for (const table of [
      'group_message_refs',
      'group_board_versions',
      'group_publications',
      'group_peer_messages',
    ])
      this.db.prepare('DELETE FROM ' + table + ' WHERE roomId=?').run(id)
  }
  peerHeaders(roomId: string, batchId: string, sinceSeq = 0): PeerHeader[] {
    return this.db.prepare(`SELECT json_remove(data,'$.body') AS header FROM group_peer_messages
      WHERE roomId=? AND batchId=? AND seq>? ORDER BY seq`)
      .all(roomId, batchId, sinceSeq).map(row => JSON.parse(String(row.header)))
  }
  peerMessages(roomId: string, batchId: string): PeerMessage[] {
    return this.db.prepare('SELECT data FROM group_peer_messages WHERE roomId=? AND batchId=? ORDER BY seq')
      .all(roomId, batchId).map(row => decodeMessage(row.data))
  }
  peerMessage(roomId: string, id: string): PeerMessage | undefined {
    const row = this.db.prepare('SELECT data FROM group_peer_messages WHERE roomId=? AND seq=? AND id=?')
      .get(roomId, Number(id.slice(1)), id)
    if (row) return decodeMessage(row.data)
  }
  savePeerMessage(message: NewPeerMessage, options: { answerId?: string; supersedeId?: string } = {}): PeerMessage {
    const { roomId, batchId } = message
    const previous = options.answerId ?? options.supersedeId
    if (previous) {
      const answer = !!options.answerId
      const changed = this.db.prepare(`UPDATE group_peer_messages SET data=json_set(data,'$.status',?)
        WHERE roomId=? AND batchId=? AND seq=? AND id=? AND json_extract(data,'$.status')='open'
        AND json_extract(data,'$.kind') IN (${answer ? "'question'" : "'contract','finding'"})`)
        .run(answer ? 'answered' : 'superseded', roomId, batchId, Number(previous.slice(1)), previous)
      if (!changed.changes) throw Error('同伴消息已更新或不存在')
    }
    const seq = Number(this.db.prepare('SELECT max(seq) AS n FROM group_peer_messages WHERE roomId=?').get(roomId)?.n ?? 0) + 1
    const row = { ...message, seq, id: 'P' + seq }
    this.db.prepare('INSERT INTO group_peer_messages VALUES (?,?,?,?,?)')
      .run(roomId, seq, row.id, batchId, JSON.stringify({ ...row, bodyLength: row.body.length }))
    return row
  }
  board(id: string, version: number): GroupBoard | undefined {
    const row = this.db
      .prepare('SELECT data FROM group_board_versions WHERE roomId=? AND version=?')
      .get(id, version)
    if (row) return JSON.parse(String(row.data))
  }
  plan(id: string, version: number): PublishedPlan | undefined {
    const row = this.db
      .prepare('SELECT data FROM group_publications WHERE roomId=? AND version=?')
      .get(id, version)
    if (row) return JSON.parse(String(row.data))
  }
  directory(id: string) {
    return this.root && join(this.root, encodeURIComponent(id).replaceAll('.', '%2E'))
  }
  private write(path: string, text: string) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path + '.tmp', text)
    renameSync(path + '.tmp', path)
  }
  private mirror(roomId: string, board?: GroupBoard, plan?: PublishedPlan, latest = true) {
    const dir = this.directory(roomId)
    if (!dir) return
    if (board) this.write(join(dir, 'BOARD.md'), boardMarkdown(board))
    if (plan) {
      const text = '# ' + plan.title + '\n\n' + plan.body + '\n'
      this.write(join(dir, 'plans', 'v' + plan.version + '.md'), text)
      if (latest) this.write(join(dir, 'PLAN.md'), text)
    }
  }
  private restore() {
    try {
      const latest = this.db
        .prepare('SELECT roomId,max(version) AS version FROM group_board_versions GROUP BY roomId')
        .all()
      for (const row of latest)
        this.mirror(String(row.roomId), this.board(String(row.roomId), Number(row.version)))
      const plans = this.db
        .prepare(
          'SELECT roomId,version,max(version) OVER(PARTITION BY roomId) AS latest FROM group_publications',
        )
        .all()
      for (const row of plans) {
        const id = String(row.roomId),
          version = Number(row.version)
        if (
          row.latest === version ||
          !existsSync(join(this.directory(id)!, 'plans', 'v' + version + '.md'))
        )
          this.mirror(id, undefined, this.plan(id, version), row.latest === version)
      }
    } catch (error) {
      console.warn('群资料文件恢复失败，仍可从数据库读取', error)
    }
  }
  sync(previous: Room[], next: Room[]) {
    if (previous === next || !this.root) return
    try {
      for (const room of modified(previous, next)) {
        const old = previous.find((r) => r.id === room.id)
        this.mirror(
          room.id,
          old?.board !== room.board ? room.board : undefined,
          old?.publication !== room.publication ? room.publication : undefined,
        )
      }
      for (const old of previous) {
        if ((!old.board && !old.publication) || next.some(r => r.id === old.id && (r.board || r.publication))) continue
        const dir = this.directory(old.id)!
        for (const name of ['BOARD.md', 'PLAN.md']) rmSync(join(dir, name), { force: true })
        for (let i = 1; i <= (old.publication?.version ?? 0); i++)
          rmSync(join(dir, 'plans', 'v' + i + '.md'), { force: true })
        for (const path of [join(dir, 'plans'), dir]) if (existsSync(path)) rmdirSync(path)
      }
    } catch (error) {
      console.warn('群资料文件同步失败，数据库已保存', error)
    }
  }
}
