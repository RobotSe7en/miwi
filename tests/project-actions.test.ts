import { test, expect, vi } from 'vitest'
import { ProjectActions } from '../src/app/project.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import type { Entry, Snapshot } from '../src/app/public.ts'
import { GitWorkspaces } from '../src/git/workspaces.ts'

const project = { root: '/repo', branch: 'main', head: 'abc', dirty: false }
const task: Entry = {
  id: 'task',
  roomId: 'demo',
  memberId: 'forge',
  kind: 'task',
  status: 'accepted',
  text: '修改',
  version: 7,
  createdAt: 1,
  updatedAt: 2,
  result: '',
  error: '',
  project,
  worktree: '/work/task',
  changes: { files: ['index.ts'], diff: 'preview' },
}
const direct = { ...task, roomId: 'other', id: 'next', inPlace: true, status: 'draft' as const }
const state: Snapshot = {
  ...initialSnapshot(),
  rooms: ['demo', 'other'].map((id) => ({ id, name: id, project, leadId: 'sage', createdAt: 1 })),
  entries: [task, direct],
}
const request = {
  requestId: 'a',
  command: { type: 'apply', roomId: 'demo', entryId: task.id, version: 7 },
} as const

test('应用期间不能删除项目、打开外部写入或在同一目录直接实施，讨论照常进行', async () => {
  const git = new GitWorkspaces('/work')
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.spyOn(git, 'apply').mockReturnValue(gate)
  const actions = new ProjectActions(git)
  const commit = vi.fn()
  const applying = actions.run(request, state, commit)
  try {
    await expect(
      actions.run(
        { requestId: 'd', command: { type: 'deleteRoom', roomId: 'demo' } },
        state,
        commit,
      ),
    ).rejects.toThrow(/正在/)
    await expect(
      actions.run(
        {
          requestId: 'e',
          command: { type: 'approve', roomId: 'other', entryId: 'next', version: 7 },
        },
        state,
        commit,
      ),
    ).rejects.toThrow(/正在/)
    expect(() => actions.assertFree(direct, project.root)).toThrow(/正在/)
    await actions.run(
      { requestId: 'c', command: { type: 'chat', roomId: 'demo', memberId: 'sage', text: '讨论' } },
      state,
      commit,
    )
    expect(commit).toHaveBeenCalledTimes(1)
  } finally {
    release()
    await applying
  }
  expect(commit).toHaveBeenCalledTimes(2)
  actions.assertFree(task, project.root)
})

test('已排队的直接实施占用原目录，应用失败后能重试', async () => {
  const git = new GitWorkspaces('/work')
  const write = vi
    .spyOn(git, 'apply')
    .mockRejectedValueOnce(Error('模拟冲突'))
    .mockResolvedValue(undefined)
  const actions = new ProjectActions(git)
  const waiting: Snapshot = { ...state, entries: [task, { ...direct, status: 'queued' }] }
  await expect(actions.run(request, waiting, vi.fn())).rejects.toThrow(/当前目录/)
  expect(write).not.toHaveBeenCalled()
  await expect(actions.run(request, state, vi.fn())).rejects.toThrow(/模拟冲突/)
  await actions.run(request, state, vi.fn())
  expect(write).toHaveBeenCalledTimes(2)
})

test('已绑定的仓库搬走后，不能悄悄切换成上级仓库', async () => {
  const git = new GitWorkspaces('/work')
  vi.spyOn(git, 'inspect').mockResolvedValue({ ...project, root: '/parent' })
  const actions = new ProjectActions(git)
  const commit = vi.fn()
  await expect(
    actions.run(
      {
        requestId: 'draft',
        command: { type: 'draft', memberId: 'forge', roomId: 'demo', text: '实施' },
      },
      state,
      commit,
    ),
  ).rejects.toThrow(/目录/)
  expect(commit).not.toHaveBeenCalled()
})

test('先批准直接实施时不能被另一个项目的应用操作抢占目录', async () => {
  const git = new GitWorkspaces('/work')
  const write = vi.spyOn(git, 'apply').mockResolvedValue(undefined)
  const actions = new ProjectActions(git)
  const approve = actions.run(
    { requestId: 'ok', command: { type: 'approve', roomId: 'other', entryId: 'next', version: 7 } },
    state,
    vi.fn(),
  )
  await expect(actions.run(request, state, vi.fn())).rejects.toThrow(/正在/)
  await approve
  expect(write).not.toHaveBeenCalled()
})
