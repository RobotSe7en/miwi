import type { DatabaseSync } from 'node:sqlite'
export const schemaVersion = 8

// The live schema only contains data used by agent conversations.
export const columns = {
  members: 'id name description canWrite driver executable args home model archived persona'.split(
    ' ',
  ),
  rooms: 'id name leadId createdAt project team kind coordinated authority'.split(' '),
  entries: (
    'id roomId memberId text status version createdAt updatedAt result error originId ' +
    'actor cooperation relay removedRelay direct project reportTo role recovery question capability reportIds startedAt grant'
  ).split(' '),
}
type Table = keyof typeof columns
export const tables = Object.keys(columns) as Table[]
export const boolean = new Set(['canWrite', 'archived', 'direct', 'question', 'removedRelay'])
const integer = new Set([...boolean, 'createdAt', 'updatedAt', 'startedAt', 'version'])

// A user's selected excerpt belongs to the post, shared by all deliveries
// and retries. Stream/status updates never re-serialize it.
export function setupChats(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chats(roomId TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chat_titles(roomId TEXT PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS contact_titles(roomId TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, roomId TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS deliveries(entryId TEXT PRIMARY KEY, postId TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS group_plans(entryId TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS group_tasks(entryId TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inference(entryId TEXT PRIMARY KEY, data TEXT NOT NULL);
  `)
}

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
