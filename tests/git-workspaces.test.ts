import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { currentChanges, refreshProject } from '../src/app/project.ts'
import { GitWorkspaces, parseDiff } from '../src/git/workspaces.ts'

// Change the worktree precisely between listing files and reading one path.
let beforeSingle: (() => void) | undefined
let failAdd = false
let diffResult: { chunks: Buffer[], stderr?: string, signal?: NodeJS.Signals } | undefined
vi.mock(import('node:child_process'), async (original) => {
  const child = await original()
  return {
    ...child,
    execFile: ((...args: Parameters<typeof child.execFile>) => {
      if (failAdd && args[1]?.includes('add')) {
        args[0] = process.execPath
        args[1] = ['-e', 'console.error("error: short read while indexing rows.txt"); process.exitCode = 128']
      }
      return child.execFile(...args)
    }) as typeof child.execFile,
    spawn: ((...args: Parameters<typeof child.spawn>) => {
      if (args[1].includes(':(top,literal)rows.txt')) beforeSingle?.()
      if (!diffResult) return child.spawn(...args)
      const { chunks, stderr, signal } = diffResult
      const proc = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(),
      })
      queueMicrotask(() => {
        for (const chunk of chunks) proc.stdout.emit('data', chunk)
        if (stderr) proc.stderr.emit('data', Buffer.from(stderr))
        const exitSignal = proc.kill.mock.calls.length ? 'SIGTERM' : signal
        proc.emit('close', exitSignal ? null : stderr ? 128 : 0, exitSignal)
      })
      return proc
    }) as typeof child.spawn,
  }
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim()
const read = (cwd: string, file: string) => readFileSync(join(cwd, file), 'utf8')
const write = (cwd: string, file: string, text: string) => writeFileSync(join(cwd, file), text)
let dir: string, root: string, workspace: GitWorkspaces

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wim-git-'))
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
  workspace = new GitWorkspaces()
})

afterEach(() => {
  beforeSingle = undefined
  failAdd = false
  diffResult = undefined
  rmSync(dir, { recursive: true, force: true })
})

test('从别名下的子目录确定真实仓库与改动状态', async () => {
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
  expect('apply' in workspace).toBe(false)
  expect('create' in workspace).toBe(false)
  expect(read(root, 'rows.txt')).toBe('uncommitted')
})

test('预览汇集已提交、暂存、未暂存和新文件，不改变暂存区与当前提交', async () => {
  const project = await workspace.inspect(root)
  const work = root
  write(work, 'rows.txt', 'committed\n')
  git(work, 'commit', '-qam', 'edit rows')
  write(work, 'config.txt', 'staged\n')
  git(work, 'add', 'config.txt')
  write(work, 'config.txt', 'final\n')
  write(work, '新建 表格.txt', '中文表头\n')
  write(work, 'local-only', 'secret')
  const before = git(work, 'status', '--porcelain')
  const change = await workspace.diffSnapshot(project)
  expect(change.blocked).toBeUndefined()
  expect(change.files.sort()).toEqual(['config.txt', 'rows.txt', '新建 表格.txt'])
  expect(change.diff).toContain('+final')
  expect(change.diff).not.toContain('secret')
  expect(git(work, 'status', '--porcelain')).toBe(before)
  expect(git(work, 'show', ':config.txt')).toBe('staged')
  expect(git(root, 'log', '-1', '--format=%s')).toBe('edit rows')
})

test('二进制、超限、符号链接退回人工查看', async () => {
  const project = await workspace.inspect(root)
  const work = root
  write(work, 'asset', '\x00binary')
  const binary = await workspace.diffSnapshot(project)
  expect(binary).toMatchObject({
    files: ['asset'],
    diff: '',
    blocked: '变更含二进制、链接或子模块，请在项目中查看。',
  })
  write(work, 'asset', 'x'.repeat(550000))
  expect(await workspace.diffSnapshot(project)).toMatchObject({ diff: '', singleFile: true })
  rmSync(join(work, 'asset'))
  symlinkSync(join(root, 'rows.txt'), join(work, 'shortcut'))
  expect(await workspace.diffSnapshot(project)).toMatchObject({
    diff: '', blocked: binary.blocked,
    files: ['shortcut'],
  })
})

