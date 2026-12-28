import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { defaultAgentPresets, type AgentPreset } from '../../app/public.ts'

interface Locations {
  home?: string
  path?: string
  platform?: NodeJS.Platform
  search?: string
}

export async function discoverAgents({
  home = homedir(),
  path = process.env.PATH ?? '',
  platform = process.platform,
  search = process.env.WIM_AGENT_PATH,
}: Locations = {}): Promise<AgentPreset[]> {
  const dirs =
    search !== undefined
      ? search.split(delimiter)
      : [
          ...path.split(delimiter),
          ...[
            '.local/bin',
            '.opencode/bin',
            '.bun/bin',
            '.volta/bin',
            '.npm-global/bin',
            '.local/share/pnpm',
          ].map((dir) => join(home, dir)),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/usr/bin',
        ]
  // pnpm injects project-local node_modules/.bin into PATH. Never treat it as an installation.
  const roots = [
    ...new Set(dirs.filter((dir) => isAbsolute(dir) && !dir.split('/').includes('node_modules'))),
  ]
  return Promise.all(
    defaultAgentPresets.map(async (preset) => {
      if (preset.key === 'acp' || preset.key === 'local') return preset
      const paths = roots.map((dir) => join(dir, preset.key))
      if (search === undefined && platform === 'darwin' && preset.driver === 'codex') {
        for (const apps of ['/Applications', join(home, 'Applications')]) {
          paths.push(
            join(apps, 'Codex.app/Contents/Resources/codex'),
            join(
              apps,
              'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
            ),
          )
        }
      }
      for (const executable of paths) {
        try {
          if (!(await stat(executable)).isFile()) continue
          await access(executable, constants.X_OK)
          return { ...preset, executable }
        } catch {
          // Missing, broken or inaccessible. Try the next installation without running it.
        }
      }
      return preset
    }),
  )
}
