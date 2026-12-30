import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { Harness, Job } from '../../app/ports.ts'
import { staticApprovals, type Member, type ModelCatalog } from '../../app/public.ts'
import { claude, ClaudeSessionError } from './claude.ts'
import { copilot, CopilotSessionError } from './copilot.ts'

export class SdkHarness implements Harness {
  static readonly readOnlyDrivers = ['claude', 'copilot'] as const
  private readonly copilotProfile: { account?: string } = {}
  constructor(private readonly member: Member) {}

  probe(signal?: AbortSignal) {
    return this.request(undefined, signal)
  }
  async models(): Promise<ModelCatalog> {
    const efforts =
      this.member.driver === 'claude'
        ? ['low', 'medium', 'high', 'xhigh', 'max']
        : ['low', 'medium', 'high', 'xhigh']
    const approvals = staticApprovals(this.member.driver)
    return { models: [], efforts, ...(approvals && { approvals }) }
  }

  run(job: Job, signal: AbortSignal) {
    return this.request(job, signal)
  }

  private async request(job?: Job, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const { driver, executable, model, home } = this.member
    if (!executable || !isAbsolute(executable)) throw new Error('请选择官方程序的绝对路径')
    if (job && !job.cwd) throw new Error('缺少工作目录')
    const { PATH, HOME, LANG, TMPDIR, USER } = process.env
    const env = { PATH, HOME, LANG, TMPDIR, USER }
    if (driver === 'copilot') {
      return copilot(executable, home, model, env, this.copilotProfile, job, signal).catch(cause => {
        signal?.throwIfAborted()
        if (cause instanceof CopilotSessionError) throw cause
        throw Error('Copilot 连接或请求失败，请检查程序路径、CLI 登录账号和模型设置')
      })
    }
    if (driver !== 'claude') throw new Error('不支持该 SDK')
    if (!job) {
      const { stdout } = await promisify(execFile)(executable, ['--version'], {
        env: { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
        cwd: tmpdir(),
        signal,
        timeout: 12000,
      }).catch(() => {
        signal?.throwIfAborted()
        throw Error('无法查询 Claude Code 版本，请检查程序路径')
      })
      const version = stdout.match(/\b\d+\.\d+\.\d+\b/)?.[0]
      return (
        'Claude Code ' +
        (version || '版本未知') +
        (process.env.ANTHROPIC_API_KEY
          ? ' · 已配置 API Key，未向模型发送消息'
          : ' · 沿用 CLI 登录，未向模型发送消息')
      )
    }
    return claude(executable, home, model, env, job, signal!).catch((error) => {
      signal?.throwIfAborted()
      if (error instanceof ClaudeSessionError) throw error
      throw Error('Claude 请求失败，请检查模型、API 地址和账号设置')
    })
  }
}
