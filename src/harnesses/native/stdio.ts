import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Member } from '../../app/public.ts'
import type { Job } from '../../app/ports.ts'

// Frames are interpreted only by the driver receiving them. Never forward raw
// messages (including credentials, tool traces or reasoning) to the renderer.
export type Frame = Record<string, any>
export interface Wire {
  cwd: string
  stamp?: string
  send(frame: Frame): void
  ready(): void
  finish(text: string): void
  fail(reason: string): void
}
export type Protocol = (
  wire: Wire,
  member: Member,
  job?: Job,
) => {
  receive(frame: Frame): void
  cancel(): void
}

// ACP and App Server issue one client request at a time. Server requests and
// notifications are independent. Consume each reply once, before advancing.
export function requests(send: Wire['send']) {
  let pending: number | undefined
  return {
    request(id: number, method: string, params: object) {
      pending = id
      send({ id, method, params })
    },
    received(id: number) {
      if (pending === undefined || id !== pending) return false
      pending = undefined
      return true
    },
  }
}

function environment(member: Member) {
  const { PATH, HOME, USER, LOGNAME, LANG, TMPDIR, SystemRoot } = process.env
  const env: NodeJS.ProcessEnv = { PATH, HOME, USER, LOGNAME, LANG, TMPDIR, SystemRoot }
  if (member.home) {
    const key =
      member.driver === 'codex' ? 'CODEX_HOME' : member.driver === 'pi' ? 'PI_CODING_AGENT_DIR' : 'HOME'
    env[key] = member.home
  }
  if (member.driver === 'acp') {
    env.OPENCODE_DISABLE_AUTOUPDATE = 'true'
    env.OPENCODE_DISABLE_MODELS_FETCH = 'true'
    env.OPENCODE_DISABLE_PROJECT_CONFIG = 'true'
  }
  return env
}

export async function exchange(
  command: string,
  args: string[],
  protocol: Protocol,
  member: Member,
  job?: Job,
  signal?: AbortSignal,
  stamp?: string,
) {
  signal?.throwIfAborted()
  const scratch = job?.cwd ? undefined : await mkdtemp(join(tmpdir(), 'miwi-probe-'))
  const cwd = job?.cwd || scratch!
  try {
    signal?.throwIfAborted()
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd,
        env: environment(member),
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      if (child.pid) job?.onNative?.({ pid: child.pid })
      let result: string | undefined
      let failure: Error | undefined
      let deadline = setTimeout(() => wire.fail('连接超时，请在终端检查安装和登录状态'), 30000)
      const done = () => result !== undefined || !!failure
      const stop = (answer?: string, error?: Error) => {
        if (done()) return
        result = answer
        failure = error
        clearTimeout(deadline)
        child.stdin.end()
        // Let the process flush its session and acknowledge cancellation.
        deadline = setTimeout(() => child.kill('SIGKILL'), 2000)
      }
      const wire: Wire = {
        cwd,
        stamp,
        send(frame) {
          if (!done()) child.stdin.write(JSON.stringify(frame) + '\n')
        },
        ready() {
          clearTimeout(deadline)
        },
        finish(text) {
          if (text?.trim()) stop(text)
          else wire.fail('没有收到可显示的回复')
        },
        fail(message) {
          stop(undefined, new Error(message))
        },
      }
      const peer = protocol(wire, member, job)
      function cancel() {
        peer.cancel()
        stop(undefined, new Error('已取消'))
      }
      signal?.addEventListener('abort', cancel, { once: true })
      child.on('error', () => wire.fail('启动失败，请检查程序路径和执行权限'))
      child.stdin.on('error', () => wire.fail('无法向本地程序发送消息'))
      child.on('close', (code) => {
        signal?.removeEventListener('abort', cancel)
        clearTimeout(deadline)
        if (failure) reject(failure)
        else if (result !== undefined) resolve(result)
        else reject(new Error('本地程序未返回终态就退出，请核对运行情况（' + code + '）'))
      })
      // JSONL splits on LF only. U+2028/U+2029 in a model answer are not separators.
      let pending = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (text: string) => {
        const frames = (pending + text).split('\n')
        pending = frames.pop()!
        for (const line of frames) {
          if (done()) break
          if (!line.trim()) continue
          try {
            peer.receive(JSON.parse(line))
          } catch {
            wire.fail('收到不兼容的协议消息，请检查程序版本和启动参数')
          }
        }
      })
    })
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true })
  }
}
