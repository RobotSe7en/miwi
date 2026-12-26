import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { SQLiteStore } from '../src/storage/sqlite.ts'

// Keep the exact schema from 0.1.0 (39b1818) independent of production migrations.
// The test also runs from a source archive without Git history.
const schemaV1 = `
  CREATE TABLE state (revision INTEGER NOT NULL);
  INSERT INTO state VALUES (0);
  CREATE TABLE receipts (id TEXT PRIMARY KEY);
  CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT, description TEXT, canWrite INTEGER);
  CREATE TABLE rooms (id TEXT PRIMARY KEY, name TEXT, leadId TEXT, createdAt INTEGER);
  CREATE TABLE entries (
    id TEXT PRIMARY KEY, roomId TEXT, memberId TEXT, kind TEXT, text TEXT, status TEXT,
    version INTEGER, createdAt INTEGER, updatedAt INTEGER, result TEXT, error TEXT, originId TEXT
  );
  PRAGMA user_version = 1;
`

function legacyDatabase(path: string) {
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA journal_mode=WAL')
    db.exec(schemaV1)
    db.exec(`
      UPDATE state SET revision = 9;
      INSERT INTO receipts VALUES ('already-sent');
      INSERT INTO members VALUES ('sage','Sage','规划',0), ('forge','Forge','实施',1);
      INSERT INTO rooms VALUES ('a','报表','sage',1), ('b','订单','forge',2);
      INSERT INTO entries VALUES
        ('c','a','sage','chat','如何筛选','done',3,3,4,'复用筛选条件','',NULL),
        ('t','b','forge','task','导出订单','failed',5,5,6,'','执行中断',NULL),
        ('r','b','forge','task','重试导出','accepted',6,7,8,'完成','','t');
    `)
  } finally {
    db.close()
  }
}

function contents(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const rows = (table: string) => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    return {
      version,
      sessions: version >= 2 ? rows('sessions') : [],
      members: rows('members'),
      rooms: rows('rooms'),
      entries: rows('entries'),
      receipts: rows('receipts'),
      revision: rows('state')[0]?.revision,
    }
  } finally {
    db.close()
  }
}

test('0.1.0 升级仅备份一次，保留项目、消息、任务及回执，重开可续接各项目独立会话', () => {
  const directory = mkdtempSync(join(tmpdir(), 'miwi-upgrade-'))
  const path = join(directory, 'rooms.sqlite')
  const backups = () => readdirSync(directory).filter((name) => name.endsWith('.bak'))
  let store: SQLiteStore | undefined
  try {
    legacyDatabase(path)
    const before = contents(path)
    expect(before.version).toBe(1)
    store = new SQLiteStore(path)
    expect(backups()).toHaveLength(1)
    const [backup] = backups()
    expect(contents(join(directory, backup!))).toEqual(before)
    expect(contents(path).version).toBe(3)
    const migrated = store.load()
    expect(migrated).toEqual({
      revision: before.revision,
      members: before.members.map((m) => ({ ...m, canWrite: Boolean(m.canWrite) })),
      rooms: before.rooms,
      entries: before.entries.map((e) => ({ ...e, originId: e.originId ?? undefined })),
    })
    expect(store.session('a_sage_lead')).toBeUndefined()
    store.remember('a_sage_lead', 'first-turn')
    store.remember('b_sage_lead', 'other-project')
    store.remember('a_sage_lead', 'latest-turn')
    const updated = store.transact('set-roles', (state) => ({
      ...state,
      revision: state.revision + 1,
      rooms: state.rooms.map((room) => (room.id === 'a' ? { ...room, executorId: 'forge' } : room)),
    }))
    store.close()

    store = new SQLiteStore(path)
    expect(store.load()).toEqual(updated)
    expect(store.session('a_sage_lead')).toBe('latest-turn')
    expect(store.session('b_sage_lead')).toBe('other-project')
    expect(store.session('a_sage_direct')).toBeUndefined()
    expect(
      store.transact('already-sent', () => {
        throw new Error('旧请求不能再次执行')
      }),
    ).toEqual(updated)
    expect(backups()).toEqual([backup])
    expect(contents(join(directory, backup!))).toEqual(before)
  } finally {
    store?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('0.2.0 的项目、变更与原生会话升级至 v3，重开后复用旧会话且仅备份一次', () => {
  const directory = mkdtempSync(join(tmpdir(), 'miwi-upgrade-v2-'))
  const path = join(directory, 'rooms.sqlite')
  const backups = () => readdirSync(directory).filter((name) => name.endsWith('.bak'))
  let store: SQLiteStore | undefined
  try {
    legacyDatabase(path)
    const db = new DatabaseSync(path)
    try {
      // Reproduce 71977ed's v1 → v2 upgrade without consulting today's schema.
      for (const [table, fields] of Object.entries({
        members: 'driver executable args home model archived',
        rooms: 'project designerId executorId reviewerId',
        entries: 'direct project worktree diff files blocked applied reportTo proposal',
      })) {
        for (const field of fields.split(' ')) {
          const type = ['archived', 'direct', 'applied'].includes(field) ? 'INTEGER' : 'TEXT'
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${field} ${type}`)
        }
      }
      db.exec(`
        CREATE TABLE sessions (key TEXT PRIMARY KEY, handle TEXT NOT NULL);
        INSERT INTO sessions VALUES ('a_sage_lead','lead-turn'), ('a_sage_direct','private-turn');
        UPDATE members SET driver='acp', args='["acp"]' WHERE id='sage';
        UPDATE rooms SET executorId='forge' WHERE id='a';
        UPDATE entries SET files='["orders.csv"]', diff='+row', applied=1 WHERE id='r';
        PRAGMA user_version=2;
      `)
    } finally {
      db.close()
    }
    const before = contents(path)
    store = new SQLiteStore(path)
    const [backup] = backups()
    expect(backup).toMatch(/\.v2-\d+\.bak$/)
    expect(contents(join(directory, backup!))).toEqual(before)
    expect(contents(path).version).toBe(3)
    const migrated = store.load()
    expect(migrated.members[0]).toMatchObject({ driver: 'acp', args: ['acp'] })
    expect(migrated.rooms[0]?.executorId).toBe('forge')
    expect(migrated.entries[2]).toMatchObject({
      applied: true,
      changes: { files: ['orders.csv'], diff: '+row' },
    })
    const updated = store.transact('new-draft', (state) => ({
      ...state,
      revision: state.revision + 1,
      entries: state.entries.map((e) =>
        e.id === 't' ? { ...e, status: 'draft' as const, reportTo: 'forge', returnResult: true } : e,
      ),
    }))
    store.close()
    store = new SQLiteStore(path)
    expect(store.load()).toEqual(updated)
    expect(store.session('a_sage_lead')).toBe('lead-turn')
    expect(store.session('a_sage_direct')).toBe('private-turn')
    expect(backups()).toEqual([backup])
  } finally {
    store?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
