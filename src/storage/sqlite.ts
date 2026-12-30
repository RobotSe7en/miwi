import {GroupArchive} from './groups.ts'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { alignGroupOwners, initialSnapshot, modified, removedEntries, type Store, type NewPeerMessage, type NativeFact } from '../app/ports.ts'
import type { Command, Entry, Room, Snapshot, Member, ExecutionStep } from '../app/public.ts'

import { columns, tables, boolean, setup, setupChats, schemaVersion } from './schema.ts'
type Table = keyof typeof columns
const structured = new Set([
  'args',
  'project',
  'reportIds',
  'persona',
  'actor',
  'cooperation',
  'team',
  'coordinated',
  'relay',
  'authority',
  'grant',
  'chat',
  'contactTitles',
  'post',
  'plan',
  'inference',
  'board',
  'publication',
  'task',
])

function decode(row: Record<string, unknown>) {
  const record: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (v === null) continue
    record[k] = boolean.has(k) ? Boolean(v) : structured.has(k) ? JSON.parse(String(v)) : v
  }
  // Previous versions stored automatic reviewers in team JSON. Leave prior
  // transcripts intact and keep obsolete fields out of editable assignments.
  if (Array.isArray(record.team)) for (const row of record.team) delete row.reviewerId
  return record
}