test('混合改动按 Git 顺序保留完整文本段和原始中文路径', async () => {
  const project = await workspace.inspect(root)
  const file = '中文 代码.ts'
  write(root, 'rows.txt', 'changed\n')
  write(root, file, '第一行\n第二行\n')
  const text = await workspace.diffSnapshot(project)
  expect(text).toMatchObject({ files: ['rows.txt', file], diff: expect.stringContaining('+第二行') })
  write(root, 'icon.png', '\0image')
  symlinkSync('rows.txt', join(root, 'shortcut'))
  write(root, 'unknown', '\uFFFD')
  expect(await workspace.diffSnapshot(project, file)).toMatchObject({
    files: ['icon.png', 'rows.txt', 'shortcut', 'unknown', file],
    diffFiles: text.files,
    diff: text.diff,
    blocked: '部分变更含二进制、链接或子模块，请在项目中查看。',
  })
})

test.each(['普通转链接', '链接转普通', '修改链接'])('%s 不吞掉前后源码补丁', async (kind) => {
  const data = join(root, 'data')
  if (kind === '普通转链接') write(root, 'data', 'hidden-old')
  else symlinkSync('hidden-old', data)
  git(root, 'add', 'data')
  git(root, 'commit', '-qm', 'seed')
  const project = await workspace.inspect(root)
  rmSync(data)
  if (kind === '链接转普通') write(root, 'data', 'hidden-new')
  else symlinkSync('hidden-new', data)
  write(root, 'config.txt', 'before\n')
  write(root, 'rows.txt', 'after\n')
  const change = await workspace.diffSnapshot(project)
  expect(change.diff).toContain('+before')
  expect(change.diff).toContain('+after')
  expect(change.diff).not.toContain('hidden')
  expect(change.diffFiles).toEqual(['config.txt', 'rows.txt'])
  expect(change.entries).toMatchObject([
    { path: 'config.txt', status: 'M' },
    { path: 'data', status: kind === '修改链接' ? 'M' : 'T', blocked: expect.stringContaining('链接') },
    { path: 'rows.txt', status: 'M' },
  ])
})

test.each(['text', '\0binary', 'huge'])('单文件删除补丁不递归匹配 data/child (%s)', async (content) => {
  write(root, 'data', 'old\n')
  git(root, 'add', 'data')
  git(root, 'commit', '-qm', 'seed')
  const project = await workspace.inspect(root)
  rmSync(join(root, 'data'))
  mkdirSync(join(root, 'data'))
  write(root, 'data/child', content === 'huge' ? 'x'.repeat(550000) : content)
  write(root, 'lock.yaml', 'x'.repeat(550000))
  const change = await workspace.diffSnapshot(project, 'data')
  expect(change.diff).toContain('-old')
  expect(change.diff).not.toContain('data/child')
  expect(change).toMatchObject({ selectedFile: 'data', diffFiles: ['data'], singleFile: true })
  expect(change.entries?.find(e => e.path === 'data')?.status).toBe('D')
})

test('单文件新增补丁不递归匹配已删除的 data/child', async () => {
  mkdirSync(join(root, 'data'))
  write(root, 'data/child', 'hidden\n')
  git(root, 'add', 'data')
  git(root, 'commit', '-qm', 'seed')
  const project = await workspace.inspect(root)
  rmSync(join(root, 'data'), { recursive: true })
  write(root, 'data', 'new\n')
  write(root, 'lock.yaml', 'x'.repeat(550000))
  const change = await workspace.diffSnapshot(project, 'data')
  expect(change.diff).toContain('+new')
  expect(change.diff).not.toContain('data/child')
  expect(change.entries?.find(e => e.path === 'data')?.status).toBe('A')
})

