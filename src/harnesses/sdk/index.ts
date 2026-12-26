import { execFile } from 'node:child_process'
import { tmpdir } from 'node:os'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import type { Harness, Job } from '../../app/ports.ts'
import type { Member } from '../../app/public.ts'
import { claude } from './claude.ts'
import { copilot } from './copilot.ts'

export class SdkHarness implements Harness {
  constructor(private readonly member: Member) {}

  probe() {
    return this.request()
  }

  run(job: Job, signal: AbortSignal) {
    return this.request(job, signal)
  }

  private async request(job?: Job, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const { driver, executable, model, home } = this.member
    if (!executable || !isAbsolute(executable)) throw new Error('请选择官方程序的绝对路径')
    if (job && !job.cwd) throw new Error('需要独立工作目录')
    const { PATH, HOME, LANG, TMPDIR, USER } = process.env
    const env = { PATH, HOME, LANG, TMPDIR, USER }
    if (driver === 'copilot')
      return copilot(executable, home, model, env, job, signal).catch(() => {
        throw Error('Copilot 连接或请求失败，请检查程序路径、官方 CLI 登录和模型设置')
      })
    if (driver !== 'claude') throw new Error('不支持该 SDK')
    if (!job) {
      const { stdout } = await promisify(execFile)(executable, ['--version'], {
        env: { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
        cwd: tmpdir(),
        timeout: 12000,
      }).catch(() => {
        throw Error('无法查询 Claude Code 版本，请检查程序路径')
      })
      const version = stdout.match(/\b\d+\.\d+\.\d+\b/)?.[0]
      return (
        'Claude Code ' +
        (version || '版本未知') +
        (process.env.ANTHROPIC_API_KEY
          ? ' · 已配置 API Key，未发起推理'
          : ' · 请在启动环境配置 ANTHROPIC_API_KEY')
      )
    }
    if (!process.env.ANTHROPIC_API_KEY)
      throw new Error('Claude Agent SDK 需要在启动环境配置 ANTHROPIC_API_KEY')
    return claude(executable, home, model, env, job, signal!).catch(() => {
      throw Error('Claude 请求失败，请检查模型、API 地址和账户设置')
    })
  }
}
