import { test, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { GitWorkspaces } from '../src/git/workspaces.ts'
import { verifyNode } from '../src/host/evidence.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { handoff, rollbackHandoff } from '../src/app/external.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import { apply } from '../src/app/commands.ts'
import { nextReady } from '../src/core/scheduling.ts'
test('直接实施的对比包含已暂存、未暂存及新增文件，不改变原索引', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rr-direct-'))
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    git('init', '-q')
    writeFileSync(join(root, 'orig'), 'original\n')
    git('add', 'orig')
    git('-c', 'user.name=Example', '-c', 'user.email=e@example.test', 'commit', '-qm', 'base')
    writeFileSync(join(root, 'orig'), 'updated\n')
    writeFileSync(join(root, 'staged'), 'stage\n')
    git('add', 'staged')
    writeFileSync(join(root, 'new'), 'new\n')
    const before = git('status', '--porcelain')
    const workspace = new GitWorkspaces(join(root, 'ignore'))
    const changes = await workspace.currentDiff(await workspace.inspect(root))
    expect(changes.files.sort()).toEqual(['new', 'orig', 'staged'])
    expect(git('status', '--porcelain')).toBe(before)
    writeFileSync(
      join(root, 'simple.test.mjs'),
      "import test from 'node:test';test('private title',()=>{});test('skipped',{skip:true},()=>{})",
    )
    const result = await verifyNode(root)
    expect(result).toMatch(/通过 1/)
    expect(result).not.toContain('private')
    writeFileSync(
      join(root, 'bad.test.mjs'),
      "import test from 'node:test';test('bad',()=>{throw Error('do not share')})",
    )
    const failure = await verifyNode(root)
    expect(failure).toContain('失败 1')
    expect(failure).not.toContain('do not share')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
test('外部应用接管同一目录期间保持写入占用，打开失败可还原', () => {
  const project = { root: '/tmp/sample', head: 'abc', branch: 'main', dirty: false }
  const state = apply(initialSnapshot(), { type: 'createRoom', name: '新' }, 'repo', 1, project)
  const draft = apply(
    state,
    { type: 'draft', roomId: 'repo', memberId: 'forge', text: 'draft' },
    'dd',
    2,
  )
  const target = { ...draft.entries[0]!, project, status: 'review' as const }
  const sent = handoff({ ...draft, entries: [target] }, target.id)
  expect(sent.entries[0]?.external).toBe(true)
  const pending = { ...target, id: 'next', status: 'queued' as const, memberId: 'another' }
  expect(nextReady([...sent.entries, pending])).toBeUndefined()
  expect(rollbackHandoff(sent, target.id).entries[0]?.status).toBe('review')
  expect(() =>
    handoff({ ...draft, entries: [target, { ...pending, status: 'running' }] }, target.id),
  ).toThrow()
})
test('原生回合证据只在宿主保存，重启保留，成员身份不能静默切换', () => {
  const folder = mkdtempSync(join(tmpdir(), 'rr-record-'))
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

test('讨论交给官方应用时以当下选定的分支作为起点，不把旧项目基线带入新一轮', () => {
  const project = { root: '/repo', head: 'first', branch: 'main', dirty: false }
  const room = apply(initialSnapshot(), { type: 'createRoom', name: '项目' }, 'repo', 1, project)
  const chat = apply(
    room,
    { type: 'chat', roomId: 'repo', memberId: 'sage', text: '讨论' },
    'talk',
    2,
  )
  const done = { ...chat, entries: [{ ...chat.entries[0]!, status: 'done' as const }] }
  const current = { ...project, head: 'second', branch: 'feature' }
  expect(handoff(done, 'talk', current).entries[0]!.project).toEqual(current)
})
