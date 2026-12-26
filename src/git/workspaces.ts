import { execFile } from 'node:child_process'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { ChangeSet, ProjectInfo, Workspaces } from '../app/ports.ts'

const maxPatch = 512 * 1024
const oversized = '变更超过 512 KiB，请在独立工作区查看并手动应用。'
const manual = '变更含二进制、链接或子模块，请在独立工作区查看并手动应用。'

// A parent shell or Git hook may have its own index and worktree.
const { PATH, HOME, USER, LANG, TMPDIR } = process.env
const environment = { PATH, HOME, USER, LANG, TMPDIR }

function git(cwd: string, args: string[], input?: string, index?: string): Promise<string> {
  const env = {
    ...environment,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    ...(index ? { GIT_INDEX_FILE: index } : {}),
  }
  const command = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args]
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      command,
      { cwd, env, maxBuffer: maxPatch },
      (error, stdout, stderr) => {
        if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reject(new Error(oversized))
        else if (error) reject(new Error(stderr.trim() || 'Git 命令未完成，请检查安装和仓库路径。'))
        else resolve(stdout)
      },
    )
    child.stdin?.end(input)
  })
}

function blocked(patch: string) {
  if (Buffer.byteLength(patch) > maxPatch) return oversized
  if (
    /^(?:GIT binary patch|Binary files |Submodule |[-+]Subproject commit |(?:new file|deleted file|old|new) mode (?:120000|160000)|index [a-f0-9]+\.\.[a-f0-9]+ (?:120000|160000))/m.test(
      patch,
    ) ||
    patch.includes('\u0000') ||
    patch.includes('\uFFFD')
  )
    return manual
}

// Let Git resolve quoted file names and a/ b/ prefixes. A model can propose
// ordinary text content, never Git metadata, links, or hidden rename sources.
async function validateTargets(work: string, patch: string) {
  if (
    /^(?:(?:copy|rename) (?:from|to) |(?:new file|deleted file|old|new) mode (?!100(?:644|755)$))/m.test(
      patch,
    )
  )
    throw new Error(manual)
  const records = await git(work, ['apply', '--recount', '--numstat', '-z', '-'], patch)
  for (const row of records.split('\0').filter(Boolean)) {
    const path = row.replace(/^\d+\t\d+\t/, '')
    const parts = path.split('/')
    if (
      path === row ||
      parts.some(
        (s) => !s || s === '.' || s === '..' || /^\.git(?:modules|attributes|config)?$/i.test(s),
      )
    ) {
      throw new Error('模型补丁仅支持工作区内的普通文本文件。')
    }
    const existing = await lstat(join(work, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing && !existing.isFile()) throw new Error(manual)
  }
}

async function applyText(directory: string, patch: string, fromModel = false) {
  const reason = blocked(patch)
  if (reason) throw new Error(reason)
  if (fromModel) await validateTargets(directory, patch)
  const args = ['apply', '--whitespace=nowarn', ...(fromModel ? ['--recount'] : [])]
  await git(directory, [...args, '--check', '-'], patch)
  await git(directory, [...args, '-'], patch)
}

export class GitWorkspaces implements Workspaces {
  constructor(private readonly baseDir: string) {}

  async inspect(directory: string): Promise<ProjectInfo> {
    const root = await realpath((await git(directory, ['rev-parse', '--show-toplevel'])).trimEnd())
    const [head, branch, status] = await Promise.all([
      git(root, ['rev-parse', '--verify', 'HEAD']),
      git(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
      git(root, ['status', '--porcelain', '--untracked-files=normal']),
    ])
    return { root, head: head.trim(), branch: branch.trim(), dirty: !!status }
  }

  async create(project: ProjectInfo, taskId: string): Promise<string> {
    const current = await this.inspect(project.root)
    this.checkBase(project, current)
    await mkdir(this.baseDir, { recursive: true })
    const dir = await realpath(this.baseDir)
    const worktree = resolve(dir, taskId)
    if (dirname(worktree) !== dir || worktree.startsWith(project.root + '/'))
      throw new Error('独立工作区需要位于项目目录之外。')
    await mkdir(worktree)
    await git(project.root, ['worktree', 'add', '--detach', worktree, project.head])
    return worktree
  }

  async currentDiff(project: ProjectInfo) {
    const current = await this.inspect(project.root)
    // A handoff may include commits. Compare to the approved base without authorizing a write.
    this.checkBase(project, current, 'compare')
    return this.compare(current.root, project.head)
  }

  private checkBase(project: ProjectInfo, current: ProjectInfo, mode: 'compare' | 'write' = 'write') {
    if (
      current.root !== project.root ||
      (mode === 'write' && current.head !== project.head) ||
      current.branch !== project.branch
    ) {
      throw new Error('目标分支或基线已变化，请重新核对项目。')
    }
  }

  private async managed(worktree: string) {
    const work = await realpath(worktree)
    if (
      dirname(work) !== (await realpath(this.baseDir)) ||
      (await git(work, ['rev-parse', '--show-toplevel'])).trimEnd() !== work
    ) {
      throw new Error('只能操作当前应用创建的独立工作区。')
    }
    return work
  }

  async diff(worktree: string, base: string): Promise<ChangeSet> {
    return this.compare(await this.managed(worktree), base)
  }

  private async compare(work: string, base: string): Promise<ChangeSet> {
    // Add intent-to-add entries on a temporary copy. This includes new files
    // without touching the user's staging area or storing file bodies in it.
    const dir = await mkdtemp(join(tmpdir(), 'miwi-index-'))
    const index = join(dir, 'index')
    const files: string[] = []
    try {
      const origin = (await git(work, ['rev-parse', '--git-path', 'index'])).trimEnd()
      // Git rechecks same-size edits at the index timestamp ("racy Git").
      // Giving the copy a later timestamp can make a real edit look clean.
      const source = resolve(work, origin)
      const mtime = Math.floor((await stat(source)).mtimeMs) / 1000
      await copyFile(source, index)
      await utimes(index, mtime, mtime)
      await git(work, ['add', '-N', '--all', '--', '.'], undefined, index)
      const flags = [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        '--ignore-submodules=none',
      ]
      const names = await git(work, [...flags, '--name-only', '-z', base, '--'], undefined, index)
      files.push(...names.split('\0').filter(Boolean))
      const diff = await git(
        work,
        [...flags, '--unified=3', '--src-prefix=a/', '--dst-prefix=b/', base, '--'],
        undefined,
        index,
      )
      const reason = blocked(diff)
      return reason ? { files, diff: '', blocked: reason } : { files, diff }
    } catch (error) {
      if (error instanceof Error && error.message === oversized)
        return { files, diff: '', blocked: oversized }
      throw error
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  async patch(worktree: string, patch: string) {
    await applyText(await this.managed(worktree), patch.endsWith('\n') ? patch : patch + '\n', true)
  }

  async apply(project: ProjectInfo, worktree: string, changes: ChangeSet) {
    if (changes.blocked || !changes.diff) throw new Error(changes.blocked || '没有可以应用的文本变更。')
    const latest = await this.diff(worktree, project.head)
    if (latest.diff !== changes.diff) throw new Error('工作区变更已更新，请重新预览。')
    const current = await this.inspect(project.root)
    this.checkBase(project, current)
    if (current.dirty) throw new Error('当前项目有未提交的改动，请先整理再应用。')
    await applyText(current.root, changes.diff)
  }

  async remove(root: string, worktree: string) {
    const path = await this.managed(worktree)
    await git(root, ['worktree', 'remove', '--force', path])
  }
}
