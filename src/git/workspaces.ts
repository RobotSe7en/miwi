import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, realpath, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { projectUnavailable } from '../app/public.ts'
import type { ChangeSet, ProjectInfo, Workspaces } from '../app/ports.ts'

class NoRepository extends Error {}

const maxPatch = 512 * 1024
const oversized = '该文件改动超过 512 KiB，请在项目中查看。'
const unavailable = '无法确认补丁对应的文件，请刷新改动。'
const manual = '变更含二进制、链接或子模块，请在项目中查看。'

// A parent shell or Git hook may have its own index and worktree.
const { PATH, HOME, USER, LANG, TMPDIR } = process.env
const environment = { PATH, HOME, USER, LANG, TMPDIR }

function gitCommand(cwd: string, args: string[], scratch?: NodeJS.ProcessEnv) {
  const env = {
    ...environment,
    // Outside the initial discovery, never let Git fall back to a parent
    // checkout if the working tree is moved mid-read.
    GIT_CEILING_DIRECTORIES: args[0] === 'rev-parse' && args[1] === '--show-toplevel'
      ? undefined
      : dirname(cwd),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    ...scratch,
  }
  const command = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args]
  return { command, env }
}

function gitError(stderr: string, code: number | string | null | undefined, signal?: NodeJS.Signals | null) {
  if (signal === 'SIGBUS' || stderr.includes('short read while indexing'))
    return Error('读取时工作区文件正在写入，请刷新重试。')
  if (code === 0) return
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return Error('Git 输出过大，请在项目中查看。')
  if (stderr.startsWith('fatal: not a git repository (or any'))
    return new NoRepository('当前目录不是 Git 仓库')
  if (code === 'ENOENT') return Error('未找到 Git 或项目目录，请检查安装和所选路径。')
  return Error(stderr.trim() || 'Git 命令未完成，请检查安装和仓库路径。')
}

function git(cwd: string, args: string[], scratch?: NodeJS.ProcessEnv): Promise<string> {
  const { command, env } = gitCommand(cwd, args, scratch)
  return new Promise((resolve, reject) => {
    const child = execFile('git', command, { cwd, env, maxBuffer: maxPatch }, (error, stdout, stderr) => {
      // Porcelain v2 emits branch headers first. One following record proves the tree is dirty.
      if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && args[0] === 'status' && /\0[12u?!] /.test(stdout))
        return resolve(stdout)
      const failure = gitError(stderr, error ? error.code : 0, error?.signal)
      if (failure) reject(failure)
      else resolve(stdout)
    })
    child.stdin?.end()
  })
}

// The first NUL terminates the final path. Only the second one is discarded.
function patchOffset(previous: Buffer | undefined, chunk: Buffer) {
  if (previous?.at(-1) === 0 && chunk[0] === 0) return 1
  const boundary = chunk.indexOf('\0\0')
  return boundary < 0 ? -1 : boundary + 2
}