export class SQLiteStore implements Store {
  private readonly db: DatabaseSync
  private cached?: Snapshot
  private groups: GroupArchive
  private inTransaction = false
  peerHeaders(roomId: string, batchId: string, sinceSeq?: number) {
    return this.groups.peerHeaders(roomId, batchId, sinceSeq)
  }
  peerMessages(roomId: string, batchId: string) { return this.groups.peerMessages(roomId, batchId) }
  peerMessage(roomId: string, id: string) { return this.groups.peerMessage(roomId, id) }
  savePeerMessage(message: NewPeerMessage, options?: { answerId?: string; supersedeId?: string }) {
    if (!this.inTransaction) throw Error('同伴消息必须在写事务内保存')
    return this.groups.savePeerMessage(message, options)
  }
  board(id:string,version:number){return this.groups.board(id,version)}
  plan(id:string,version:number){return this.groups.plan(id,version)}
  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    try {
      const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version)
      if (version !== schemaVersion) {
        if (version !== 0 || this.db.prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' LIMIT 1",
        ).get()) throw Error('数据库格式不受支持，仅支持版本 ' + schemaVersion)
        this.transaction('BEGIN IMMEDIATE', () => {
          setup(this.db)
          const seed = initialSnapshot()
          this.save(seed)
          return seed
        })
      }
      this.db.exec('PRAGMA busy_timeout=500; PRAGMA journal_mode=WAL;')
      setupChats(this.db)
      this.groups=new GroupArchive(this.db,filename)
      if (version === schemaVersion) {
        // Older databases allowed a different chair per group. Only persist
        // changed chats and retired queued deliveries, once, before recovery.
        this.transaction('BEGIN IMMEDIATE', () => {
          const previous = this.read()
          const aligned = alignGroupOwners(previous, Date.now(), true)
          if (aligned === previous) return previous
          const next = { ...aligned, revision: previous.revision + 1 }
          this.save(next, previous)
          return next
        })
      }
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  saveStep(entryId: string, step: ExecutionStep) {
    // Older clients can still open this history as an ordinary progress note.
    const record = step.kind === 'thinking' ? { ...step, kind: 'update', noteKind: step.kind } : step
    this.db
      .prepare('INSERT OR REPLACE INTO execution_steps VALUES (?,?,?)')
      .run(entryId, step.index, JSON.stringify(record))
  }

  steps(entryId: string): ExecutionStep[] {
    return this.db
      .prepare('SELECT data FROM execution_steps WHERE entryId=? ORDER BY position')
      .all(entryId)
      .map((row) => {
        const step = JSON.parse(String(row.data))
        if (step.kind === 'update' && step.noteKind === 'thinking') {
          step.kind = step.noteKind
          delete step.noteKind
        }
        return step
      })
  }

  // Native handles are private to the agent process and are not part of a snapshot.
  session(key: string): string | undefined {
    return this.db.prepare('SELECT handle FROM sessions WHERE key=?').get(key)?.handle as
      string | undefined
  }
  remember(key: string, handle: string) {
    this.db.prepare('INSERT OR REPLACE INTO sessions VALUES (?,?)').run(key, handle)
  }

  fact(id: string): NativeFact {
    const row = this.db
      .prepare('SELECT pid,sessionId,turnId,state FROM attempts WHERE entryId=?')
      .get(id)
    return row ? Object.fromEntries(Object.entries(row).filter(([, v]) => v != null)) : {}
  }
  observe(id: string, update: NativeFact) {
    const row = { ...this.fact(id), ...update }
    this.db
      .prepare('INSERT OR REPLACE INTO attempts VALUES (?,?,?,?,?)')
      .run(id, row.pid ?? null, row.sessionId ?? null, row.turnId ?? null, row.state ?? null)
  }
  identity(memberId: string) {
    return this.db.prepare('SELECT identity FROM identities WHERE memberId=?').get(memberId)
      ?.identity as string | undefined
  }
  bind(memberId: string, identity: string) {
    this.db.prepare('INSERT OR IGNORE INTO identities VALUES (?,?)').run(memberId, identity)
    if (this.identity(memberId) !== identity)
      throw Error('成员账号、程序或配置已变化，为避免误发，请重新确认并以新成员接入。')
  }

  load(): Snapshot {
    return this.transaction('BEGIN', () => this.read())
  }
  private read(): Snapshot {
    const revision = Number(this.db.prepare('SELECT revision FROM state').get()!.revision)
    if (this.cached?.revision === revision) return this.cached
    const rows = (table: Table) => {
      const detail = table === 'entries'
        ? `, (SELECT max(position)+1 FROM execution_steps WHERE entryId=entries.id) AS stepCount,
              (SELECT data FROM group_tasks WHERE entryId=entries.id) AS task,
              (SELECT questionId FROM group_message_refs WHERE entryId=entries.id) AS questionId,
              (SELECT messageId FROM group_message_refs WHERE entryId=entries.id) AS messageId,
              (SELECT data FROM group_plans WHERE entryId=entries.id) AS plan,
              (SELECT data FROM inference WHERE entryId=entries.id) AS inference,
              (SELECT data FROM deliveries JOIN posts ON postId = posts.id WHERE entryId=entries.id) AS post`
        : table === 'rooms'
          ? `, (SELECT data FROM chats WHERE roomId=rooms.id) AS chat,
               (SELECT data FROM group_board_versions WHERE roomId=rooms.id ORDER BY version DESC LIMIT 1) AS board,
               (SELECT data FROM group_publications WHERE roomId=rooms.id ORDER BY version DESC LIMIT 1) AS publication,
               (SELECT title FROM chat_titles WHERE roomId=rooms.id) AS title,
               (SELECT data FROM contact_titles WHERE roomId=rooms.id) AS contactTitles` : ''
      return this.db.prepare(`SELECT *${detail} FROM ${table} ORDER BY rowid`).all().map(decode)
    }
    return {
      revision,
      members: rows('members') as unknown as Member[],
      rooms: rows('rooms') as unknown as Room[],
      entries: rows('entries') as unknown as Entry[],
    }
  }

  // Check a duplicate before an external operation as well as inside the transaction.
  received(id: string, command: Command) {
    const existing = this.db.prepare('SELECT operation FROM receipts WHERE id=?').get(id)
    if (!existing) return false
    if (existing.operation && existing.operation !== this.operation(command))
      throw Error('此请求编号对应的内容不同')
    const text = command.type === 'chat' || command.type === 'handover' ? command.text :
      command.type === 'setScope' ? command.handoverText : undefined
    if (existing.operation && text !== undefined &&
      this.db.prepare('SELECT text FROM entries WHERE id=?').get(id)?.text !== text)
      throw Error('此请求编号对应的内容不同')
    if (existing.operation && command.type === 'chat' && command.quote &&
      this.db.prepare("SELECT json_extract(data,'$.quote.text') AS text FROM posts WHERE id=?")
        .get(id)?.text !== command.quote.text)
      throw Error('此请求编号对应的内容不同')
    return true
  }
  private operation(command: Command) {
    // Check large immutable bodies from their original rows only on a duplicate.
    if (command.type === 'chat' && command.quote) {
      const { text, quote, ...fields } = command
      return JSON.stringify({ ...fields, quote:[quote.entryId,quote.version,quote.part] })
    }
    if (command.type === 'chat' || command.type === 'handover') {
      const { text, ...fields } = command
      return JSON.stringify(fields)
    }
    if (command.type === 'setScope' && command.handoverText !== undefined) {
      const { handoverText, ...fields } = command
      return JSON.stringify({ ...fields, handover: true })
    }
    return JSON.stringify(command)
  }
  transact(
    requestId: string,
    change: (current: Snapshot) => Snapshot,
    command?: Command,
  ): Snapshot {
    let before:Room[]=[]
    const result=this.transaction('BEGIN IMMEDIATE', () => {
      const current = this.read()
      before=current.rooms
      const receipt = this.db
        .prepare('INSERT OR IGNORE INTO receipts(id,operation,roomId) VALUES (?,?,?)')
        .run(
          requestId,
          command ? this.operation(command) : null,
          command && 'roomId' in command ? ('newChatId' in command && command.newChatId) || command.roomId : null,
        )
      if (!receipt.changes && command) this.received(requestId, command)
      if (!receipt.changes) return current
      const next = change(current)
      if (next.revision !== current.revision + 1) throw new Error('快照版本必须递增一次')
      if (command?.type === 'deleteChat' && next.rooms.length === current.rooms.length)
        this.clearChat(current, next, command)
      this.groups.save(next,current)
      this.save(next, current)
      return next
    })
    this.groups.sync(before,result.rooms)
    return result
  }

  private transaction(begin: 'BEGIN' | 'BEGIN IMMEDIATE', run: () => Snapshot): Snapshot {
    this.db.exec(begin)
    this.inTransaction = begin === 'BEGIN IMMEDIATE'
    try {
      const next = run()
      this.db.exec('COMMIT')
      this.cached = next
      return next
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.inTransaction = false
    }
  }

  private deleteHistory(ids: string, parameter: string) {
    for (const table of ['attempts','execution_steps','group_tasks','group_plans','inference','deliveries'])
      this.db.prepare(`DELETE FROM ${table} WHERE entryId IN (${ids})`).run(parameter)
    this.db.prepare(`DELETE FROM posts WHERE id IN (${ids})`).run(parameter)
    this.db.prepare(`DELETE FROM entries WHERE id IN (${ids})`).run(parameter)
  }

  private clearChat(current: Snapshot, next: Snapshot, command: Extract<Command,{type:'deleteChat'}>) {
    const { roomId, contactId } = command
    const deleted = removedEntries(current, next)
    if (deleted) {
      const list = JSON.stringify(deleted)
      this.deleteHistory('SELECT value FROM json_each(?)', list)
      this.db.prepare('UPDATE receipts SET operation=NULL WHERE id IN (SELECT value FROM json_each(?))').run(list)
    }
    if (!contactId) {
      this.groups.remove(roomId)
      this.db.prepare('DELETE FROM chats WHERE roomId=?').run(roomId)
    }
    this.db.prepare(`UPDATE receipts SET operation=NULL WHERE roomId=? AND
      json_extract(operation,'$.contactId') IS ? AND
      json_extract(operation,'$.type') IN ('setChat','renameChat','editBoard','answerTask','deleteChat')`)
      .run(roomId,contactId ?? null)
    // Native handles can retain a transcript. Delegated work has its own lane,
    // even when the lead started it in a private conversation.
    const delegated = new Map<string,string>()
    for (const e of current.entries)
      if (e.roomId === roomId && e.cooperation?.contact)
        delegated.set(e.cooperation.workId, e.cooperation.leadId)
    const drop = this.db.prepare('DELETE FROM sessions WHERE key=?')
    const prefix = roomId + '_'
    for (const row of this.db.prepare('SELECT key FROM sessions WHERE instr(key,?)=1').all(prefix)) {
      const slot = String(row.key).slice(prefix.length)
      const contact = slot.match(/^(.+)_contact-/)?.[1]
      const work = slot.match(/_delegated-([^_]+)/)?.[1]
      if ((contact ?? (work ? delegated.get(work) : undefined)) === contactId) drop.run(row.key!)
    }
  }

  private save(next: Snapshot, previous?: Snapshot) {
    this.db.prepare('UPDATE state SET revision = ?').run(next.revision)
    if (previous && next.rooms.length < previous.rooms.length) {
      for (const room of previous.rooms)
        if (!next.rooms.some((r) => r.id === room.id)) {
          this.deleteHistory('SELECT id FROM entries WHERE roomId=?',room.id)
          this.db.prepare('DELETE FROM sessions WHERE instr(key,?)=1').run(room.id + '_')
          this.db.prepare('UPDATE receipts SET operation=NULL WHERE roomId=?').run(room.id)
          this.groups.remove(room.id)
          this.db.prepare('DELETE FROM chats WHERE roomId=?').run(room.id)
          this.db.prepare('DELETE FROM chat_titles WHERE roomId=?').run(room.id)
          this.db.prepare('DELETE FROM contact_titles WHERE roomId=?').run(room.id)
          this.db.prepare('DELETE FROM rooms WHERE id=?').run(room.id)
        }
    }
    if (next.rooms !== previous?.rooms) {
      for (const room of modified(previous?.rooms ?? [], next.rooms)) {
        const old = previous?.rooms.find(r => r.id === room.id)
        if (room.title !== old?.title) {
          if (room.title) this.db.prepare('INSERT OR REPLACE INTO chat_titles VALUES (?,?)').run(room.id, room.title)
          else this.db.prepare('DELETE FROM chat_titles WHERE roomId=?').run(room.id)
        }
        if (room.contactTitles !== old?.contactTitles) {
          if (room.contactTitles) this.db.prepare('INSERT OR REPLACE INTO contact_titles VALUES (?,?)')
            .run(room.id, JSON.stringify(room.contactTitles))
          else this.db.prepare('DELETE FROM contact_titles WHERE roomId=?').run(room.id)
        }
        if (room.chat && room.chat !== old?.chat)
          this.db.prepare('INSERT OR REPLACE INTO chats VALUES (?,?)').run(room.id, JSON.stringify(room.chat))
      }
    }
    for (let i = previous?.entries.length ?? 0; i < next.entries.length; i++) {
      const { post, id, roomId } = next.entries[i]!
      if (!post) continue
      if (post.id === id)
        this.db.prepare('INSERT INTO posts VALUES (?,?,?)').run(id, roomId, JSON.stringify(post))
      this.db.prepare('INSERT INTO deliveries VALUES (?,?)').run(id, post.id)
    }
    for (const table of tables) {
      if (next[table] === previous?.[table]) continue
      const rows = modified<Room | Entry | Member>(previous?.[table] ?? [], next[table])
      if (!rows.length) continue
      const fields = columns[table]
      const statement = this.db.prepare(`INSERT OR REPLACE INTO ${table} (rowid,${fields.join(',')})
        VALUES ((SELECT rowid FROM ${table} WHERE id=?),${fields.map(() => '?').join(',')})`)
      for (const row of rows) {
        if ('task' in row && row.task)
          this.db.prepare('INSERT OR REPLACE INTO group_tasks VALUES (?,?)').run(row.id,JSON.stringify(row.task))
        if ('plan' in row && row.plan)
          this.db.prepare('INSERT OR REPLACE INTO group_plans VALUES (?,?)').run(row.id, JSON.stringify(row.plan))
        if ('inference' in row && row.inference)
          this.db.prepare('INSERT OR REPLACE INTO inference VALUES (?,?)').run(row.id, JSON.stringify(row.inference))
        const flat: Record<string, unknown> = { ...row }
        const values = fields.map((key) => {
          const value = flat[key]
          if (value == null) return null
          if (boolean.has(key)) return Number(value)
          return structured.has(key) ? JSON.stringify(value) : (value as SQLInputValue)
        })
        statement.run(row.id, ...values)
      }
    }
  }
  close() {
    if (this.db.isOpen) this.db.close()
  }
}
