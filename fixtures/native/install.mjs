import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

// The application only discovers executables in this disposable directory.
// No test uses a host account or changes an installed Agent.
export async function install(bin, name) {
  await mkdir(bin, { recursive: true })
  const bridge = process.env.WIM_APP
    ? resolve(
        dirname(process.env.WIM_APP),
        process.platform === 'darwin' ? '../Resources' : 'resources',
        'app/dist/host/tools.cjs',
      )
    : resolve('dist/host/tools.cjs')
  const args = name === 'codex' ? ['codex', 'auto'] : ['acp', 'team', bridge]
  const command = [process.execPath, resolve('fixtures/native/protocol.mjs'), ...args]
    .map((part) => "'" + part.replaceAll("'", "'\\''") + "'")
    .join(' ')
  await writeFile(join(bin, name), '#!/bin/sh\nexec ' + command + ' "$@"\n', { mode: 0o755 })
}
