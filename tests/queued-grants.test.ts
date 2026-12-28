import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { RoomEngine } from '../src/app/engine.ts'
import type { Harness, Job, LeadTools } from '../src/app/ports.ts'
import type { Assignment, Command } from '../src/app/public.ts'
import { GitWorkspaces } from '../src/git/workspaces.ts'
import { Runtime } from '../src/host/coordination.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

const master = 'coordinator'
const team = [{ memberId: 'lead' }, { memberId: 'dev' }, { memberId: 'other' }]
const scope = (projects: string[]) => ({ type: 'setScope' as const, roomId: master, projects })
const assign = (rows: Assignment[], roomId = 'A', scope: 'thread' | 'project' = 'thread'): Command =>
  ({ type: 'setTeam', leadId: 'lead', roomId, scope, team: rows })
const edit = (memberId: string, instructions = '新版', version = 1): Command =>
  ({ type: 'savePersona', version, mode: 'edit', memberId, name: memberId, instructions })
const chat = (roomId: string, text: string): Command =>
  ({ type: 'chat', roomId, memberId: roomId === master ? 'master' : 'lead', text })

let root: string, file: string, db: SQLiteStore, engine: RoomEngine
const jobs = new Map<string, Job>()
const finish = new Map<string, () => void>()
const aborted = vi.fn()
const run: Harness['run'] = async (job, signal) => {
  jobs.set(job.id, job)
  signal.addEventListener('abort', aborted)
  if (['first', 'old', 'fresh', 'dispatch'].includes(entry(job.id).text))
    await new Promise<void>(resolve => finish.set(job.id, resolve))
  return '完成'
}

function start() {
  const runtime = new Runtime(root, db, new GitWorkspaces(), () => ({ run }), vi.fn(), change => engine.record(change))
  engine = new RoomEngine(db, vi.fn(), runtime)
  engine.start()
}

function send(command: Command, requestId: string = crypto.randomUUID()) {
  return engine.dispatch({ command, requestId })
}

function entry(id: string) {
  return db.load().entries.find(e => e.id === id)!
}

async function tools(id: string) {
  await vi.waitFor(() => expect(jobs.has(id)).toBe(true), { interval: 5 })
  return jobs.get(id)!.coordination!
}

function project(tools: LeadTools, name: string) {
  return tools.roster.split('\n').find(line => line.split(' | ')[1] === name)?.split(' | ')[0]
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wim-queue-'))
  file = join(root, 'room.db')
  db = new SQLiteStore(file)
  jobs.clear()
  finish.clear()
  aborted.mockClear()
  start()
  for (const name of ['master', 'lead', 'dev', 'review', 'other', 'new', 'second'])
    send({ type: 'addMember', name, canWrite: false, driver: 'claude', executable: process.execPath }, name)
  for (const member of ['lead', 'dev', 'review']) send(edit(member, '原版',0))
  for (const id of ['A', 'B', 'C'])
    engine.dispatch({
      requestId: id, command: { type: 'createRoom', name: id, leadId: id === 'A' ? 'lead' : 'second' },
      project: { root: join(root, id), kind: 'folder' },
    })
  send(assign(team))
  send({ ...scope(['A', 'B']), leadId: 'master' })
})

