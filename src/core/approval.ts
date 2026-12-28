import type { Driver, Entry, Member } from './model.ts'

export interface ApprovalOption {
  id: string
  label: string
}

export type ApprovalProvider = Driver | 'agy' | 'grok'

// An arbitrary ACP server can advertise a mode named "turbo". Only the
// Antigravity CLI supports the corresponding process flag. Display names
// and editable role names must never select the executable's policy.
export function approvalProvider(
  member: Pick<Member, 'driver' | 'executable' | 'args'>,
): ApprovalProvider {
  if (
    member.driver === 'acp' &&
    member.args?.[0] === 'acp' &&
    /(?:^|[\\/])agy(?:\.exe)?$/i.test(member.executable ?? '')
  )
    return 'agy'
  if (member.driver === 'acp' && /(?:^|[\\/])grok(?:\.exe)?$/i.test(member.executable ?? '')) {
    const args = member.args ?? []
    const offset = args[0] === '--no-auto-update' ? 1 : 0
    if (args.length === offset + 2 && args[offset] === 'agent' && args[offset + 1] === 'stdio')
      return 'grok'
  }
  return member.driver
}

const labels = {
  codex: {
    user: '请求批准',
    auto_review: '帮我批准',
    full_access: '完全访问',
  },
  agy: {
    default: 'Request Review',
    auto: 'Auto',
    turbo: 'Turbo',
  },
  grok: {
    default: 'Ask',
    auto: 'Auto',
    bypassPermissions: 'Always-approve',
  },
  claude: {
    default: '默认',
    acceptEdits: '接受编辑',
    plan: '规划模式',
    auto: '自动模式',
    dontAsk: '不询问',
    bypassPermissions: '跳过权限检查',
  },
  copilot: {
    manual: '手动审批',
    assisted: '辅助审批',
    'allow-all': '全部允许',
  },
}

// These are the initial presets for roles in wim. Always pass the same
// concrete choice to a resumed session that we show in the composer.
export function defaultApproval(provider: ApprovalProvider) {
  switch (provider) {
    case 'codex':
      return 'auto_review'
    case 'agy':
      return 'auto'
    case 'grok':
    case 'claude':
      return 'default'
    case 'copilot':
      return 'manual'
  }
}

export function roleApproval(member: Member) {
  return member.persona?.approval || defaultApproval(approvalProvider(member))
}

export function staticApprovals(provider: ApprovalProvider): ApprovalOption[] | undefined {
  if (provider === 'acp' || provider === 'pi' || provider === 'local') return
  return Object.entries(labels[provider]).map(([id, label]) => ({ id, label }))
}

export function validApproval<D extends ApprovalProvider>(
  provider: D,
  value: unknown,
): value is D extends keyof typeof labels ? keyof (typeof labels)[D] : string
export function validApproval(provider: ApprovalProvider, value: unknown): boolean {
  if (typeof value !== 'string') return false
  if (provider === 'acp') return /^(?!-)[a-zA-Z0-9_.-]{1,32}$/.test(value)
  if (provider !== 'local' && provider !== 'pi') return Object.hasOwn(labels[provider], value)
  return false
}

export function checkApproval(provider: ApprovalProvider, approval?: string) {
  if (!approval || validApproval(provider, approval)) return
  if (provider === 'pi' || provider === 'local') throw Error('此程序未提供审批方式')
  throw Error('此程序不支持所选审批方式')
}

export function approvalLabel(provider: ApprovalProvider, value?: string, name?: string) {
  value ||= defaultApproval(provider)
  if (!value) return '执行权限'
  if (provider !== 'acp' && provider !== 'pi' && provider !== 'local') {
    const known: Record<string, string> = labels[provider]
    if (Object.hasOwn(known, value)) return known[value]!
  }
  return name || value
}

export function expandedAccess(provider: ApprovalProvider, mode?: string) {
  if (!mode) return false
  switch (provider) {
    case 'agy':
      return mode === 'turbo'
    case 'codex':
      return mode === 'full_access'
    case 'grok':
    case 'claude':
      return mode === 'bypassPermissions'
    case 'copilot':
      return mode === 'allow-all'
    case 'acp':
      return [
        'bypasspermissions',
        'allowall',
        'alwaysapprove',
        'fullaccess',
        'dangerfullaccess',
        'turbo',
        'yolo',
      ].includes(mode.toLowerCase().replace(/[-_]/g, ''))
    default:
      return false
  }
}

// Only the same role in the same room can carry its own choice back from
// a handoff. Delegated work never borrows the sender's elevated access.
function messageChoices(entry: Entry, entries: Entry[]) {
  if (entry.post) return entry.post.approvals
  const root = entry.cooperation?.rootId ?? entry.relay?.rootId
  if (root)
    return entries.find(
      (row) => row.id === root && row.roomId === entry.roomId && row.memberId === entry.memberId,
    )?.post?.approvals
}

export function messageApproval(entry: Entry, member: Member, entries: Entry[]) {
  const override = messageChoices(entry, entries)?.find((c) => c.memberId === member.id)
  if (override && override.version !== (member.persona?.version ?? 0))
    throw Error('角色已变更，请重新选择审批方式')
  return override?.approval ?? roleApproval(member)
}

// A retry can outlive the window that granted elevated access. An independent
// answer replays only one recipient. A discussion can wake other participants.
export function retryAccess(entry: Entry, members: Member[], entries: Entry[]) {
  if (entry.status !== 'failed' && entry.status !== 'stopped') return []
  const group = entry.post?.panel && entry.role !== 'individual'
  return (
    messageChoices(entry, entries)?.flatMap(({ memberId, approval }) => {
      if (!group && entry.memberId !== memberId) return []
      const member = members.find((m) => m.id === memberId)
      if (!member) return []
      const provider = approvalProvider(member)
      return expandedAccess(provider, approval)
        ? [member.name + ' · ' + approvalLabel(provider, approval)]
        : []
    }) ?? []
  )
}