test.each([
  ['普通仓库', 'Y'], ['混合仓库', 'Y'], ['普通仓库', '中'], ['混合仓库', '中'],
])('%s 按真实补丁字节精确限制 512 KiB（%s）', async (kind, char) => {
  write(root, 'old', 'old-value\n')
  git(root, 'add', 'old')
  git(root, 'commit', '-qm', 'seed')
  const project = await workspace.inspect(root)
  const mixed = kind === '混合仓库'
  if (mixed) {
    write(root, 'big', 'x'.repeat(550000))
    write(root, 'asset', '\0binary')
    symlinkSync('old', join(root, 'link'))
    write(root, 'rows.txt', 'small\n')
  }
  const patch = () => execFileSync('git', [
    'diff', '--no-color', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', 'HEAD', '--', 'old',
  ], { cwd: root })
  write(root, 'old', 'Y\n')
  const overhead = patch().length - 1
  for (const size of [524287, 524288, 524289]) {
    const n = size - overhead
    const width = Buffer.byteLength(char)
    write(root, 'old', char.repeat(Math.floor(n / width)) + 'Y'.repeat(n % width) + '\n')
    const expected = patch()
    expect(expected.length).toBe(size)
    const change = await workspace.diffSnapshot(project, mixed ? 'old' : undefined)
    if (size > 524288) {
      expect(change.diff).toBe('')
      expect(change.fileBlocked).toContain('512 KiB')
    } else {
      expect(Buffer.byteLength(change.diff)).toBe(size)
      expect(change.diff).toBe(expected.toString('utf8'))
      expect(change.blocked).toBeUndefined()
      expect(change.fileBlocked).toBeUndefined()
      expect(!!change.singleFile).toBe(mixed)
    }
  }
  if (mixed) {
    expect(await workspace.diffSnapshot(project, 'rows.txt')).toMatchObject({
      files: ['asset', 'big', 'link', 'old', 'rows.txt'], diffFiles: ['rows.txt'], diff: expect.stringContaining('+small'),
    })
  }
})

test('双 NUL 和中文分别跨块时保持分段及 UTF-8 完整', async () => {
  const project = await workspace.inspect(root)
  const patch = 'diff --git a/a b/a\n@@ -1 +1 @@\n-a\n+中\n'
  const bytes = Buffer.from('\0' + patch)
  diffResult = { chunks: [
    Buffer.from(':100644 100644 abc def M\0a\0'), bytes.subarray(0, -2), bytes.subarray(-2),
  ] }
  expect(await workspace.diffSnapshot(project)).toMatchObject({ files: ['a'], diff: patch })
})

test('stderr 超出 512 KiB 时报告输出超限，不当作补丁超限或仓库路径错误', async () => {
  const project = await workspace.inspect(root)
  diffResult = { chunks: [], stderr: 'x'.repeat(524289) }
  await expect(workspace.diffSnapshot(project)).rejects.toThrow('Git 输出过大')
})

test('总补丁超限默认跳过链接，区分缺失和不可预览且不改索引和对象库', async () => {
  const project = await workspace.inspect(root)
  const index = readFileSync(join(root, '.git/index'))
  const objects = git(root, 'count-objects', '-v')
  symlinkSync('rows.txt', join(root, '!link'))
  write(root, 'a.ts', 'first\n')
  write(root, 'asset.png', '\0image')
  write(root, 'lock.yaml', 'x'.repeat(550000))
  const initial = await workspace.diffSnapshot(project)
  expect(initial).toMatchObject({
    files: ['!link', 'a.ts', 'asset.png', 'lock.yaml'],
    singleFile: true, selectedFile: 'a.ts', diffFiles: ['a.ts'], diff: expect.stringContaining('+first'),
  })
  expect(initial.blocked).toBeUndefined()
  for (const file of ['missing', '../outside', join(dir, 'outside')]) {
    const change = await workspace.diffSnapshot(project, file)
    expect(change).toMatchObject({ diff: '', diffFiles: [], selectedFile: file })
    expect(change.fileBlocked).toBeUndefined()
  }
  for (const file of ['lock.yaml', 'asset.png', '!link']) {
    const change = await workspace.diffSnapshot(project, file)
    expect(change).toMatchObject({ diff: '', diffFiles: [], selectedFile: file })
    expect(change.fileBlocked).toContain(file === 'lock.yaml' ? '512 KiB' : '链接')
  }
  expect(readFileSync(join(root, '.git/index'))).toEqual(index)
  expect(git(root, 'count-objects', '-v')).toBe(objects)
})

