import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Entry, Member } from '../app/public.ts'
import type { NativeFact, Workspaces } from '../app/ports.ts'
import { inspectNative } from './capabilities.ts'

// Explicit desktop confirmation only. Retain counts and exit status, never names, stdout or stderr.
export async function verifyNode(cwd: string): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'rr-tests-'))
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn('node', ['--test', '--test-reporter=tap'], {
        cwd,
        env: { PATH: process.env.PATH, HOME: home, LANG: process.env.LANG, TMPDIR: home },
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 120000,
      })
      const counts: Record<string, number> = {}
      createInterface({ input: child.stdout }).on('line', (line) => {
        const match = /^# (pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line)
        if (match) counts[match[1]!] = Number(match[2])
      })
      child.on('error', () => reject(Error('无法启动 Node 测试，请确认已安装 Node.js')))
      child.on('close', (code, signal) => {
        if (signal) return resolve('node --test 已中断，未确认结果')
        const result =
          counts.pass === undefined
            ? '未获得测试统计'
            : '通过 ' +
              counts.pass +
              '，失败 ' +
              (counts.fail ?? 0) +
              '，跳过 ' +
              (counts.skipped ?? 0) +
              '，取消 ' +
              (counts.cancelled ?? 0) +
              '，待办 ' +
              (counts.todo ?? 0)
        resolve('node --test · ' + result + '（退出码 ' + code + '）')
      })
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

type ChangeReader = Pick<Workspaces, 'currentDiff' | 'diff'>

export async function checkFiles(entry: Entry, git: ChangeReader) {
  if (!entry.project) return
  if (entry.inPlace || !entry.worktree) return git.currentDiff?.(entry.project)
  return git.diff(entry.worktree, entry.project.head)
}

export async function evidence(entry: Entry, member: Member, fact: NativeFact, git: ChangeReader) {
  if (entry.external) {
    // The user has confirmed the external session stopped. A moved or removed
    // worktree must not keep the whole project reserved indefinitely.
    const changes = await checkFiles(entry, git).catch(() => undefined)
    const recovery = changes
      ? '已重新检查工作区。以下结果由用户从官方应用带回。'
      : '未能核对工作区，请手动检查分支和文件。仅保留用户带回的说明。'
    return { changes, recovery }
  }
  const native = await inspectNative(member, fact)
  let alive = false
  if (fact.pid) {
    try {
      process.kill(fact.pid, 0)
      alive = true
    } catch {
      /* no matching process */
    }
  }
  const processInfo = !fact.pid
    ? '没有进程记录。'
    : alive
      ? '进程号仍存在，请确认是否仍在执行。'
      : '原进程已退出。'
  const changes =
    entry.worktree || entry.inPlace ? await checkFiles(entry, git).catch(() => undefined) : undefined
  const files = changes
    ? '对比结果包含 ' + changes.files.length + ' 个文件。'
    : '没有可确认的工作区证据。'
  return {
    active: native.active || alive,
    finished: native.completed && !!changes,
    recovery: native.summary + processInfo + files,
    changes,
    tests: fact.tests,
  }
}
