import { test, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SQLiteStore } from '../src/storage/sqlite.ts'

test('任务证据只在宿主保存，重启保留，成员身份不能静默切换', () => {
  const folder = mkdtempSync(join(tmpdir(), 'wim-record-'))
  try {
    const file = join(folder, 'example.db')
    let db = new SQLiteStore(file)
    db.observe('one', { sessionId: 'native-session', pid: 23222 })
    db.observe('one', { turnId: 'native-turn' })
    db.bind('lead', 'account-a')
    db.close()
    db = new SQLiteStore(file)
    expect(db.fact('one')).toMatchObject({
      sessionId: 'native-session',
      turnId: 'native-turn',
      pid: 23222,
    })
    expect(JSON.stringify(db.load())).not.toContain('native-')
    expect(() => db.bind('lead', 'account-b')).toThrow()
    db.close()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