test('预览补丁不受用户的零行上下文设置影响', async () => {
  write(root, 'rows.txt', 'first\nsecond\nlast\n')
  git(root, 'commit', '-qam', 'seed')
  git(root, 'config', 'diff.context', '0')
  const project = await workspace.inspect(root)
  const work = root
  write(work, 'rows.txt', 'first\nchanged\nlast\n')
  const changes = await workspace.diffSnapshot(project)
  expect(changes.diff).toContain(' first\n-second\n+changed\n last')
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
  const changes = await workspace.diffSnapshot(project)
  expect(changes.files).toEqual(['nested'])
  expect(changes.blocked).toContain('子模块')
  expect(changes.diff).toBe('')
  write(root, 'rows.txt', 'text\n')
  const mixed = await workspace.diffSnapshot(project)
  expect(mixed.files).toEqual(['nested', 'rows.txt'])
  expect(mixed.diffFiles).toEqual(['rows.txt'])
  expect(mixed.diff).toContain('+text')
  expect(mixed.diff).not.toContain('Subproject')
  expect(mixed.blocked).toContain('部分变更')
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
  const changes = await workspace.diffSnapshot(project)
  expect(changes.files).toEqual(['rows.txt'])
  expect(changes.diff).toContain('+proposed')
})

test('界面按当前分支的 HEAD 对比，不把别的分支或已经提交的内容当成工作区改动', async () => {
  const project = await workspace.inspect(root)
  write(root, 'config.txt', 'external\n')
  git(root, 'commit', '-qam', 'external')
  const inspect = vi.spyOn(workspace, 'inspect')
  const update = vi.fn()
  expect((await currentChanges(workspace, project, update)).files).toEqual([])
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ head: git(root, 'rev-parse', 'HEAD') }),
  )
  git(root, 'switch', '-qc', 'another')
  write(root, 'config.txt', 'different branch\n')
  const next = await currentChanges(workspace, project, update)
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ branch: 'another' }))
  expect(next.diff).toContain('-external')
  expect(next.diff).toContain('+different branch')
  expect(inspect).toHaveBeenCalledTimes(2)
})

test('绑定的子仓库搬走后不能退到外层仓库', async () => {
  const sub = join(root, 'nested')
  git(root, 'clone', '-q', root, sub)
  const child = await workspace.inspect(sub)
  rmSync(join(sub, '.git'), { recursive: true })
  await expect(refreshProject(workspace, child)).rejects.toThrow(/目录/)
  await expect(currentChanges(workspace, child, vi.fn())).rejects.toThrow(/目录/)
})

