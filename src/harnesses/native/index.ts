import type { Harness, Job } from '../../app/ports.ts'
import type { Member } from '../../app/public.ts'
import { exchange } from './stdio.ts'
import { codex } from './codex.ts'
import { codexArgs } from './inspection.ts'
import { acp, acpArgs } from './acp.ts'
import { pi } from './pi.ts'
import { acpReadOnly, protectedAcp } from './read-only.ts'
import { modelProtocol } from './models.ts'
import type { ModelCatalog } from '../../app/public.ts'

export class NativeHarness implements Harness {
  static readonly readOnlyDrivers: readonly Member['driver'][] =
    acpReadOnly ? ['codex', 'pi', 'acp'] : ['codex', 'pi']
  private readonly member: Member
  constructor(member: Member) {
    this.member = member
  }
  async models(): Promise<ModelCatalog> {
    const m = this.member
    let catalog: ModelCatalog = { models: [] }
    if (!m.executable || (m.driver !== 'codex' && m.driver !== 'acp')) return catalog
    const protocol = modelProtocol(m.driver, (result) => {
      catalog = result
    })
    await exchange(m.executable, m.driver === 'codex' ? codexArgs(m) : (m.args ?? []), protocol, m)
    return catalog
  }
  probe(signal?: AbortSignal) {
    return this.start(undefined, signal)
  }
  async run(job: Job, signal: AbortSignal) {
    if (!job.cwd) throw new Error('缺少工作目录')
    return this.start(job, signal)
  }
  private async start(job?: Job, signal?: AbortSignal) {
    const m = this.member
    const args = [...(m.args ?? [])]
    switch (m.driver) {
      case 'codex':
        return exchange(m.executable || 'codex', codexArgs(m), codex, m, job, signal)
      case 'acp': {
        if (!m.executable) throw new Error('请指定 ACP 程序')
        const params = acpArgs(m, job?.approval)
        const launch = job?.readOnly
          ? await protectedAcp(m.executable, params, job.cwd!)
          : { command: m.executable, args: params }
        return exchange(launch.command, launch.args, acp, m, job, signal)
      }
      case 'pi':
        args.push('--mode', 'rpc')
        if (!job)
          args.push(
            '--offline',
            '--no-extensions',
            '--no-tools',
            '--no-context-files',
            '--no-skills',
            '--no-mcp',
            '--no-prompt-templates',
            '--no-approve',
          )
        if (job?.readOnly) args.push('--no-extensions', '--no-mcp', '--tools', 'read,grep,find,ls')
        if (!job) args.push('--no-session')
        else if (job.sessionId) args.push('--session-id', job.sessionId)
        if (m.model) args.push('--model', m.model)
        return exchange(m.executable || 'pi', args, pi, m, job, signal)
      default:
        throw new Error('不支持该本地协议')
    }
  }
}