function readPatch(cwd: string, args: string[], scratch: NodeJS.ProcessEnv) {
  const { command, env } = gitCommand(cwd, args, scratch)
  return new Promise<{ raw: string, diff?: string }>((resolve, reject) => {
    const child = spawn('git', command, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const raw: Buffer[] = [], patch: Buffer[] = [], errors: Buffer[] = []
    let inPatch = false, bytes = 0, errorBytes = 0
    let spawnError: NodeJS.ErrnoException | undefined
    child.on('error', error => { spawnError = error })
    child.stderr.on('data', (chunk: Buffer) => {
      if (errorBytes > maxPatch) return
      errors.push(chunk.subarray(0, maxPatch - errorBytes))
      errorBytes += chunk.length
      if (errorBytes > maxPatch) child.kill()
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (bytes > maxPatch || errorBytes > maxPatch) return
      if (!inPatch) {
        const offset = patchOffset(raw.at(-1), chunk)
        if (offset < 0) {
          raw.push(chunk)
          return
        }
        raw.push(chunk.subarray(0, offset - 1))
        inPatch = true
        chunk = chunk.subarray(offset)
      }
      bytes += chunk.length
      if (bytes > maxPatch) child.kill()
      else patch.push(chunk)
    })
    // Wait for both pipes and the process before releasing the temporary index.
    child.on('close', (code, signal) => {
      let result = spawnError?.code ?? code
      if (errorBytes > maxPatch) result = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      else if (bytes > maxPatch && signal === 'SIGTERM' && !spawnError) result = 0
      const failure = gitError(Buffer.concat(errors).toString('utf8'), result, signal)
      if (failure) return reject(failure)
      resolve({
        raw: Buffer.concat(raw).toString('utf8'),
        diff: bytes > maxPatch ? undefined : Buffer.concat(patch).toString('utf8'),
      })
    })
  })
}

function needsManualReview(patch: string) {
  return (
    /^(?:GIT binary patch|Binary files |Submodule |[-+]Subproject commit |(?:new file|deleted file|old|new) mode (?:120000|160000)|index [a-f0-9]+\.\.[a-f0-9]+ (?:120000|160000))/m.test(
      patch,
    ) ||
    patch.includes('\u0000') ||
    patch.includes('\uFFFD')
  )
}

type Entries = NonNullable<ChangeSet['entries']>

// --no-renames gives exactly one NUL-terminated path after each raw record.
function rawEntries(raw: string): Entries {
  const parts = raw.split('\0')
  const entries: Entries = []
  for (let i = 0; i < parts.length - 1; i += 2) {
    const [oldMode, newMode, , , status] = parts[i]!.slice(1).split(' ')
    const path = parts[i + 1]
    if (!path || !(status === 'A' || status === 'M' || status === 'D' || status === 'T' || status === 'U'))
      throw Error(unavailable)
    const special = [oldMode, newMode].some((mode) => mode === '120000' || mode === '160000')
    entries.push(special ? { path, status, blocked: manual } : { path, status })
  }
  return entries
}

// Git quotes both prefixed paths. core.quotePath controls only high bytes.
const escapes: Record<string, string> = {
  '\x07': 'a', '\b': 'b', '\t': 't', '\n': 'n', '\v': 'v', '\f': 'f', '\r': 'r', '"': '"', '\\': '\\',
}

function matchesHeader(part: string, path: string) {
  const header = part.split('\n', 1)[0]
  if (!/[\x00-\x1f"\\\x7f]/.test(path) && header === 'diff --git a/' + path + ' b/' + path)
    return true
  if (!part.startsWith('diff --git "')) return false
  const quoted = (name: string) => 'diff --git "a/' + name + '" "b/' + name + '"'
  const escaped = path.replace(/[\x00-\x1f"\\\x7f]/g, c =>
    '\\' + (escapes[c] ?? c.charCodeAt(0).toString(8).padStart(3, '0')),
  )
  if (escaped !== path && header === quoted(escaped)) return true
  if (!/[^\x00-\x7f]/.test(path)) return false
  const bytes = Buffer.from(escaped).toString('latin1')
  return header === quoted(bytes.replace(/[\x80-\xff]/g, c => '\\' + c.charCodeAt(0).toString(8)))
}

export function parseDiff(output: string): ChangeSet {
  // --raw -p -z terminates the last path with NUL and adds one separator.
  const boundary = output.indexOf('\0\0')
  return boundary < 0
    ? parseParts(output, '')
    : parseParts(output.slice(0, boundary + 1), output.slice(boundary + 2))
}

function parseParts(raw: string, diff: string): ChangeSet {
  if (!raw && !diff) return { files: [], diff: '' }
  if (!raw.endsWith('\0')) throw Error(unavailable)
  const entries = rawEntries(raw)
  const files = entries.map(e => e.path)
  const parts = diff.startsWith('diff --git ') ? diff.split(/(?<=\n)(?=diff --git )/) : []
  const invalid = { files, entries, diff: '', diffFiles: [], blocked: unavailable }
  const expected = entries.reduce((n, e) => n + (e.status === 'T' ? 2 : 1), 0)
  if (entries.some(e => e.status === 'U') || parts.length !== expected) return invalid

  const diffFiles: string[] = []
  const text: string[] = []
  let offset = 0
  for (const entry of entries) {
    // A type change emits deletion and creation, in that order.
    const count = entry.status === 'T' ? 2 : 1
    const group = parts.slice(offset, offset + count)
    offset += count
    if (!group.every(part => matchesHeader(part, entry.path))) return invalid
    if (entry.blocked || group.some(needsManualReview)) {
      entry.blocked = manual
      continue
    }
    diffFiles.push(entry.path)
    text.push(...group)
  }
  if (text.length === parts.length) return { files, entries, diff }
  return { files, entries, diffFiles, diff: text.join(''), blocked: text.length ? '部分' + manual : manual }
}

export class GitWorkspaces implements Workspaces {
  async inspect(directory: string): Promise<ProjectInfo> {
    const folder = await stat(directory).catch(() => undefined)
    if (!folder?.isDirectory()) throw Error(projectUnavailable)
    let root: string
    try {
      const path = await git(directory, ['rev-parse', '--show-toplevel'])
      root = await realpath(path.replace(/\r?\n$/, ''))
    } catch (error) {
      if (!(error instanceof NoRepository)) throw error
      return { root: await realpath(directory), kind: 'folder' }
    }
    // Read branch, commit and files in a single Git snapshot. An unborn
    // branch has a name but no commit; a detached HEAD is the reverse.
    const status = await git(root, [
      'status',
      '--porcelain=v2',
      '--branch',
      '-z',
      '--no-ahead-behind',
      '--untracked-files=normal',
    ])
    const records = status.split('\0')
    const head = records
      .find((line) => line.startsWith('# branch.oid '))
      ?.slice('# branch.oid '.length)
    const branch = records
      .find((line) => line.startsWith('# branch.head '))
      ?.slice('# branch.head '.length)
    if (!head || !branch) throw Error('Git 未返回分支信息，请检查仓库状态。')
    return {
      root,
      head: head === '(initial)' ? '' : head,
      branch: branch === '(detached)' ? '' : branch,
      dirty: records.some((line) => line !== '' && !line.startsWith('# ')),
    }
  }

  async diffSnapshot(project: ProjectInfo, file?: string) {
    if (project.kind === 'folder') throw Error('当前项目未使用 Git')
    const base =
      project.head || (await git(project.root, ['hash-object', '-t', 'tree', '--stdin'])).trim()
    return this.compare(project.root, base, file)
  }

  private async compare(work: string, base: string, file?: string): Promise<ChangeSet> {
    // Add intent-to-add entries on a temporary copy. This includes new files
    // without touching the user's staging area or storing file bodies in it.
    const dir = await mkdtemp(join(tmpdir(), 'wim-index-'))
    const index = join(dir, 'index')
    try {
      const [origin, objects] = await Promise.all(
        ['index', 'objects'].map((name) => git(work, ['rev-parse', '--git-path', name])),
      )
      // Even intent-to-add can store an empty blob. Route new objects to the
      // same temporary workspace; the user's object database is read-only.
      const scratch = {
        GIT_INDEX_FILE: index,
        GIT_OBJECT_DIRECTORY: join(dir, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(resolve(work, objects!.trimEnd())),
      }
      await mkdir(scratch.GIT_OBJECT_DIRECTORY)
      // Git rechecks same-size edits at the index timestamp ("racy Git").
      // Giving the copy a later timestamp can make a real edit look clean.
      const source = resolve(work, origin!.trimEnd())
      try {
        const mtime = Math.floor((await stat(source)).mtimeMs) / 1000
        await copyFile(source, index)
        await utimes(index, mtime, mtime)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        // A freshly initialized repository has no staging index yet.
        await git(work, ['read-tree', '--empty'], scratch)
      }
      await git(work, ['add', '-N', '--all', '--', '.'], scratch)
      const args = [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        '--ignore-submodules=none',
        '--submodule=short',
        '--raw', '-p', '-z', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/', base, '--',
      ]
      const { raw, diff } = await readPatch(work, args, scratch)
      if (diff !== undefined) return parseParts(raw, diff)

      // The entire file list precedes the patch, including when we stop Git early.
      const entries = rawEntries(raw)
      const files = entries.map(e => e.path)

      const entry = file === undefined
        ? entries.find((e) => !e.blocked) ?? entries[0]
        : entries.find((e) => e.path === file)
      const empty: ChangeSet = {
        files, entries, singleFile: true, selectedFile: file ?? entry?.path, diff: '', diffFiles: [],
      }
      if (!entry) return empty
      // Literal pathspecs alone still include descendants after a file/directory swap.
      const single = await readPatch(work, [
        ...args, ':(top,literal)' + entry.path, ':(exclude,top,literal)' + entry.path + '/',
      ], scratch)
      if (single.diff === undefined) {
        entry.blocked = oversized
        return { ...empty, fileBlocked: oversized }
      }
      const latest = parseParts(single.raw, single.diff)
      const position = entries.indexOf(entry)
      if (!latest.files.length) {
        entries.splice(position, 1)
        files.splice(position, 1)
        return empty
      }
      const current = latest.entries?.[0]
      if (latest.files.length !== 1 || current?.path !== entry.path)
        return { ...empty, fileBlocked: unavailable }
      entries[position] = current
      if (latest.blocked) return { ...empty, fileBlocked: latest.blocked }
      return { ...empty, diff: latest.diff, diffFiles: [entry.path] }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
