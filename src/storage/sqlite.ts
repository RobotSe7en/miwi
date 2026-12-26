import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { initialSnapshot, modified, type Store, type NativeFact } from '../app/ports.ts'
import type { Command, Entry, Room, Snapshot, Member } from '../app/public.ts'

// Existing 0.1 installs retain rows and request IDs. No credentials in the database.
const baseSchema = `
  CREATE TABLE state (revision INTEGER NOT NULL);
  INSERT INTO state VALUES (0);
  CREATE TABLE receipts (id TEXT PRIMARY KEY);
  CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT, description TEXT, canWrite INTEGER);
  CREATE TABLE rooms (id TEXT PRIMARY KEY, name TEXT, leadId TEXT, createdAt INTEGER);
  CREATE TABLE entries (
    id TEXT PRIMARY KEY, roomId TEXT, memberId TEXT, kind TEXT, text TEXT, status TEXT,
    version INTEGER, createdAt INTEGER, updatedAt INTEGER, result TEXT, error TEXT, originId TEXT
  );`

const extra = {
  members: 'driver executable args home model archived',
  rooms: 'project designerId executorId reviewerId',
  entries: 'direct project worktree diff files blocked applied reportTo proposal',
}

const taskFields =
  'role criteria returnResult tests recovery external externalNote question capability inPlace reportIds previousStatus startedAt'

const columns = {
  members: 'id name description canWrite',
  rooms: 'id name leadId createdAt',
  entries: 'id roomId memberId kind text status version createdAt updatedAt result error originId',
}
type Table = keyof typeof columns
const tables = Object.keys(columns) as Table[]
const boolean = new Set([
  'canWrite',
  'archived',
  'direct',
  'applied',
  'returnResult',
  'question',
  'inPlace',
  'external',
])
const structured = new Set(['args', 'files', 'project', 'reportIds'])

function decode(row: Record<string, unknown>) {
  const record: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (v === null) continue
    record[k] = boolean.has(k) ? Boolean(v) : structured.has(k) ? JSON.parse(String(v)) : v
  }
  if (record.files) {
    const { files, diff, blocked, ...entry } = record
    return { ...entry, changes: { files, diff, blocked } }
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
      if (version > 3) throw new Error('数据库版本较新，请升级 Miwi')
      this.db.exec('PRAGMA busy_timeout=500; PRAGMA journal_mode=WAL;')
      if (version > 0 && version < 3 && filename !== ':memory:')
        this.db.prepare('VACUUM INTO ?').run(filename + '.v' + version + '-' + Date.now() + '.bak')
      if (version < 3)
        this.transaction('BEGIN IMMEDIATE', () => {
          if (version < 2) {
            if (!version) this.db.exec(baseSchema)
            for (const table of tables)
              for (const field of extra[table].split(' ')) {
                this.db.exec(
                  `ALTER TABLE ${table} ADD COLUMN ${field} ${boolean.has(field) ? 'INTEGER' : 'TEXT'}`,
                )
              }
            this.db.exec(
              'CREATE TABLE sessions (key TEXT PRIMARY KEY, handle TEXT NOT NULL); PRAGMA user_version=2',
            )
          }
          for (const field of taskFields.split(' '))
            this.db.exec(
              'ALTER TABLE entries ADD COLUMN ' +
                field +
                (boolean.has(field) || field === 'startedAt' ? ' INTEGER' : ' TEXT'),
            )
          this.db.exec(`
            ALTER TABLE receipts ADD COLUMN operation TEXT;
            ALTER TABLE receipts ADD COLUMN roomId TEXT;
            CREATE TABLE attempts (entryId TEXT PRIMARY KEY,pid INTEGER,sessionId TEXT,turnId TEXT,state TEXT,tests TEXT);
            CREATE TABLE identities (memberId TEXT PRIMARY KEY,identity TEXT NOT NULL);
            PRAGMA user_version=3;
          `)
          if (version) return this.read()
          const seed = initialSnapshot()
          this.save(seed)
          return seed
        })
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  // Native handles are private to the task process and are not part of a snapshot.
  session(key: string): string | undefined {
    return this.db.prepare('SELECT handle FROM sessions WHERE key=?').get(key)?.handle as
      | string
      | undefined
  }
  remember(key: string, handle: string) {
    this.db.prepare('INSERT OR REPLACE INTO sessions VALUES (?,?)').run(key, handle)
  }

  fact(id: string): NativeFact {
    const row = this.db
      .prepare('SELECT pid,sessionId,turnId,state,tests FROM attempts WHERE entryId=?')
      .get(id)
    return row ? Object.fromEntries(Object.entries(row).filter(([, v]) => v != null)) : {}
  }
  observe(id: string, update: NativeFact) {
    const row = { ...this.fact(id), ...update }
    this.db
      .prepare('INSERT OR REPLACE INTO attempts VALUES (?,?,?,?,?,?)')
      .run(
        id,
        row.pid ?? null,
        row.sessionId ?? null,
        row.turnId ?? null,
        row.state ?? null,
        row.tests ?? null,
      )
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
    const rows = (table: Table) =>
      this.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(decode)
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
    if (
      existing.operation &&
      ['chat', 'review', 'handover'].includes(command.type) &&
      'text' in command &&
      this.db.prepare('SELECT text FROM entries WHERE id=?').get(id)?.text !== command.text
    )
      throw Error('此请求编号对应的内容不同')
    return true
  }
  private operation(command: Command) {
    // Immutable message text already has its own row. Only mutable card edits need their original input.
    if (command.type === 'chat' || command.type === 'review' || command.type === 'handover') {
      const { text, ...fields } = command
      return JSON.stringify(fields)
    }
    return JSON.stringify(command)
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
          command && 'roomId' in command ? command.roomId : null,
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
    this.db.prepare('UPDATE state SET revision = ?').run(next.revision)
    if (previous && next.rooms.length < previous.rooms.length) {
      for (const room of previous.rooms)
        if (!next.rooms.some((r) => r.id === room.id)) {
          this.db
            .prepare(
              'DELETE FROM attempts WHERE entryId IN (SELECT id FROM entries WHERE roomId=?)',
            )
            .run(room.id)
          this.db.prepare('DELETE FROM sessions WHERE instr(key,?)=1').run(room.id + '_')
          this.db.prepare('UPDATE receipts SET operation=NULL WHERE roomId=?').run(room.id)
          this.db.prepare('DELETE FROM entries WHERE roomId=?').run(room.id)
          this.db.prepare('DELETE FROM rooms WHERE id=?').run(room.id)
        }
    }
    for (const table of tables) {
      if (next[table] === previous?.[table]) continue
      const rows = modified<Room | Entry | Member>(previous?.[table] ?? [], next[table])
      if (!rows.length) continue
      const fields = (
        columns[table] +
        ' ' +
        extra[table] +
        (table === 'entries' ? ' ' + taskFields : '')
      ).split(' ')
      const statement = this.db.prepare(`INSERT OR REPLACE INTO ${table} (rowid,${fields.join(',')})
        VALUES ((SELECT rowid FROM ${table} WHERE id=?),${fields.map(() => '?').join(',')})`)
      for (const row of rows) {
        const flat: Record<string, unknown> = {
          ...row,
          ...('changes' in row ? row.changes : undefined),
        }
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