test('刚初始化的空仓库无需先提交。查看新文件时不写入真实索引、提交或对象', async () => {
  const empty = join(dir, 'blank')
  mkdirSync(empty)
  git(empty, 'init', '-q', '-b', 'start')
  const initial = await workspace.inspect(empty)
  expect(initial).toMatchObject({ head: '', branch: 'start', dirty: false })
  expect(await workspace.diffSnapshot(initial)).toEqual({ files: [], diff: '' })
  write(empty, '中文.txt', '内容\n')
  const withChanges = await workspace.inspect(empty)
  expect(withChanges).toMatchObject({ head: '', dirty: true })
  const objects = git(empty, 'count-objects', '-v')
  const changes = await workspace.diffSnapshot(withChanges)
  expect(changes.files).toEqual(['中文.txt'])
  expect(changes.diff).toContain('+内容')
  expect(git(empty, 'count-objects', '-v')).toBe(objects)
  expect(() => read(empty, '.git/index')).toThrow()
  git(empty, 'add', '中文.txt')
  write(empty, '中文.txt', '新内容\n')
  expect((await workspace.diffSnapshot(withChanges)).diff).toContain('+新内容')
  expect(git(empty, 'show', ':中文.txt')).toBe('内容')
})
test('普通目录按真实路径打开，不写入 Git 元数据。用户自行初始化后按同一个项目继续', async () => {
  const plain = join(dir, 'plain')
  mkdirSync(plain)
  const alias = join(dir, 'link-to-folder')
  symlinkSync(plain, alias)
  const selected = await workspace.inspect(alias)
  expect(selected).toEqual({ root: realpathSync(plain), kind: 'folder' })
  expect(await refreshProject(workspace, selected)).toEqual(selected)
  await expect(workspace.diffSnapshot(selected)).rejects.toThrow(/Git/)
  expect(() => read(plain, '.git/HEAD')).toThrow()
  git(plain, 'init', '-q', '-b', 'new')
  const repo = await refreshProject(workspace, selected)
  expect(repo).toMatchObject({ root: realpathSync(plain), branch: 'new', head: '' })
  rmSync(join(plain, '.git'), { recursive: true })
  await expect(refreshProject(workspace, repo)).rejects.toThrow(/仓库/)
})
test('消失的目录、损坏的 Git 工作树不会被误判为普通目录', async () => {
  const missing = join(dir, 'gone')
  await expect(workspace.inspect(missing)).rejects.toThrow(/目录/)
  mkdirSync(missing)
  write(missing, '.git', 'gitdir: /nonexistent/linked-repo')
  await expect(workspace.inspect(missing)).rejects.toThrow()
})
test('分离的 HEAD 显示实际提交，不会被当作空仓库', async () => {
  const old = git(root, 'rev-parse', 'HEAD')
  git(root, 'switch', '-q', '--detach')
  const project = await workspace.inspect(root)
  expect(project).toMatchObject({ branch: '', head: old })
  write(root, 'rows.txt', 'updated\n')
  expect((await workspace.diffSnapshot(project)).diff).toContain('+updated')
})

test('刷新分支后同仓库的标题和本次执行记录跟随实际分支，历史和其他仓库不变', async () => {
  const { observeProject } = await import('../src/app/project.ts')
  const { initialSnapshot } = await import('../src/app/ports.ts')
  const project = await workspace.inspect(root)
  const base = { ...initialSnapshot().rooms[0]!, project }
  const elsewhere = { ...base, id: 'other', project: { ...project, root: root + '-elsewhere' } }
  const done = {sessionKey:'test',depth:0,authoritySeq:0,readOnly:false,
    id: 'old',
    memberId: 'a',
    roomId: base.id,
    text: '原问题',
    version: 1,
    result: '',
    error: '',
    project,
    status: 'done' as const,
    createdAt: 1,
    updatedAt: 2,
  }
  const running = { ...done, id: 'now', status: 'running' as const }
  const state = {
    ...initialSnapshot(),
    rooms: [base, { ...base, id: 'next' }, elsewhere],
    entries: [done, running],
  }
  expect(observeProject(state, project)).toBe(state)
  git(root, 'switch', '-qc', 'next')
  const latest = await refreshProject(workspace, project)
  const observed = observeProject(state, latest, running.id)
  expect(observed.rooms.map((r) => r.project?.branch)).toEqual(['next', 'next', 'main'])
  expect(observed.rooms.at(-1)).toBe(elsewhere)
  expect(observed.entries[0]).toBe(done)
  expect(observed.entries[1]?.project).toEqual(latest)
  expect(observeProject(state, latest).entries).toBe(state.entries)
  expect(observeProject(observed, latest, running.id)).toBe(observed)
})

