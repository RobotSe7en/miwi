import { spawn } from 'node:child_process'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Member } from '../../app/public.ts'
import type { Job, LiveSession } from '../../app/ports.ts'

// Frames are interpreted only by the driver receiving them. Never forward raw
// messages (including credentials, tool traces or reasoning) to the renderer.
export type Frame = Record<string, any>
type Attached = { sessionId: string; model?: string; lastTurnId?: string; nativeThinking?: boolean }
export interface Wire {
  attached?: Attached
  cwd: string
  send(frame: Frame): void
  ready(): void
  finish(text: string, session?: Attached): void
  fail(reason: string): void
}
export type Protocol = (
  wire: Wire,
  member: Member,
  job?: Job,
) => {
  receive(frame: Frame): void
  // If a turn is in flight, read only its terminal acknowledgement.
  cancel(): void | ((frame: Frame) => boolean)
}

// ACP and App Server issue one client request at a time. Server requests and
// notifications are independent. Consume each reply once, before advancing.
export function requests(send: Wire['send']) {
  let pending: number | string | undefined
  return {
    request(id: number | string, method: string, params: object | null) {
      pending = id
      send({ id, method, params })
    },
    received(id: number | string) {
      if (pending === undefined || id !== pending) return false
      pending = undefined
      return true
    },
  }
}

function environment(member: Member, probe: boolean) {
  const { PATH, HOME, USER, LOGNAME, LANG, TMPDIR, SystemRoot } = process.env
  const env: NodeJS.ProcessEnv = { PATH, HOME, USER, LOGNAME, LANG, TMPDIR, SystemRoot }
  if (member.home) {
    const key =
      member.driver === 'codex'
        ? 'CODEX_HOME'
        : member.driver === 'pi'
          ? 'PI_CODING_AGENT_DIR'
          : 'HOME'
    env[key] = member.home
  }
  if (member.driver === 'acp' && probe) {
    env.OPENCODE_DISABLE_AUTOUPDATE = 'true'
    env.OPENCODE_DISABLE_MODELS_FETCH = 'true'
    env.OPENCODE_DISABLE_PROJECT_CONFIG = 'true'
  }
  return env
}

interface Exchange {
  receive(message: Frame): void
  fail(reason: string): void
  exited(code: number | null): void
}

// The transport owns the process. The protocol, deadlines, permissions,
// output buffers and cancellation listener belong to one turn only.
class Connection {
  private readonly child
  private current?: Exchange
  private generation = 0
  private closing = false
  private kill?: ReturnType<typeof setTimeout>
  private partial = ''

  constructor(
    command: string,
    args: string[],
    private cwd: string,
    private protocol: Protocol,
    private member: Member,
    probe: boolean,
  ) {
    const child = (this.child = spawn(command, args, {
      cwd,
      env: environment(member, probe),
      stdio: ['pipe', 'pipe', 'ignore'],
    }))
    child.on('error', () => this.fail('启动失败，请检查程序路径和执行权限'))
    child.stdin.on('error', () => this.fail('无法向本地程序发送消息'))
    child.on('close', (code) => {
      this.closing = true
      clearTimeout(this.kill)
      this.current?.exited(code)
      this.current = undefined
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text: string) => this.read(text))
  }

  private fail(reason: string) {
    if (this.current) this.current.fail(reason)
    else this.close()
  }

  private read(text: string) {
    // Split on LF only. U+2028/U+2029 in a model answer are not separators.
    const frames = (this.partial + text).split('\n')
    this.partial = frames.pop()!
    for (const line of frames) {
      if (this.closing) break
      if (!line.trim()) continue
      try {
        const frame = JSON.parse(line)
        if (this.current) this.current.receive(frame)
        else if (
          frame.method &&
          (frame.id != null ||
            [
              'account/updated',
              'thread/closed',
              'thread/archived',
              'turn/started',
              'session/closed',
            ].includes(frame.method) ||
            (frame.method === 'session/update' &&
              ['config_option_update', 'current_mode_update'].includes(
                frame.params?.update?.sessionUpdate,
              )))
        )
          this.close()
      } catch {
        this.fail('收到不兼容的协议消息，请检查程序版本和启动参数')
      }
    }
  }

  private close() {
    if (this.closing) return
    this.closing = true
    this.child.stdin.end()
    this.kill = setTimeout(() => this.child.kill('SIGKILL'), 2000)
    this.kill.unref()
  }

  private reference(keepAlive: boolean) {
    const action = keepAlive ? 'ref' : 'unref'
    this.child[action]()
    for (const pipe of [this.child.stdin, this.child.stdout])
      if (pipe instanceof Socket) pipe[action]()
  }

