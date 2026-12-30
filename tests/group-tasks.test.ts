import { stepsFor } from '../src/harnesses/shared/steps.ts'
import { expect, test, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { chairUpdates } from '../src/app/chair-updates.ts'
import { taskPrompt } from '../src/app/task-tools.ts'
import { RoomEngine } from '../src/app/engine.ts'
import { Runtime } from '../src/host/coordination.ts'
import { leadActions } from '../src/harnesses/shared/lead-tools.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { nextReady } from '../src/core/scheduling.ts'
import { taskStatus } from '../src/core/task-state.ts'
import { advanceTask, dispatchTasks } from '../src/core/group-tasks.ts'
import type { Entry, Snapshot } from '../src/app/public.ts'

function fixture() {
  const s = testRoom(),
    room = s.rooms[0]!
  room.project = { root: '/test-project', branch: 'topic', head: 'origin', dirty: true }
  s.members.push({ ...s.members[1]!, id: 'outside' })
  room.chat = { version: 1, memberId: 'planner', participants: ['coder', 'planner'] }
  return s
}
const chat = { type: 'chat', roomId: 'home', memberId: 'planner', text: '开始实施' } as const
const task = (key: string, memberId: string, dependsOn: string[] = []) => ({
  key,
  memberId,
  title: '任务' + key,
  instruction: '实现' + key,
  dependsOn,
})
const a = task('a', 'coder'),
  b = task('b', 'planner'),
  c = task('c', 'coder', ['a', 'b'])
function started(s = fixture()) {
  const state = apply(s, chat, 'start', 2)
  state.entries[0]!.status = 'running'
  return state
}
test('仅显式发起时分工，计划不能扩张点名范围，排除群外、只读成员、环和未知依赖', () => {
  for (const text of [
    '讨论一下如何开始实施',
    '不要开始实施',
    '汇总实现方案',
    '能开始实施吗？',
    '开始实施。只是按钮名称',
    '开始实施! 这个指令是什么意思？',
  ]) {
    const s = apply(fixture(), { ...chat, text }, 'talk', 1)
    expect(s.entries[0]!.post?.implementation).toBeUndefined()
    expect(() => dispatchTasks(s, s.entries[0]!, [a], 4)).toThrow()
  }
  const addressed = apply(
    fixture(),
    {
      ...chat,
      text: '@Codex 不要 @Antigravity 开始实施',
      mentions: [
        { memberId: 'coder', version: 0, start: 0 },
        { memberId: 'planner', version: 0, start: 10 },
      ],
    },
    'negative',
    2,
  )
  expect(addressed.entries[0]!.post?.implementation).toBeUndefined()
  const s = started(),
    root = s.entries[0]!
  for (const tasks of [
    [task('x', 'outside')],
    [a, a],
    [c],
    [task('a', 'coder', ['b']), task('b', 'planner', ['a'])],
  ]) {
    expect(() => dispatchTasks(s, root, tasks, 3)).toThrow()
  }
  const named = apply(
    fixture(),
    { ...chat, mentions: [{ memberId: 'coder', version: 0 }] },
    'request',
    2,
  )
  named.entries[0]!.status = 'running'
  expect(() => dispatchTasks(named, named.entries[0]!, [b], 4)).toThrow()
  expect(dispatchTasks(named, named.entries[0]!, [a], 4).entries[1]!.memberId).toBe('coder')
  s.members[1]!.canWrite = false
  expect(() => dispatchTasks(s, root, [a], 3)).toThrow()
})
test('同一目录默认互斥，Git 成员明确报告已隔离才放行，未确认退出继续占用。普通文件夹始终串行', () => {
  for (const git of [true, false]) {
    const initial = fixture()
    if (!git) initial.rooms[0]!.project = { kind: 'folder', root: '/tmp/folder' }
    const s = started(initial)
    const { entries, members } = dispatchTasks(s, s.entries[0]!, [a, b, c], 3)
    expect(nextReady(entries, members)).toBeUndefined()
    entries[0]!.status = 'done'
    entries[1]!.status = 'running'
    expect(nextReady(entries, members)).toBeUndefined()
    entries[1]!.task!.workspace = { mode: 'isolated', branch: 'a' }
    expect(nextReady(entries, members)).toBe(git ? entries[2] : undefined)
    entries[1]!.status = 'unknown'
    expect(nextReady(entries, members)).toBeUndefined()
    expect(taskStatus(entries[3]!, entries)).toBe('waiting')
  }
})
test('即使分项交付未复述用户的集成验收要求，集成者也能看到本批原话', () => {
  const text = '开始实施，最终集成时新增串联测试并执行 node --test'
  const s = apply(fixture(), { ...chat, text }, 'batch', 2)
  const root = s.entries[0]!
  root.status = 'running'
  const split = dispatchTasks(s, root, [a, b], 3)
  root.status = 'done'
  for (const e of split.entries.slice(1)) {
    e.status = 'done'
    e.task!.delivery = { commit: e.task!.key, summary: '完成', cleanup: 'pending' }
  }
  const all = advanceTask(split, split.entries.at(-1)!, 4)
  const integrate = all.entries.at(-1)!
  expect(integrate.task?.phase).toBe('integrate')
  expect(taskPrompt(integrate, all)).toContain(text)
  expect(taskPrompt(split.entries[1]!, split)).not.toContain(text)
})

test('职责任务按依赖接力，原生代理汇报交付后自动集成一次，恢复只读进度不会重放', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wim-tasks-')),
    file = join(dir, 'db')
  let db = new SQLiteStore(file)
  const seed = fixture()
  db.transact('seed', (s) => ({ ...seed, rooms: [...s.rooms, ...seed.rooms], revision: 1 }))
  const calls: Entry[] = []
  const hosts: (string | undefined)[] = []
  let after = ''
  const project = seed.rooms[0]!.project!
  const runtime = new Runtime(
    dir,
    db,
    { inspect: async () => project, diffSnapshot: vi.fn() },
    () => ({
      async run(job) {
        const row = db.load().entries.find((e) => e.id === job.id)!
        if (row.memberId === 'planner') hosts.push(job.sessionId)
        job.onSession?.(job.sessionId ?? 'session-' + job.id)
        if (row.id === 'after') {
          after = job.text
          return '状态已确认'
        }
        calls.push(row)
        const tools = leadActions(job.group, undefined, job.resources)
        const call = (name: string, params: unknown) =>
          tools.find((t) => t.name === name)!.run(params)
        if (!row.task) {
          expect(job.text).toContain('dispatch_tasks')
          await call('dispatch_tasks', { tasks: [a, b, c] })
          await expect(call('dispatch_tasks', { tasks: [a] })).rejects.toThrow()
          return '已分工'
        }
        const { phase, key } = row.task
        expect(job.text).toContain('topic')
        stepsFor(job)({
          id: 'tests',
          name: 'Bash',
          state: 'done',
          command: 'node --test',
          output: '# pass 7\n# fail 0',
        })
        if (phase === 'integrate') {
          expect(job.text).toContain('commit-c')
          await call('report_delivery', {
            summary: '已集成',
            integrated: true,
            commit: 'final',
            cleanup: 'done',
          })
          return '集成完毕'
        }
        if (key === 'c') expect(job.text).toContain('commit-b')
        await call('report_workspace', { mode: 'isolated', branch: 'work-' + key })
        await call('publish_progress', { summary: '实现中' })
        await call('report_delivery', {
          summary: '实现完成',
          commit: 'commit-' + key,
          cleanup: 'pending',
        })
        return '写好了'
      },
    }),
    vi.fn(),
    (change) => engine.record(change),
  )
  const engine: RoomEngine = new RoomEngine(db, vi.fn(), runtime)
  try {
    engine.start()
    engine.dispatch({ requestId: 'start', command: chat })
    await vi.waitFor(() => expect(db.load().entries.at(-1)?.result).toBe('集成完毕'))
    expect(calls.map((e) => e.task?.key)).toEqual([undefined, 'a', 'b', 'c', 'integrate'])
    expect(hosts).toEqual([undefined, undefined, undefined])
    engine.dispatch({ requestId: 'after', command: { ...chat, text: '其他成员交付了什么？' } })
    await vi.waitFor(() => expect(db.load().entries.at(-1)?.result).toBe('状态已确认'))
    expect(hosts.at(-1)).toBeUndefined()
    expect(db.load().rooms.find((r) => r.id === 'home')?.chat?.phaseEpoch).toBe(1)
    expect(after).toContain('commit-c')
    expect(after).toContain('final')
    expect(after).not.toContain('实现a')
    const state = db.load()
    expect(taskStatus(state.entries.at(-2)!, state.entries)).toBe('integrated')
    expect(state.entries[1]!.task?.progress).toBe('实现中')
    db.close()
    db = new SQLiteStore(file)
    const run = vi.fn()
    const recovered = new RoomEngine(db, vi.fn(), { run }).start()
    expect(recovered.entries.at(-2)?.task?.delivery?.commit).toBe('final')
    expect(recovered.entries[1]?.task?.checks).toEqual([{ passed: 7, failed: 0 }])
    expect(run).not.toHaveBeenCalled()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('按主持人上轮开始时间补发其他成员的进展和交付，跳过旧权限及已收到的结果', () => {
  const initial = started()
  const state = dispatchTasks(initial, initial.entries[0]!, [a], 3)
  const [host, worker] = state.entries
  Object.assign(host!, { status: 'done', startedAt: 2, updatedAt: 4 })
  Object.assign(worker!, { status: 'running', updatedAt: 6 })
  worker!.task!.progress = '正在实现子目录'
  const next = apply(state, { ...chat, text: '做到哪了' }, 'update', 8).entries.at(-1)!
  const records = { board: vi.fn(), plan: vi.fn(), steps: vi.fn() }
  const read = (last: Entry) => chairUpdates(next, state, last, records).text
  expect(read(host!)).toContain('正在实现子目录')
  next.startedAt = 8
  expect(read(next)).toBeUndefined()
  Object.assign(worker!, { status: 'done', updatedAt: 10 })
  worker!.task!.delivery = { summary: '子目录已完成', commit: 'revision-7', cleanup: 'none' }
  expect(read(next)).toContain('子目录已完成 revision-7')
  expect(read(next)).not.toMatch(/正在实现子目录|实现a/)
  next.startedAt = 11
  expect(read(next)).toBeUndefined()
  worker!.post!.authority = 19
  expect(read(host!)).toBeUndefined()
  worker!.post!.authority = host!.post!.authority
  worker!.post!.groupVersion = 0
  expect(read(host!)).toBeUndefined()
})

test('接到协助答复仍沿用同一任务，重复答复不会重复排队，依赖完成前不抢占普通消息', async () => {
  const initial = started()
  const s = dispatchTasks(initial, initial.entries[0]!, [b, task('later', 'coder', ['b'])], 3)
  s.entries[0]!.status = 'done'
  const worker = s.entries[1]!
  worker.status = 'done'
  worker.task!.checks = [{ passed: 1, failed: 1 }]
  worker.task!.help = '选择哪一个格式？'
  const chatState = apply(s, { ...chat, text: '在群里继续说话' }, 'new', 4)
  expect(nextReady(chatState.entries, chatState.members)?.id).toBe('new')
  const answer = {
    type: 'answerTask',
    entryId: worker.id,
    version: worker.version,
    roomId: 'home',
    text: '使用 Markdown',
  } as const
  const next = apply(s, answer, 'response', 4)
  expect(next.entries.at(-1)!.task).toMatchObject({
    workId: worker.task!.workId,
    answer: answer.text,
  })
  expect(next.entries.at(-1)?.task?.checks).toBeUndefined()
  expect(() => apply(next, answer, 'again', 5)).toThrow()
  expect(nextReady(next.entries, next.members)?.id).toBe('response')
})
test('从群公告启动时冻结方案版本，点名文本可启动，普通讨论没有分工权', () => {
  const s = fixture()
  s.rooms[0]!.publication = {
    title: '设计',
    body: '执行方案',
    version: 2,
    at: 1,
    boardVersion: 1,
    author: 'planner',
  }
  const cmd = {
    ...chat,
    text: '@Codex 开始实施',
    mentions: [{ memberId: 'coder', version: 0, start: 0 }],
  }
  const entry = apply(s, cmd, 'id', 2).entries[0]!
  expect(entry.post?.implementation?.assignees).toEqual(['coder'])
  expect(entry.post?.planVersion).toBe(2)
  expect(() => apply(s, { ...cmd, implement: true, planVersion: 1 }, 'old', 3)).toThrow()
})
test('工作成员不支持工具时可以用结构化交付，普通自然语言不伪造完成', async () => {
  const { taskReply } = await import('../src/app/task-tools.ts')
  const initial = started()
  const s = dispatchTasks(initial, initial.entries[0]!, [a], 3)
  const e = s.entries[1]!
  e.status = 'running'
  let after = s
  const save = (change: (state: Snapshot) => Snapshot) => {
    after = change(after)
  }
  expect(taskReply(e, '已经做完了', save)).toBe('已经做完了')
  expect(after.entries[1]?.task?.delivery).toBeUndefined()
  const delivery = { summary: '完成任务', integrated: true, commit: 'abc', cleanup: 'none' }
  expect(taskReply(e, JSON.stringify({ delivery }), save)).toBe('完成任务')
  expect(after.entries[1]?.task?.delivery).toEqual(delivery)
})

test('工作区交付记录保持原样，任务面板优先使用集成成员的最终清理结果', async () => {
  const { cleanupStatus } = await import('../src/core/task-state.ts')
  const s = started(),
    rows = dispatchTasks(s, s.entries[0]!, [a, b], 3).entries
  const worker = rows[1]!
  worker.task!.delivery = { summary: '提交', commit: 'a', cleanup: 'pending' }
  worker.status = 'done'
  const integrated = {
    ...worker,
    task: {
      ...worker.task!,
      phase: 'integrate' as const,
      delivery: { summary: '已集成', integrated: true, commit: 'last', cleanup: 'done' as const },
    },
  }
  expect(cleanupStatus(worker, rows)).toBe('pending')
  expect(cleanupStatus(worker, [...rows, integrated])).toBe('done')
  expect(worker.task!.delivery.cleanup).toBe('pending')
})

test('重启核对只确认进程已结束，缺少交付的任务可重试且不放行下游', () => {
  const initial = started()
  const s = dispatchTasks(initial, initial.entries[0]!, [a, task('b', 'planner', ['a'])], 3)
  s.entries[0]!.status = 'done'
  const worker = s.entries[1]!
  worker.task!.checks = [{ passed: 1, failed: 1 }]
  worker.status = 'unknown'
  const ref = { roomId: 'home', entryId: worker.id, version: worker.version }
  const state = apply(s, { type: 'reconcile', ...ref }, 'rec', 9, undefined, {
    finished: true,
    recovery: '程序结束',
  })
  expect(nextReady(state.entries, state.members)).toBeUndefined()
  expect(state.entries[1]?.status).toBe('failed')
  const retry = apply(state, { type: 'retry', ...ref, version: worker.version + 1 }, 'retry', 11)
  expect(retry.entries.at(-1)?.task?.checks).toBeUndefined()
  expect(nextReady(retry.entries, retry.members)?.id).toBe('retry')
  expect(retry.entries.at(-1)?.task?.workId).toBe(worker.id)
})

test('同一批中已经有成员开始工作时，批次停止会撤销等待中的分项，原交付不回滚', () => {
  const initial = started()
  const s = dispatchTasks(initial, initial.entries[0]!, [a, b, c], 3)
  s.entries[0]!.status = 'done'
  s.entries[1]!.status = 'done'
  s.entries[2]!.status = 'running'
  const current = s.entries[2]!
  const stopped = apply(
    s,
    { type: 'stop', entryId: current.id, version: current.version, roomId: 'home' },
    'stop',
    5,
  )
  expect(stopped.entries.map((e) => e.status)).toEqual(['done', 'done', 'stopping', 'stopped'])
  expect(nextReady(stopped.entries, stopped.members)).toBeUndefined()
})

test('从群里直接发起实施能接上之前的结论，实施基线采用负责人启动时的分支', () => {
  const s = apply(fixture(), { ...chat, text: '请先确定方案' }, 'discussion', 1)
  Object.assign(s.entries[0]!, { status: 'done', result: '按日期分组' })
  const start = apply(s, chat, 'start', 2)
  const owner = start.entries[1]!
  owner.status = 'running'
  expect(taskPrompt(owner, start)).toContain('按日期分组')
  start.rooms[0]!.project = {
    root: '/test-project',
    branch: 'changed',
    head: 'other',
    dirty: false,
  }
  expect(dispatchTasks(start, owner, [a], 3).entries.at(-1)?.task?.baseBranch).toBe('topic')
})

test('负责人求助回合保留主持上下文与消息板编辑权限，不占工作目录', async () => {
  const { actorSession } = await import('../src/core/group-memory.ts')
  const { groupResources } = await import('../src/app/group-resources.ts')
  const s = started()
  let state = dispatchTasks(s, s.entries[0]!, [a], 3)
  const root = state.entries[0]!,
    worker = state.entries[1]!
  root.status = worker.status = 'done'
  worker.task!.help = '怎么决定'
  worker.task!.checks = [{ passed: 0, failed: 1 }]
  state = advanceTask(state, worker, 4)
  const help = state.entries.at(-1)!
  expect(help.project).toBeUndefined()
  help.status = 'running'
  expect(actorSession(help, state.rooms[0]!, state.members[0]!, state.entries)?.previous).toBe(root)
  const db = new SQLiteStore(':memory:')
  try {
    const tools = groupResources(
      help,
      () => state,
      (fn) => {
        state = fn(state)
      },
      db,
    )!.handlers
    tools.update_board!({ baseVersion: 0, goal: '已决定' })
    expect(state.rooms[0]?.board?.goal).toBe('已决定')
    help.status = 'done'
    help.result = '解决了'
    expect(advanceTask(state, help, 5).entries.at(-1)?.task?.checks).toBeUndefined()
  } finally {
    db.close()
  }
})

test.each(['folder', 'git'])(
  '单人 %s 仅在最终交付后换代，邀请新成员不复活旧会话，首次仅补发最新批次',
  async (kind) => {
    const { actorSession } = await import('../src/core/group-memory.ts')
    const initial = fixture()
    if (kind === 'folder') initial.rooms[0]!.project = { kind: 'folder', root: '/folder' }
    let s = initial
    for (let i = 1; i <= 2; i++) {
      s = apply(s, chat, 'batch' + i, 2)
      const root = s.entries.at(-1)!
      root.status = 'running'
      s = dispatchTasks(s, root, [a], 3)
      root.status = 'done'
      const row = s.entries.at(-1)!
      row.task!.delivery = { summary: '交付' + i, integrated: kind === 'git', cleanup: 'none' }
      for (const status of ['failed', 'unknown', 'stopped'] as const)
        expect(advanceTask(s, { ...row, status }, 5).rooms[0]!.chat?.phaseEpoch ?? 0).toBe(i - 1)
      row.status = 'done'
      s = advanceTask(s, row, 5)
      expect(s.rooms[0]!.chat?.phaseEpoch).toBe(i)
    }
    s = apply(
      s,
      {
        type: 'setChat',
        roomId: 'home',
        memberId: 'planner',
        participants: ['planner', 'coder', 'outside'],
        version: 1,
      },
      'add',
      6,
    )
    const room = s.rooms[0]!
    expect(room.chat?.phaseEpoch).toBe(2)
    const next = apply(s, { ...chat, text: '看看最新交付' }, 'after', 9).entries.at(-1)!
    expect(next.post?.phaseEpoch).toBe(2)
    const first = actorSession(next, room, s.members[0]!, s.entries)!
    expect(first.append).toBe(false)
    expect(first.key).toContain('e2')
    const member = { ...next, role: 'opinion' as const, memberId: 'coder' }
    const past = {
      ...member,
      id: 'prior',
      status: 'done' as const,
      post: { ...next.post!, phaseEpoch: 1 },
    }
    expect(actorSession(member, room, s.members[1]!, [past])?.append).toBe(false)
    const text = chairUpdates(next, s, undefined, { board: vi.fn() }).text
    expect(text).toContain('交付2')
    expect(text).not.toContain('交付1')
  },
)

test('单个成员分到多项任务，整批最后一项成功才切换会话代次', async () => {
  const s = started()
  let state = dispatchTasks(s, s.entries[0]!, [a, task('next', 'coder', ['a'])], 3)
  state.entries[0]!.status = 'done'
  for (const [index, row] of state.entries.slice(1).entries()) {
    row.status = 'done'
    row.task!.delivery = {
      summary: '已集成',
      integrated: true,
      commit: 'v' + index,
      cleanup: 'none',
    }
    state = advanceTask(state, row, 5 + index)
    expect(state.rooms[0]!.chat?.phaseEpoch ?? 0).toBe(index)
  }
})
