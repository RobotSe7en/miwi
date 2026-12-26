import { build } from 'esbuild'
import { rm } from 'node:fs/promises'

await rm('dist', { recursive: true, force: true })
await build({
  entryPoints: [
    'src/desktop/main.ts',
    'src/desktop/preload.ts',
    'src/host/main.ts',
    'src/host/tools.ts',
  ],
  outbase: 'src',
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  platform: 'node',
  target: 'node24',
  bundle: true,
  external: ['electron', '@anthropic-ai/claude-agent-sdk/*', '@microsoft/copilot-sdk'],
})
