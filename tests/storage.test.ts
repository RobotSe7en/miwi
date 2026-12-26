import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { initialSnapshot } from '../src/app/ports.ts'
import type { Entry, Snapshot } from '../src/app/public.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

let directory: string
let path: string
const stores: SQLiteStore[] = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'miwi-'))
  path = join(directory, 'room.sqlite')
})

function open() {
  const store = new SQLiteStore(path)
  stores.push(store)
  return store
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  rmSync(directory, { recursive: true, force: true })
})

function tick(state: Snapshot): Snapshot {
  return { ...state, revision: state.revision + 1 }
}

test('重启后保留消息顺序、成员和回执，重复请求返回最新快照', () => {
  const store = open()
  expect(store.load()).toEqual(initialSnapshot())
  const entry: Entry = {
    id: 'a',
    roomId: 'demo',
    memberId: 'forge',
    kind: 'task',
    text: '导出 CSV',
    status: 'draft',
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    result: '',
    error: '',
  }
  store.transact('draft', (state) => ({
    ...tick(state),
    entries: [entry, { ...entry, id: 'b', originId: 'a' }],
  }))
  const latest = store.transact('update', (state) => ({
    ...tick(state),
    rooms: state.rooms.map((room) => ({ ...room, leadId: 'forge' })),
    entries: state.entries.map((row) => (row.id === 'a' ? { ...row, status: 'running' } : row)),
  }))
  store.close()
  const restarted = open()
  const duplicate = vi.fn(tick)
  expect(restarted.transact('draft', duplicate)).toEqual(latest)
  expect(duplicate).not.toHaveBeenCalled()
})

test('事务抛错后不留回执，同一请求可重新提交', () => {
  const store = open()
  expect(() =>
    store.transact('one', () => {
      throw new Error('拒绝派发')
    }),
  ).toThrow('拒绝派发')
  expect(store.transact('one', tick).revision).toBe(1)
})

test('两个实例争用同一请求时只执行一次，其他连接的缓存按版本更新', () => {
  const first = open()
  const second = open()
  const duplicate = vi.fn(tick)
  const latest = first.transact('write', (current) => {
    expect(second.load()).toEqual(current)
    expect(() => second.transact('write', duplicate)).toThrow(/locked/)
    return tick(current)
  })
  expect(second.transact('write', duplicate)).toEqual(latest)
  expect(duplicate).not.toHaveBeenCalled()
})

test('拒绝比本程序更新的数据库', () => {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA user_version = 999')
  db.close()
  expect(open).toThrow(/版本/)
})