test('大量待提交文件只限制补丁预览，不阻止打开项目和发送消息', async () => {
  const blob = git(root, 'rev-parse', 'HEAD:rows.txt')
  const paths = Array.from(
    { length: 4600 },
    (_, i) => '100644 ' + blob + '\tbulk/entry-' + i + '.txt\n',
  )
  execFileSync('git', ['update-index', '--index-info'], { cwd: root, input: paths.join('') })
  git(root, 'commit', '-qm', 'track large file set')
  const project = await workspace.inspect(root)
  expect(project).toMatchObject({
    head: git(root, 'rev-parse', 'HEAD'),
    branch: 'main',
    dirty: true,
  })
  await expect(refreshProject(workspace, project)).resolves.toEqual(project)
  const changes = await workspace.diffSnapshot(project)
  expect(changes.diff).toContain('-original')
  expect(changes.selectedFile).toBe(changes.files[0])
  expect(changes.singleFile).toBe(true)
  expect(changes.files).toHaveLength(4600)
})

const writing = '读取时工作区文件正在写入，请刷新重试。'

test.each(['add', 'diff', 'SIGBUS'])('%s 并发截断仅报告写入冲突，手动刷新可恢复', async (failure) => {
  const project = await workspace.inspect(root)
  write(root, 'rows.txt', 'before\n')
  if (failure === 'add') failAdd = true
  else {
    const chunks = [Buffer.from(':100644 100644 abc def M\0rows.txt\0\0diff --git a/rows.txt b/rows.txt\n+partial\n')]
    diffResult = failure === 'SIGBUS'
      ? { chunks, signal: 'SIGBUS' }
      : { chunks, stderr: 'error: short read while indexing rows.txt\nfatal: unable to index file\n' }
  }
  await expect(workspace.diffSnapshot(project)).rejects.toMatchObject({ message: writing })
  failAdd = false
  diffResult = undefined
  write(root, 'rows.txt', 'after\n')
  const change = await workspace.diffSnapshot(project)
  expect(change.diff).toContain('+after')
  expect(change.diff).not.toContain('+partial')
})

