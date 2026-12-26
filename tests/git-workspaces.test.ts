import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { GitWorkspaces } from '../src/git/workspaces.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim()
const read = (cwd: string, file: string) => readFileSync(join(cwd, file), 'utf8')
const write = (cwd: string, file: string, text: string) => writeFileSync(join(cwd, file), text)
let dir: string, root: string, workspace: GitWorkspaces

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'miwi-git-'))
  root = join(dir, '项目 with spaces')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.email', 'test@example.test')
  git(root, 'config', 'user.name', 'Fixture')
  write(root, 'rows.txt', 'original\n')
  write(root, 'config.txt', 'original\n')
  write(root, '.gitignore', 'local-only\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'initial')
  workspace = new GitWorkspaces(join(dir, 'tasks'))
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('根目录规范化，任务隔离于已有修改和个人文件，不覆盖同名工作区', async () => {
  const alias = join(dir, 'alias')
  symlinkSync(root, alias, 'dir')
  mkdirSync(join(root, 'src'))
  write(root, 'rows.txt', 'uncommitted')
  write(root, 'new.txt', 'private')
  const project = await workspace.inspect(join(alias, 'src'))
  expect(project).toEqual({
    root: git(root, 'rev-parse', '--show-toplevel'),
    head: git(root, 'rev-parse', 'HEAD'),
    branch: 'main',
    dirty: true,
  })
  const work = await workspace.create(project, 'task-1')
  expect(read(work, 'rows.txt')).toBe('original\n')
  expect(() => read(work, 'new.txt')).toThrow()
  expect(git(work, 'branch', '--show-current')).toBe('')
  await expect(workspace.create(project, 'task-1')).rejects.toThrow()
  expect(read(root, 'rows.txt')).toBe('uncommitted')
})

test('预览汇集已提交、暂存、未暂存和新文件，保持两个真实 index，不提交、不自动清理', async () => {
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'task-2')
  write(work, 'rows.txt', 'committed\n')
  git(work, 'commit', '-qam', 'edit rows')
  write(work, 'config.txt', 'staged\n')
  git(work, 'add', 'config.txt')
  write(work, 'config.txt', 'final\n')
  write(work, '新建 表格.txt', '中文表头\n')
  write(work, 'local-only', 'secret')
  const before = git(work, 'status', '--porcelain')
  const change = await workspace.diff(work, project.head)
  expect(change.blocked).toBeUndefined()
  expect(change.files.sort()).toEqual(['config.txt', 'rows.txt', '新建 表格.txt'])
  expect(change.diff).toContain('+final')
  expect(change.diff).not.toContain('secret')
  expect(git(work, 'status', '--porcelain')).toBe(before)
  expect(git(work, 'show', ':config.txt')).toBe('staged')
  await workspace.apply(project, work, change)
  expect(read(root, 'config.txt')).toBe('final\n')
  expect(read(root, 'rows.txt')).toBe('committed\n')
  expect(read(root, '新建 表格.txt')).toBe('中文表头\n')
  expect(git(root, 'diff', '--cached')).toBe('')
  expect(git(root, 'rev-parse', 'HEAD')).toBe(project.head)
  expect(read(work, 'rows.txt')).toBe('committed\n')
})

test('目标分支、目标内容或任务预览变化后均拒绝应用', async () => {
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'task-3')
  write(work, 'rows.txt', 'new\n')
  const change = await workspace.diff(work, project.head)
  git(root, 'switch', '-qc', 'elsewhere')
  await expect(workspace.apply(project, work, change)).rejects.toThrow()
  git(root, 'switch', '-q', 'main')
  write(root, 'config.txt', 'dirty\n')
  await expect(workspace.apply(project, work, change)).rejects.toThrow()
  write(root, 'config.txt', 'original\n')
  write(work, 'rows.txt', 'later\n')
  await expect(workspace.apply(project, work, change)).rejects.toThrow()
  expect(read(root, 'rows.txt')).toBe('original\n')
})

test('二进制、超限、符号链接退回人工查看', async () => {
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'task-4')
  write(work, 'asset', '\x00binary')
  const binary = await workspace.diff(work, project.head)
  expect(binary.blocked).toBeTruthy()
  await expect(workspace.apply(project, work, binary)).rejects.toThrow()
  write(work, 'asset', 'x'.repeat(550000))
  expect((await workspace.diff(work, project.head)).blocked).toBeTruthy()
  rmSync(join(work, 'asset'))
  symlinkSync(join(root, 'rows.txt'), join(work, 'shortcut'))
  expect((await workspace.diff(work, project.head)).blocked).toBeTruthy()
})

