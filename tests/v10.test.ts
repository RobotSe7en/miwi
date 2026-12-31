import { test, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { messageEntry } from '../src/core/chat.ts'
import { chatRemoval, deleteChat, deleteProject } from '../src/core/chat-removal.ts'
import type { Room, Member } from '../src/core/model.ts'

test('v10 九张表，直接拒绝 v9，槽位顺序与 note 重开后不变，删除聊天清除原生句柄', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wim-v10-'))
  const path = join(dir, 'db')
  try {
    const old = new DatabaseSync(join(dir, 'old'))
    old.exec('pragma user_version=9')
    old.close()
    expect(() => new SQLiteStore(join(dir, 'old'))).toThrow(/版本 10/)
    const room: Room = {
      id: 'r',
      name: 'p',
      kind: 'chat',
      projectKey: 'r',
      leadId: 'm',
      chatVersion: 1,
      authoritySeq: 0,
      createdAt: 1,
      note: { body: 'b', locked: 'x', version: 2, updatedAt: 2, updatedBy: 'user' },
    }
    const m: Member = { id: 'm', driver: 'codex', name: 'm', description: '', canWrite: true }
    const e = { ...messageEntry(room, m, 'z', 'private', 1, []), status: 'done' as const }
    let store = new SQLiteStore(path)
    store.transact(
      'z',
      (s) => ({
        ...s,
        revision: 1,
        members: [m],
        rooms: [...s.rooms, room],
        entries: [e, { ...e, id: 'a' }],
      }),
      { type: 'chat', text: e.text, roomId: 'r', memberId: 'm' },
    )
    store.transact('t', (s) => ({
      ...s,
      revision: 2,
      entries: [{ ...e, result: 'done' }, s.entries[1]!],
    }))
    store.remember(e.sessionKey!, 'native')
    store.close()
    const db = new DatabaseSync(path)
    expect(db.prepare('pragma user_version').get()?.user_version).toBe(10)
    expect(db.prepare("select name from sqlite_master where type='table'").all()).toHaveLength(9)
    expect(
      db.prepare('select operation from receipts where id=?').get('z')?.operation,
    ).not.toContain('private')
    db.close()
    store = new SQLiteStore(path)
    const state = store.load()
    expect(state.entries.map((x) => x.id)).toEqual(['z', 'a'])
    expect(state.rooms[1]).toEqual(room)
    const cmd = chatRemoval(room, state.entries)
    store.transact('clear', (s) => ({ ...deleteChat(s, s.rooms[1]!, cmd, 5), revision: 3 }), cmd)
    expect(store.session(e.sessionKey!)).toBeUndefined()
    store.transact('delete', (s) => ({ ...deleteProject(s, s.rooms[1]!, 3, 6), revision: 4 }))
    store.close()
    store = new SQLiteStore(path)
    expect(store.load().rooms).toHaveLength(1)
    expect(store.load().entries).toEqual([])
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