test('并发读取时每段补丁的路径与同一次读取的文件和状态一致', async () => {
  const files = ['a.ts', 'b.ts']
  for (const file of files) write(root, file, 'base\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'seed')
  const project = await workspace.inspect(root)
  // Git may observe both alternating files at their base values.
  write(root, 'rows.txt', 'always changed\n')
  let active = 0
  function swap() {
    active = 1 - active
    files.forEach((file, i) => write(root, file, i === active ? 'changed-' + file + '\n' : 'base\n'))
  }
  swap()
  const timer = setInterval(swap, 11)
  let mismatches = 0, previews = 0
  async function reader() {
    for (let i = 0; i < 30; i++) {
      const change = await workspace.diffSnapshot(project).catch(error => {
        expect(error).toMatchObject({ message: writing })
      })
      if (!change) continue
      expect(change.files).toContain('rows.txt')
      const names = change.diffFiles ?? change.files
      const headers = change.diff.match(/^diff --git .*$/gm) ?? []
      if (headers.length) previews++
      if (headers.length !== names.length || names.some((file, i) =>
        headers[i] !== 'diff --git a/' + file + ' b/' + file ||
        !change.files.includes(file) ||
        !change.entries?.some(e => e.path === file && e.status === 'M')
      )) mismatches++
    }
  }
  try {
    await Promise.all([reader(), reader()])
  } finally {
    clearInterval(timer)
  }
  expect(previews).toBeGreaterThan(0)
  expect(mismatches, '60 次并发读取中的错配次数').toBe(0)
  const stable = await workspace.diffSnapshot(project)
  expect(stable.diff).toContain('+changed-' + files[active])
  expect(stable.diff).toContain('+always changed')
}, 30000)

test('合并输出仅在首个双 NUL 处分隔，二进制正文不影响后续文本', () => {
  const raw = ':100644 100644 abc def M\0a\0'
  const patch = 'diff --git a/a b/a\n@@ -1 +1 @@\n-a\n+A\n'
  expect(parseDiff('')).toEqual({ files: [], diff: '' })
  expect(parseDiff(raw)).toMatchObject({ files: ['a'], diff: '', diffFiles: [] })
  expect(parseDiff(raw + '\0' + patch)).toMatchObject({ files: ['a'], diff: patch })
  const binary = ':100644 100644 abc def M\0bin\0'
  expect(parseDiff(binary + raw + '\0diff --git a/bin b/bin\n+\0\0\n' + patch)).toMatchObject({
    files: ['bin', 'a'], diffFiles: ['a'], diff: patch,
  })
})

test('段数或任一文件头不符、合并冲突时不展示补丁', () => {
  const raw = ':100644 100644 abc def M\0a\0'
  const a = 'diff --git a/a b/a\n'
  const b = 'diff --git a/b b/b\n'
  for (const output of [
    raw + '\0' + b,
    raw + '\0diff --git a/a b/ab\n',
    raw + '\0' + a + b,
    ':100644 120000 abc def T\0a\0\0' + a + b,
    ':100644 100644 abc def U\0a\0\0' + a,
  ]) {
    expect(parseDiff(output)).toMatchObject({
      diff: '', diffFiles: [], blocked: expect.stringContaining('无法确认'),
    })
  }
})

test.each(['还原', '链接', '删除'])('超限后读取目标前变为%s，采用最新状态', async (kind) => {
  const project = await workspace.inspect(root)
  write(root, 'lock.yaml', 'x'.repeat(550000))
  write(root, 'rows.txt', 'changed\n')
  beforeSingle = () => {
    rmSync(join(root, 'rows.txt'))
    if (kind === '链接') symlinkSync('config.txt', join(root, 'rows.txt'))
    if (kind === '还原') write(root, 'rows.txt', 'original\n')
  }
  const change = await workspace.diffSnapshot(project, 'rows.txt')
  const entry = change.entries?.find(e => e.path === 'rows.txt')
  if (kind === '删除') {
    expect(entry?.status).toBe('D')
    expect(change.diff).toContain('-original')
    return
  }
  expect(change).toMatchObject({ diff: '', diffFiles: [] })
  if (kind === '还原') {
    expect(change.files).toEqual(['lock.yaml'])
    expect(entry).toBeUndefined()
    expect(change.fileBlocked).toBeUndefined()
  } else {
    expect(entry).toMatchObject({ status: 'T', blocked: expect.stringContaining('链接') })
    expect(change.fileBlocked).toContain('链接')
  }
})

test('真实 Git 的原始路径、C 引号和字面路径在全量和单文件中一致', async () => {
  const project = await workspace.inspect(root)
  const names = ['中文 空格.ts', 'a.ts', '*.ts', '[a].ts', ':colon.ts', 'a"b', 'a\\b', 'a\tb', 'a\nb', '中\t文']
  names.forEach((name, i) => write(root, name, 'value-' + i + '\n'))
  const all = await workspace.diffSnapshot(project)
  expect(all.blocked).toBeUndefined()
  expect(all.files).toHaveLength(names.length)
  const parts = all.diff.split(/(?<=\n)(?=diff --git )/)
  write(root, 'lock.yaml', 'x'.repeat(550000))
  for (const [i, name] of names.entries()) {
    const change = await currentChanges(workspace, project, vi.fn(), name)
    expect(change.selectedFile).toBe(name)
    expect(change.diffFiles).toEqual([name])
    expect(change.diff).toContain('+value-' + i + '\n')
    expect(change.diff).toBe(parts[all.files.indexOf(name)])
  }
})

test('丢失目录只阻断需要目录的发送，提示无路径', async () => {
  const { messageProject } = await import('../src/app/public.ts')
  const {testRoom} = await import('../fixtures/agents.ts')
  const {rooms,members} = testRoom()
  const room = {...rooms[0]!,project:await workspace.inspect(root)}
  const writer = members[1]!
  rmSync(root,{recursive:true})
  await expect(refreshProject(workspace,room.project)).rejects.toThrow(/^未找到原项目目录，请恢复目录后重试$/)
  expect(messageProject(writer,room)).toBe(room.project)
  expect(messageProject({...writer,canWrite:false},room)).toBeUndefined()
  expect(messageProject(writer,rooms[0]!)).toBeUndefined()
})
