import {
  defaultAgentPresets,
  providerConnections,
  providerKey,
  type AgentPreset,
  type Member,
} from '../app/public'

export type ProviderGroup = { preset: AgentPreset; connections: Member[][] }

export function providerGroups(members: Member[], catalog: AgentPreset[]): ProviderGroup[] {
  const groups = defaultAgentPresets.map((item) => ({
    preset: catalog.find((p) => p.key === item.key) ?? item,
    connections: [] as Member[][],
  }))
  for (const linked of providerConnections(members)) {
    const member = linked[0]!
    const key = providerKey(member)
    groups.find((g) => g.preset.key === key)!.connections.push(linked)
  }
  return groups.sort((a, b) => Number(!!b.connections.length) - Number(!!a.connections.length))
}

export function connectionLabel(source: Member) {
  const name = source.persona?.originalName || source.name
  return !source.home && name === source.description && source.driver !== 'local'
    ? '默认账号'
    : name
}

export function providerProfile(driver: Member['driver']) {
  return {
    codex: 'CODEX_HOME',
    pi: 'PI_CODING_AGENT_DIR',
    acp: 'HOME',
    claude: 'CLAUDE_CONFIG_DIR',
    copilot: 'COPILOT_HOME',
    local: '',
  }[driver]
}