afterEach(async () => {
  try {
    await vi.waitFor(() => {
      for (const release of finish.values()) release()
      expect(db.load().entries.some(e => e.status === 'running')).toBe(false)
    }, { interval: 5 })
    expect(aborted).not.toHaveBeenCalled()
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

async function queue(room: string) {
  send(chat(room, 'first'), 'first')
  const first = await tools('first')
  send(chat(room, 'old'), 'old')
  const disk = new DatabaseSync(file, { readOnly: true })
  try {
    expect(disk.prepare('SELECT status FROM entries ORDER BY rowid').all())
      .toEqual([{ status: 'running' }, { status: 'queued' }])
  } finally { disk.close() }
  expect(jobs.has('old')).toBe(false)
  return first
}

function resume(restart: boolean) {
  expect(entry('first').status).toBe('running')
  expect(aborted).not.toHaveBeenCalled()
  if (!restart) return finish.get('first')!()
  // Simulate losing the first process while its native call is outstanding.
  finish.delete('first')
  db.close()
  db = new SQLiteStore(file)
  start()
  expect(entry('first').status).toBe('stopped')
}

const lead = (memberId: string): Command => ({ type: 'setLead', roomId: 'A', memberId })
const changes = [
  { name: '换项目负责人', commands: [lead('other')] },
  { name: '换回项目负责人', commands: [lead('other'), lead('lead')] },
  { name: '新增成员', commands: [assign([...team, { memberId: 'new' }])] },
  { name: '移除再加回', commands: [assign(team.filter(r => r.memberId !== 'dev')), assign(team)] },
  { name: '修改分工', commands: [assign(team.map(row => ({ ...row, duty: '新分工' })))] },
  ...['lead', 'dev'].map(id => ({ name: '修改角色 ' + id, commands: [edit(id)] })),
]

for (const restart of [false, true]) {
  const mode = restart ? '重启' : '不重启'
  test.each(changes)(mode + '，排队小维隔离 A、保留 B：$name', async ({ commands }) => {
    const first = await queue(master)
    const original = entry('old').grant!
    expect(original).toEqual({ lead: expect.any(Number), scope: { A: expect.any(Number), B: expect.any(Number) } })
    for (const c of commands) send(c)
    expect(db.load().rooms[0]!.coordinated).toEqual(['A', 'B'])
    expect(entry('first').grant).toEqual(original)
    resume(restart)
    const old = await tools('old')
    const a = project(old, 'A') ?? project(first, 'A')!
    for (const memberId of [undefined, 'dev', 'new'])
      await expect(old.sendProject!({ projectId: a, memberId, text: '越权' })).rejects.toThrow()
    expect(project(old, 'A')).toBeUndefined()
    expect(entry('old').grant).toEqual({ lead: original.lead, scope: { B: original.scope!.B } })
    const b = project(old, 'B')!
    expect(b).not.toBe(project(first, 'B'))
    const kept = await old.sendProject!({ projectId: b, text: '保留' })
    expect(entry(kept).roomId).toBe('B')
    send(chat(master, 'fresh'), 'fresh')
    finish.get('old')!()
    const fresh = await tools('fresh')
    await expect(fresh.sendProject!({ projectId: b, text: '旧编号' })).rejects.toThrow()
    const target = await fresh.sendProject!({ projectId: project(fresh, 'A')!, text: '新请求' })
    expect(entry(target).memberId).toBe(db.load().rooms.find(r => r.id === 'A')!.leadId)
    expect(db.load().entries.filter(e => e.relay?.phase === 'dispatch')).toHaveLength(2)
  })

  test.each(['dev'])(mode + '，项目排队时修改 %s 只撤回对应分工', async id => {
    await queue('A')
    send(edit(id))
    resume(restart)
    const old = await tools('old')
    await expect(old.delegate({ memberId: 'dev', text: '越权' })).rejects.toThrow()
    expect(entry('old').grant?.team).toEqual({ other: expect.any(Number) })
    await old.delegate({ memberId: 'other', text: '保留' })
    send(chat('A', 'fresh'), 'fresh')
    finish.get('old')!()
    const fresh = await tools('fresh')
    await fresh.delegate({ memberId: 'dev', text: '新请求' })
    await vi.waitFor(() => expect(db.load().entries.find(e => e.memberId === id)?.actor?.version).toBe(2))
    expect(db.load().entries.filter(e => e.cooperation?.phase === 'work')).toHaveLength(2)
  })
}

test('A 修改角色时保留 B 的在途交接，首轮继续执行，B 只回传一次', async () => {
  const first = await queue(master)
  const id = await first.sendProject!({ projectId: project(first, 'B')!, text: 'dispatch' })
  await tools(id)
  send(edit('dev'))
  await expect(first.sendProject!({ projectId: project(first, 'A')!, memberId: 'dev', text: '过期' }))
    .rejects.toThrow('项目范围或分工已更改')
  expect(entry(id).status).toBe('running')
  expect(entry(id).relay?.held).toBeUndefined()
  finish.get(id)!()
  finish.get('first')!()
  await tools('old')
  finish.get('old')!()
  await vi.waitFor(() => expect(db.load().entries.every(e => e.status === 'done')).toBe(true))
  expect(db.load().entries.filter(e => e.relay?.phase === 'return' && e.relay.id === id)).toHaveLength(1)
})

test('已派到项目负责人的排队消息也须排除被编辑的成员', async () => {
  send(chat('A', 'first'), 'first')
  await tools('first')
  send(chat(master, 'old'), 'old')
  const source = await tools('old')
  const id = await source.sendProject!({ projectId: project(source, 'A')!, text: 'dispatch' })
  expect(entry(id).status).toBe('queued')
  send(edit('dev'))
  finish.get('first')!()
  const dispatch = await tools(id)
  await expect(dispatch.delegate({ memberId: 'dev', text: '越权' })).rejects.toThrow()
  await dispatch.delegate({ memberId: 'other', text: '保留' })
})

test.each([master, 'A'])('仅剩的分工失效，重启后 %s 保留空名单', async room => {
  send(scope(['A']))
  send(assign(team.slice(0, 2)))
  await queue(room)
  send(edit('dev'))
  resume(true)
  expect(await tools('old')).toBeUndefined()
  expect(entry('old').grant?.[room === master ? 'scope' : 'team']).toEqual({})
  send(chat(room, 'fresh'), 'fresh')
  finish.get('old')!()
  expect(await tools('fresh')).toBeDefined()
})

test('重复保存、未选项目、同目录另一会话与私聊不影响授权，整个项目变更只写一次', async () => {
  await queue(master)
  send({ type: 'chat', roomId: 'A', memberId: 'lead', text: '私聊', direct: true }, 'private')
  const old = entry('old'), direct = entry('private')
  send(assign(team))
  send(edit('review', '原版'))
  send(assign(team, 'C'))
  engine.dispatch({ requestId: 'another', command: { type: 'createRoom', name: '另一个', fromRoomId: 'A' },
    project: { kind: 'folder', root: join(root, 'A') } })
  send(assign(team.slice(0, 2), 'another'))
  send(assign(team, 'A', 'project'))
  expect(entry('old')).toBe(old)
  send(assign(team.slice(0, 2), 'another', 'project'))
  const narrowed = entry('old')
  expect(narrowed.grant?.scope).toEqual({ B: expect.any(Number) })
  send(edit('review'))
  expect(entry('old')).toBe(narrowed)
  expect(entry('private')).toBe(direct)
  finish.get('first')!()
  await tools('old')
  finish.get('old')!()
  expect(await tools('private')).toBeUndefined()
})
