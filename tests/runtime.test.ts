import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { RoomEngine } from '../src/app/engine.ts'
import type { Harness } from '../src/app/ports.ts'
import type { Command } from '../src/app/public.ts'
import { GitWorkspaces } from '../src/git/workspaces.ts'
import { Runtime } from '../src/host/coordination.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

vi.mock('../src/host/capabilities.ts', () => ({
  inspectMember: async () => ({ available: true, writable: true, identity: 'local-test' }),
}))

test.each(['ACP 聊天', 'ACP 实施', '停止 Codex 实施'])('%s 缺少外部终态时保持待核对', async (mode) => {
  const stopping = mode === '停止 Codex 实施'
  const chat = mode === 'ACP 聊天'
  const root = mkdtempSync(join(tmpdir(), 'rr-runtime-'))
  const filename = join(root, 'test.db')
  const project = { root, head: 'base', branch: 'main', dirty: false }
  const workspace = join(root, 'work')
  const store = new SQLiteStore(filename)
  try {
    const git = new GitWorkspaces(root)
    vi.spyOn(git, 'create').mockResolvedValue(workspace)
    const remove = vi.spyOn(git, 'remove').mockResolvedValue()
    const run = vi.fn<Harness['run']>(async (job, signal) => {
      job.onNative?.({ state: stopping ? 'inProgress' : 'unconfirmed' })
      if (stopping)
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      throw Error('未收到确认')
    })
    const adapter = () => ({ run })
    const runtime = new Runtime(root, store, git, adapter, vi.fn(), vi.fn())
    const engine = new RoomEngine(store, adapter, vi.fn(), runtime)
    engine.start()
    const roomId = 'repo'
    const send = (requestId: string, command: Command) =>
      engine.dispatch({ requestId, command, project })
    const task = (entryId: string, memberId: string) => {
      send(entryId, { type: 'draft', memberId, roomId, text: '实施', reportTo: 'sage' })
      send('approve-' + entryId, { type: 'approve', roomId, entryId, version: 1 })
    }
    for (const name of ['first', 'other'])
      send(name, {
        type: 'addMember',
        name,
        canWrite: true,
        driver: stopping ? 'codex' : 'acp',
        executable: process.execPath,
      })
    send(roomId, { type: 'createRoom', name: '项目' })
    const row = () => store.load().entries[0]!
    if (chat) send('one', { type: 'chat', roomId, memberId: 'first', text: '讨论' })
    else task('one', 'first')
    if (stopping) {
      await vi.waitFor(() => expect(store.fact('one').state).toBe('inProgress'))
      task('two', 'other')
      send('cancel', { type: 'stop', roomId, entryId: 'one', version: row().version })
      expect(row().status).toBe('stopping')
    }
    await vi.waitFor(() => expect(row().status).toBe('unknown'))
    expect(row().recovery).toContain('核对')
    if (!chat) expect(row().worktree).toBe(workspace)
    expect(remove).not.toHaveBeenCalled()
    expect(run).toHaveBeenCalledTimes(1)
    store.close()
    const persisted = new SQLiteStore(filename)
    try {
      const statuses = persisted.load().entries.map((entry) => entry.status)
      expect(statuses).toEqual(stopping ? ['unknown', 'queued'] : ['unknown'])
    } finally {
      persisted.close()
    }
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})
