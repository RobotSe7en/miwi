import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  initialSnapshot,
  modified,
  removedEntries,
  type Store,
  type NativeFact,
} from '../app/ports.ts'
import type { Command, Entry, Room, Snapshot, Member, ExecutionStep } from '../app/public.ts'

import { columns, tables, boolean, setup, schemaVersion } from './schema.ts'
type Table = keyof typeof columns
const structured = new Set([
  'args',
  'project',
  'persona',
  'actor',
  'team',
  'coordinated',
  'participants',
  'note',
  'sender',
  'quote',
  'mentions',
  'approvals',
  'usage',
])
function decode(row: Record<string, unknown>) {
  const record: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (v === null) continue
    record[k] = boolean.has(k) ? Boolean(v) : structured.has(k) ? JSON.parse(String(v)) : v
  }
  return record
}

export class SQLiteStore implements Store {
  private readonly db: DatabaseSync
  private cached?: Snapshot
  constructor(filename: string) {
    this.db = new DatabaseSync(filename)
    try {
      const version = Number(this.db.prepare('PRAGMA user_version').get()!.user_version)
      if (version !== schemaVersion) {
        if (
          version !== 0 ||
          this.db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' LIMIT 1",
            )
            .get()
        )
          throw Error('数据库格式不受支持，仅支持版本 ' + schemaVersion)
        this.transaction('BEGIN IMMEDIATE', () => {
          setup(this.db)
          const seed = initialSnapshot()
          this.save(seed)
          return seed
        })
      }
      this.db.exec('PRAGMA busy_timeout=500; PRAGMA journal_mode=WAL;')
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  saveStep(entryId: string, step: ExecutionStep) {
    this.db
      .prepare('INSERT OR REPLACE INTO execution_steps VALUES (?,?,?)')
      .run(entryId, step.index, JSON.stringify(step))
  }

  steps(entryId: string): ExecutionStep[] {
    return this.db
      .prepare('SELECT data FROM execution_steps WHERE entryId=? ORDER BY position')
      .all(entryId)
      .map((row) => JSON.parse(String(row.data)) as ExecutionStep)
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
      const detail =
        table === 'entries'
          ? ` ,(SELECT max(position)+1 FROM execution_steps WHERE entryId=entries.id) AS stepCount`
          : ''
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
    // Compare immutable originals only on duplicate delivery, never on the normal write path.
    if (existing.operation && command.type === 'answerQuestion') {
      const row = this.db.prepare('SELECT result FROM entries WHERE id=?').get(command.entryId)
      if (row && row.result !== command.text) throw Error('此请求编号对应的内容不同')
    }
    if (
      existing.operation &&
      (command.type === 'chat' || command.type === 'handover' || command.type === 'setScope')
    ) {
      const text = command.type === 'setScope' ? command.handoverText : command.text
      if (text !== undefined) {
        const row = this.db.prepare('SELECT text,quote FROM entries WHERE id=?').get(id)
        if (
          row &&
          (row.text !== text ||
            (command.type === 'chat' &&
              command.quote &&
              JSON.parse(String(row.quote)).text !== command.quote.text))
        )
          throw Error('此请求编号对应的内容不同')
      }
    }
    return true
  }
  private operation(command: Command) {
    // A receipt identifies the operation and its versions, never a transcript.
    const fields: Record<string, unknown> = { ...command }
    for (const key of ['text', 'handoverText', 'body', 'locked', 'instructions']) delete fields[key]
    if (command.type === 'setScope' && command.handoverText) fields.handover = true
    if (command.type === 'chat' && command.quote) {
      const { entryId, version, part } = command.quote
      fields.quote = { entryId, version, part }
    }
    return JSON.stringify(fields)
  }
  transact(
    requestId: string,
    change: (current: Snapshot) => Snapshot,
    command?: Command,
  ): Snapshot {
    return this.transaction('BEGIN IMMEDIATE', () => {
      const current = this.read()
      const receipt = this.db
        .prepare('INSERT OR IGNORE INTO receipts(id,operation,roomId) VALUES (?,?,?)')
        .run(
          requestId,
          command ? this.operation(command) : null,
          command && 'roomId' in command
            ? ('newChatId' in command && command.newChatId) || command.roomId
            : null,
        )
      if (!receipt.changes && command) this.received(requestId, command)
      if (!receipt.changes) return current
      const next = change(current)
      if (next.revision !== current.revision + 1) throw new Error('快照版本必须递增一次')
      this.save(next, current)
      return next
    })
  }

  private transaction(begin: 'BEGIN' | 'BEGIN IMMEDIATE', run: () => Snapshot): Snapshot {
    this.db.exec(begin)
    try {
      const next = run()
      this.db.exec('COMMIT')
      this.cached = next
      return next
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private save(next: Snapshot, previous?: Snapshot) {
    this.db.prepare('UPDATE state SET revision=?').run(next.revision)
    if (
      previous &&
      (next.rooms.length < previous.rooms.length || next.entries.length < previous.entries.length)
    ) {
      const retained = new Set(next.rooms.map((r) => r.id))
      const deleted = new Set(previous.rooms.filter((r) => !retained.has(r.id)).map((r) => r.id))
      const cleared = removedEntries(previous, next)
      const removed = new Set(cleared)
      for (const row of previous.entries) {
        if (!deleted.has(row.roomId) && !removed.has(row.id)) continue
        this.db.prepare('DELETE FROM sessions WHERE key=?').run(row.sessionKey)
        this.db.prepare('DELETE FROM attempts WHERE entryId=?').run(row.id)
        this.db.prepare('DELETE FROM execution_steps WHERE entryId=?').run(row.id)
        this.db.prepare('DELETE FROM entries WHERE id=?').run(row.id)
        this.db.prepare('UPDATE receipts SET operation=NULL WHERE id=?').run(row.id)
      }
      for (const id of deleted) {
        this.db.prepare('DELETE FROM rooms WHERE id=?').run(id)
        this.db.prepare('UPDATE receipts SET operation=NULL WHERE roomId=?').run(id)
      }
    }
    for (const table of tables) {
      if (next[table] === previous?.[table]) continue
      const rows = modified<Room | Entry | Member>(previous?.[table] ?? [], next[table])
      for (const row of rows) {
        const previousRow = previous?.[table].find((r) => r.id === row.id)
        const flat: Record<string, unknown> = { ...row }
        const old: Record<string, unknown> | undefined = previousRow && { ...previousRow }
        const fields = columns[table].filter((k) => !old || old[k] !== flat[k])
        if (!fields.length) continue
        const values = fields.map((k) => {
          const v = flat[k]
          if (v == null) return null
          return boolean.has(k)
            ? Number(v)
            : structured.has(k)
              ? JSON.stringify(v)
              : (v as SQLInputValue)
        })
        if (old)
          this.db
            .prepare(`UPDATE ${table} SET ${fields.map((f) => f + '=?')} WHERE id=?`)
            .run(...values, row.id)
        else
          this.db
            .prepare(`INSERT INTO ${table} (${fields}) VALUES (${fields.map(() => '?')})`)
            .run(...values)
      }
    }
  }
  close() {
    if (this.db.isOpen) this.db.close()
  }
}
