import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Member } from '../app/public.ts'
import type { Harness, NativeFact } from '../app/ports.ts'
import { NativeHarness } from '../harnesses/native/index.ts'
import { codexProfile, codexTurn } from '../harnesses/native/inspection.ts'

export interface Capability {
  summary: string
  detail: string
  identity: string
  available: boolean
  writable: boolean
  coordinate: boolean
}

// Compare local installation and configuration *metadata*. No config file
// contents, credentials, full URLs or CLI arguments enter the receipt.
async function stamp(member: Member) {
  const home = member.home || homedir()
  const files: string[] = []
  if (member.executable) files.push(member.executable)
  const base = member.home || ''
  switch (member.driver) {
    case 'codex':
      files.push(join(base || join(home, '.codex'), 'config.toml'))
      break
    case 'pi': {
      const agent = base || join(home, '.pi', 'agent')
      files.push(join(agent, 'settings.json'), join(agent, 'models.json'))
      break
    }
    case 'acp':
      files.push(
        join(home, '.config/opencode/opencode.json'),
        join(home, '.config/opencode/opencode.jsonc'),
      )
      break
    case 'copilot':
      files.push(join(base || join(home, '.copilot'), 'config.json'))
      break
    case 'claude':
      files.push(join(base || join(home, '.claude'), 'settings.json'))
      break
  }
  const metadata = await Promise.all(
    files.map(async (file) => {
      const item = await stat(file).catch(() => undefined)
      return item ? [item.dev, item.ino, item.size, item.mtimeMs].join(':') : '-'
    }),
  )
  const gateway = member.driver === 'claude' && process.env.ANTHROPIC_BASE_URL
  if (gateway) metadata.push(new URL(gateway).origin)
  return [member.driver, member.model || '', ...metadata].join('|')
}

export async function inspectMember(member: Member, harness: Harness): Promise<Capability> {
  const off = (summary: string, detail: string): Capability => ({
    summary,
    detail,
    identity: '',
    available: false,
    writable: false,
    coordinate: false,
  })
  if (member.archived) return off('已停用', '请选择其他成员。')
  if (!member.driver)
    return {
      summary: '本机模拟',
      detail: '不会调用模型或改动项目。',
      identity: 'demo',
      available: true,
      writable: member.canWrite,
      coordinate: false,
    }
  try {
    const fingerprint = await stamp(member)
    if (member.driver === 'codex') return await codexProfile(member, fingerprint)
    const summary =
      harness instanceof NativeHarness ? await harness.probe(fingerprint) : await harness.probe?.()
    if (!summary) return off('未验证', '该程序没有返回连接信息。')
    if (member.driver === 'pi' && summary.endsWith('未配置模型'))
      return off(summary, '请在 Pi 中指定本机可用的模型。')
    if (member.driver === 'claude' && !process.env.ANTHROPIC_API_KEY)
      return off(summary, '需要在启动环境配置 ANTHROPIC_API_KEY。')
    const detail = {
      acp: '仅交接选取的文本，拒绝 ACP 权限申请。账号、工具隔离与 MCP 支持取决于外部程序，未独立验证。',
      pi: '已关闭内置工具与扩展，仅交接文本。账号需在 Pi 中确认。',
      local: '本机端点已确认安装该模型，未发起模型推理。',
      claude: '仅传选取文本，禁用内置工具。密钥是否可用需实际调用确认。',
      copilot: '已查询官方 CLI 登录状态，仅传选取文本。请在官方程序核对账号。',
    }[member.driver]
    // OpenCode can add a schema declaration on its first launch, even for an
    // empty session. Bind to the resulting metadata, not the pre-launch size.
    const stable = member.driver === 'acp' ? await stamp(member) : fingerprint
    return {
      summary,
      detail,
      identity: stable + '|' + summary,
      available: true,
      writable: member.canWrite,
      coordinate:
        ['acp', 'claude', 'copilot'].includes(member.driver) ||
        (member.driver === 'local' && summary.endsWith(' · 支持工具')),
    }
  } catch (error) {
    return off('检测失败', error instanceof Error ? error.message : '请检查程序版本和账号。')
  }
}

export async function inspectNative(
  member: Member,
  fact: NativeFact,
): Promise<{ summary: string; active?: boolean; finished?: boolean; completed?: boolean }> {
  if (fact.state === 'unconfirmed')
    return { summary: '原生工具或子任务缺少最终状态，请在原程序中核对。' }
  if (member.driver === 'codex' && member.executable && fact.sessionId && fact.turnId) {
    const state = await codexTurn(member, fact.sessionId, fact.turnId).catch(() => 'unknown')
    if (state === 'inProgress') return { summary: 'Codex 原生回合仍在进行。', active: true }
    if (['completed', 'interrupted', 'failed'].includes(state))
      return {
        summary:
          'Codex 原生回合' +
          (state === 'completed' ? '已完成' : state === 'failed' ? '失败' : '已中断') +
          '。',
        active: false,
        finished: true,
        completed: state === 'completed',
      }
  }
  return { summary: '没有可核实的原生回合状态，请检查程序和工作区。' }
}
