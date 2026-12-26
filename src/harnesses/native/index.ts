import type { Harness, Job } from '../../app/ports.ts'
import type { Member } from '../../app/public.ts'
import { exchange } from './stdio.ts'
import { codex } from './codex.ts'
import { codexArgs } from './inspection.ts'
import { acp } from './acp.ts'
import { pi } from './pi.ts'

export class NativeHarness implements Harness {
  private readonly member: Member
  constructor(member: Member) {
    this.member = member
  }
  probe(signal?: AbortSignal, stamp?: string) {
    return this.start(undefined, signal, stamp)
  }
  async run(job: Job, signal: AbortSignal) {
    if (!job.cwd) throw new Error('缺少独立工作目录')
    return this.start(job, signal)
  }
  private async start(job?: Job, signal?: AbortSignal, stamp?: string) {
    const m = this.member
    const args = [...(m.args ?? [])]
    switch (m.driver) {
      case 'codex':
        return exchange(m.executable || 'codex', codexArgs(m), codex, m, job, signal)
      case 'acp':
        if (!m.executable) throw new Error('请指定 ACP 程序')
        return exchange(m.executable, args, acp, m, job, signal, stamp)
      case 'pi':
        args.push(
          '--mode',
          'rpc',
          '--offline',
          '--no-extensions',
          '--no-tools',
          '--no-context-files',
          '--no-skills',
          '--no-mcp',
          '--no-prompt-templates',
          '--no-approve',
        )
        if (job?.kind !== 'chat') args.push('--no-session')
        else if (job.sessionId) args.push('--session-id', job.sessionId)
        if (m.model) args.push('--model', m.model)
        return exchange(m.executable || 'pi', args, pi, m, job, signal)
      default:
        throw new Error('不支持该本地协议')
    }
  }
}
