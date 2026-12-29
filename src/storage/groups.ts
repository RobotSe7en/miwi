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
import { modified } from '../app/ports.ts'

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
        next.entries[i] = { ...e, ...ids }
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
    for (const table of ['group_message_refs', 'group_board_versions', 'group_publications'])
      this.db.prepare('DELETE FROM ' + table + ' WHERE roomId=?').run(id)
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
      if (next.length < previous.length)
        for (const old of previous) {
          if (next.some((r) => r.id === old.id) || (!old.board && !old.publication)) continue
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