test('纯文本补丁只写到受管工作区，拒绝目录越界与任意目录删除', async () => {
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'task-5')
  const patch = '--- a/rows.txt\n+++ b/rows.txt\n@@ -1 +1 @@\n-original\n+changed\n'
  await workspace.patch(work, patch)
  expect(read(work, 'rows.txt')).toBe('changed\n')
  await expect(workspace.patch(root, patch)).rejects.toThrow()
  await expect(
    workspace.patch(work, '--- /dev/null\n+++ b/../bad\n@@ -0,0 +1 @@\n+oops\n'),
  ).rejects.toThrow()
  await expect(workspace.remove(root, root)).rejects.toThrow()
  const other = join(dir, 'tasks', 'not-ours')
  mkdirSync(other)
  write(other, 'safe', 'keep')
  await expect(workspace.remove(root, other)).rejects.toThrow()
  expect(read(other, 'safe')).toBe('keep')
  expect(read(root, 'rows.txt')).toBe('original\n')
  await workspace.remove(root, work)
  expect(() => read(work, 'rows.txt')).toThrow()
})

test('模型补丁不触及 Git 元数据、符号链接或子模块', async () => {
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'patch-limits')
  const create = (name: string, mode: string) =>
    [
      'diff --git a/' + name + ' b/' + name,
      'new file mode ' + mode,
      '--- /dev/null',
      '+++ b/' + name,
      '@@ -0,0 +1 @@',
      '+rows.txt',
      '',
    ].join('\n')
  for (const [name, mode] of [
    ['.gitmodules', '100644'],
    ['.git/config', '100644'],
    ['.gitattributes', '100644'],
    ['shortcut', '120000'],
    ['module', '160000'],
  ] as const) {
    await expect(workspace.patch(work, create(name, mode))).rejects.toThrow()
  }
  symlinkSync('rows.txt', join(work, 'existing'))
  await expect(
    workspace.patch(work, '--- a/existing\n+++ b/existing\n@@ -1 +1 @@\n-rows.txt\n+config.txt\n'),
  ).rejects.toThrow()
  await workspace.patch(work, create('表格.csv', '100644'))
  expect(read(work, '表格.csv')).toBe('rows.txt\n')
  expect(read(work, 'rows.txt')).toBe('original\n')
})

test('基线变化时禁止创建，目标已有同名本地文件时禁止覆盖', async () => {
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'existing')
  write(work, 'new.txt', 'agent')
  const change = await workspace.diff(work, project.head)
  write(root, 'new.txt', 'local')
  await expect(workspace.apply(project, work, change)).rejects.toThrow()
  expect(read(root, 'new.txt')).toBe('local')
  git(root, 'add', 'new.txt')
  git(root, 'commit', '-qm', 'advance')
  await expect(workspace.create(project, 'new')).rejects.toThrow()
  await expect(workspace.apply(project, work, change)).rejects.toThrow()
})

test('预览补丁不受用户的零行上下文设置影响，能直接应用', async () => {
  write(root, 'rows.txt', 'first\nsecond\nlast\n')
  git(root, 'commit', '-qam', 'seed')
  git(root, 'config', 'diff.context', '0')
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'context')
  write(work, 'rows.txt', 'first\nchanged\nlast\n')
  const changes = await workspace.diff(work, project.head)
  await workspace.apply(project, work, changes)
  expect(read(root, 'rows.txt')).toBe('first\nchanged\nlast\n')
  expect(git(root, 'config', 'diff.context')).toBe('0')
})

test('仅含未提交修改的子模块也需人工检查', async () => {
  const sub = join(dir, 'module')
  git(root, 'clone', '-q', root, sub)
  git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'nested')
  git(root, 'commit', '-qm', 'submodule')
  const project = await workspace.inspect(root)
  write(root, 'nested/rows.txt', 'dirty\n')
  const changes = await workspace.currentDiff(project)
  expect(changes.files).toEqual(['nested'])
  expect(changes.blocked).toContain('子模块')
  expect(changes.diff).toBe('')
})

test('索引与文件同一时间戳时，临时索引仍能看见等长改写', async () => {
  git(root, 'config', 'core.checkStat', 'minimal')
  git(root, 'config', 'core.trustctime', 'false')
  const file = join(root, 'rows.txt')
  const second = Math.floor(Date.now() / 1000) - 30
  utimesSync(file, second, second)
  git(root, 'add', 'rows.txt')
  const project = await workspace.inspect(root)
  utimesSync(join(root, '.git/index'), second, second)
  write(root, 'rows.txt', 'proposed\n')
  utimesSync(file, second, second)
  expect(git(root, 'diff', '--name-only', 'HEAD')).toBe('rows.txt')
  const changes = await workspace.currentDiff(project)
  expect(changes.files).toEqual(['rows.txt'])
  expect(changes.diff).toContain('+proposed')
})

test('当前目录按确认时的提交对比，可查看外部提交，但不能再向变化的基线应用', async () => {
  const project = await workspace.inspect(root)
  const work = await workspace.create(project, 'old-base')
  write(work, 'rows.txt', 'proposed\n')
  const patch = await workspace.diff(work, project.head)
  write(root, 'config.txt', 'external\n')
  git(root, 'commit', '-qam', 'external')
  const changes = await workspace.currentDiff(project)
  expect(changes.files).toEqual(['config.txt'])
  expect(changes.diff).toContain('+external')
  await expect(workspace.apply(project, work, patch)).rejects.toThrow('基线')
  git(root, 'switch', '-qc', 'another')
  await expect(workspace.currentDiff(project)).rejects.toThrow('分支')
})
