import type { DatabaseSync } from 'node:sqlite'
export const schemaVersion = 9

// The live schema only contains data used by agent conversations.
export const columns = {
  members: 'id name description canWrite driver executable args home model archived persona'.split(
    ' ',
  ),
  rooms:
    'id kind name title projectKey project leadId dmMemberId team participants chatVersion coordinated authoritySeq note createdAt'.split(
      ' ',
    ),
  entries: (
    'id roomId memberId text status version createdAt updatedAt startedAt result error rootId parentId batchId slotId ' +
    'resumesEntryId blindBatchId waitingBatchId sessionKey fresh readOnly waitingUser depth absent paired authoritySeq ' +
    'noteSeenVersion firstTextAt continuation capability recovery actor sender quote mentions approvals project usage'
  ).split(' '),
}
type Table = keyof typeof columns
export const tables = Object.keys(columns) as Table[]
export const boolean = new Set(['canWrite', 'archived', 'fresh', 'readOnly', 'waitingUser'])
const integer = new Set([
  ...boolean,
  'createdAt',
  'updatedAt',
  'startedAt',
  'version',
  'chatVersion',
  'authoritySeq',
  'depth',
  'noteSeenVersion',
  'firstTextAt',
])

function createTable(db: DatabaseSync, table: Table) {
  const schema = columns[table].map((field) => {
    if (field === 'id') return 'id TEXT PRIMARY KEY'
    if (field === 'driver') return 'driver TEXT NOT NULL'
    return field + (integer.has(field) ? ' INTEGER' : ' TEXT')
  })
  db.exec('CREATE TABLE ' + table + ' (' + schema.join(',') + ')')
}

export function setup(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE state(revision INTEGER NOT NULL);
    INSERT INTO state VALUES(0);
    CREATE TABLE receipts(id TEXT PRIMARY KEY, operation TEXT, roomId TEXT);
    CREATE TABLE sessions(key TEXT PRIMARY KEY,handle TEXT NOT NULL);
    CREATE TABLE attempts(entryId TEXT PRIMARY KEY,pid INTEGER,sessionId TEXT,turnId TEXT,state TEXT);
    CREATE TABLE identities(memberId TEXT PRIMARY KEY,identity TEXT NOT NULL);
    CREATE TABLE execution_steps (entryId TEXT NOT NULL,position INTEGER NOT NULL,data TEXT NOT NULL,
        PRIMARY KEY(entryId,position)) WITHOUT ROWID;
  `)
  for (const table of tables) createTable(db, table)
  db.exec('PRAGMA user_version=' + schemaVersion)
}
