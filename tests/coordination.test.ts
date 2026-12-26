import { test, expect } from 'vitest'
import { Permissions } from '../src/host/coordination.ts'
import type { LiveEvent } from '../src/app/public.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import { queueReport } from '../src/app/coordination.ts'
import { apply } from '../src/app/commands.ts'
import { finish } from '../src/core/tasks.ts'

test('重连重放当前权限，两端只能作答一次，旧卡片不能批准后一次请求', async () => {
  const events: LiveEvent[] = []
  const requests = new Permissions((event) => events.push(event))
  const abort = new AbortController()
  const first = requests.ask('entry', 'first', abort.signal)
  requests.replay()
  expect(events[0]).toEqual(events[1])
  const question = events[0]!
  if (question.type !== 'permission') throw Error()
  requests.answer('entry', true, question.requestId)
  expect(await first).toBe(true)
  const next = requests.ask('entry', 'next', abort.signal)
  expect(() => requests.answer('entry', true, question.requestId)).toThrow()
  abort.abort()
  expect(await next).toBe(false)
  expect(events.at(-1)?.type).toBe('answered')
})
test('主控忙时只汇合已授权的状态，不转发正文或差异', () => {
  const state = apply(
    initialSnapshot(),
    { type: 'draft', roomId: 'demo', memberId: 'forge', text: 'sensitive' },
    'one',
    1,
  )
  const task = finish({ ...state.entries[0]!, status: 'running' }, 2, { result: 'sensitive' })
  task.changes = { files: ['sensitive'], diff: 'sensitive' }
  expect(queueReport(state, task, 2)).toBe(state)
  task.reportTo = 'sage'
  const a = queueReport(state, task, 2)
  const b = queueReport(a, { ...task, id: 'two' }, 3)
  expect(b.entries).toHaveLength(2)
  expect(b.entries[1]?.text).not.toContain('sensitive')
  expect(b.entries[1]?.text.match(/等待验收/g)).toHaveLength(2)
})

test('项目只读设计、复核和讨论重发不依赖 Git 工作目录仍然在线', async () => {
  const { ProjectActions } = await import('../src/app/project.ts')
  const { GitWorkspaces } = await import('../src/git/workspaces.ts')
  const project = { root: '/offline', head: 'abc', branch: 'main', dirty: false }
  const actions = new ProjectActions(new GitWorkspaces('/offline'))
  const state = apply(
    initialSnapshot(),
    { type: 'createRoom', name: '背景资料' },
    'docs',
    1,
    project,
  )
  const request = {
    requestId: 'discussion',
    command: { type: 'draft', role: 'design', roomId: 'docs', memberId: 'sage', text: '讨论方案' },
  } as const
  await expect(actions.prepare(request, state)).resolves.toBe(request)
  const sent = apply(state, { ...request.command, type: 'chat' }, 'original', 2)
  const retry = {
    requestId: 'new',
    command: { type: 'retry', roomId: 'docs', entryId: 'original', version: 1 },
  } as const
  await expect(actions.prepare(retry, sent)).resolves.toBe(retry)
})