  private park(attached: Attached, { approval, effort, mcp, readOnly }: Job): LiveSession {
    this.reference(false)
    const channel = this
    const generation = this.generation
    return {
      sessionId: attached.sessionId,
      get available() {
        const { child } = channel
        return (
          generation === channel.generation &&
          !channel.closing &&
          !channel.current &&
          child.exitCode === null &&
          child.signalCode === null &&
          child.stdin.writable
        )
      },
      close() {
        if (generation === channel.generation && !channel.current) channel.close()
      },
      async append(job, signal) {
        if (!this.available) throw Error('原生会话连接已关闭')
        if (
          signal.aborted ||
          job.memberId !== channel.member.id ||
          job.sessionId !== attached.sessionId ||
          job.cwd !== channel.cwd ||
          !!readOnly !== !!job.readOnly ||
          approval !== job.approval ||
          effort !== job.effort ||
          job.mcp !== mcp
        ) {
          this.close()
          signal.throwIfAborted()
          throw Error('会话配置已变更，未发送消息')
        }
        channel.reference(true)
        return channel.run(job, signal, attached)
      },
    }
  }

  run(job?: Job, signal?: AbortSignal, attached?: Attached) {
    // Different request IDs on the same connection prevent late acknowledgements
    // from a previous prompt from completing the next one.
    const offset = this.generation++ * 100
    const child = this.child
    return new Promise<string>((resolve, reject) => {
      let result: string | undefined
      let failure: Error | undefined
      let settled = false
      let deadline = setTimeout(() => wire.fail('连接超时，请在终端检查安装和登录状态'), 30000)
      const detach = () => {
        clearTimeout(deadline)
        signal?.removeEventListener('abort', cancel)
        this.current = undefined
      }
      const wire: Wire = {
        cwd: this.cwd,
        attached,
        send(frame) {
          if (settled) return
          if (offset && frame.method && typeof frame.id === 'number')
            frame = { ...frame, id: frame.id + offset }
          // Some clients split on Unicode line separators as well as LF.
          const line = JSON.stringify(frame).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
          child.stdin.write(line + '\n')
        },
        ready() {
          clearTimeout(deadline)
        },
        finish: (text, session) => {
          if (settled) return
          if (!text?.trim() && !job?.tools?.waiting) return wire.fail('没有收到可显示的回复')
          settled = true
          result = text
          clearTimeout(deadline)
          if (session && job?.onIdle && !signal?.aborted) {
            detach()
            try {
              job.onIdle(this.park(session, job))
              resolve(text)
            } catch (error) {
              this.close()
              reject(error)
            }
          } else this.close()
        },
        fail: (message) => {
          if (settled) return
          settled = true
          failure = new Error(message)
          clearTimeout(deadline)
          this.close()
        },
      }
      let peer: ReturnType<Protocol>
      let confirmation: ReturnType<typeof peer.cancel>
      const cancelled = () => wire.fail('已取消')
      function cancel() {
        if (settled) return
        confirmation = peer.cancel()
        if (!confirmation) return cancelled()
        clearTimeout(deadline)
        deadline = setTimeout(cancelled, 2500)
      }
      this.current = {
        receive(frame) {
          if (settled) return
          if (offset && !frame.method && typeof frame.id === 'number') {
            if (frame.id < offset) return
            frame.id -= offset
          }
          if (!confirmation) peer.receive(frame)
          else if (confirmation(frame)) cancelled()
        },
        fail: wire.fail,
        exited(code) {
          settled = true
          detach()
          if (failure) reject(failure)
          else if (result !== undefined) resolve(result)
          else reject(new Error('本地程序未返回终态就退出，请核对运行情况（' + code + '）'))
        },
      }
      try {
        if (child.pid) job?.onNative?.({ pid: child.pid })
        peer = this.protocol(wire, this.member, job)
        if (!settled) signal?.addEventListener('abort', cancel, { once: true })
      } catch (error) {
        wire.fail(error instanceof Error ? error.message : '本地会话无法启动')
      }
    })
  }
}

export async function exchange(
  command: string,
  args: string[],
  protocol: Protocol,
  member: Member,
  job?: Job,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const scratch = job?.cwd ? undefined : await mkdtemp(join(tmpdir(), 'wim-probe-'))
  const cwd = job?.cwd || scratch!
  try {
    signal?.throwIfAborted()
    return await new Connection(command, args, cwd, protocol, member, !job).run(job, signal)
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true })
  }
}
