import { spawnSync } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'

type Launch = { command: string; args: string[] }

// ACP has no portable read-only workspace mode. Protect the project at
// process launch, including tools started by the agent. Keep login, caches
// and the wim communication channel outside the project usable.
function protection(root: string): Launch | undefined {
  if (process.platform === 'darwin') {
    return {
      command: '/usr/bin/sandbox-exec',
      args: [
        '-D', 'WIM_ROOT=' + root,
        '-p', '(version 1)(allow default)(deny file-write* (subpath (param "WIM_ROOT")))',
      ],
    }
  }
  if (process.platform === 'linux') {
    return {
      command: '/usr/bin/bwrap',
      args: [
        '--die-with-parent', '--dev-bind', '/', '/', '--ro-bind', root, root, '--chdir', root, '--',
      ],
    }
  }
}

// An installed bwrap can still be unusable on a host without user namespaces.
// Probe before scheduling. Never retry a protected launch without its guard.
function available() {
  const guard = protection(tmpdir())
  return !!guard && spawnSync(guard.command, [...guard.args, '/usr/bin/true'], {
    stdio: 'ignore', timeout: 1500,
  }).status === 0
}

export const acpReadOnly = available()

export async function protectedAcp(command: string, args: string[], cwd: string): Promise<Launch> {
  const guard = protection(await realpath(cwd))
  if (!guard || !acpReadOnly) throw Error('无法为 ACP 启用只读工作区')
  return { command: guard.command, args: [...guard.args, command, ...args] }
}
