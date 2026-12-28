import type { CheckCounts } from '../../app/public.ts'

export type Runner = 'node' | 'vitest' | 'pytest' | 'script'

export function testRunner(program: string, args: string[]): Runner | undefined {
  if (program === 'node' && args[0] === '--test') return 'node'
  if (
    program === 'pytest' ||
    (/^python3?$/.test(program) && args[0] === '-m' && args[1] === 'pytest')
  )
    return 'pytest'
  if (program === 'vitest') return 'vitest'
  if (!/^(pnpm|npm|yarn|bun|npx)$/.test(program)) return
  const verb = args[0] === 'exec' || args[0] === 'run' ? args[1] : args[0]
  if (verb === 'vitest') return 'vitest'
  if (verb === 'test') return 'script'
}

const limit = 32768
function tail(output: unknown) {
  if (typeof output === 'string') return output.slice(-limit)
  // Some SDKs split a single result into typed content blocks.
  if (!Array.isArray(output)) return ''
  const lines: string[] = []
  let length = 0
  for (let i = output.length - 1; i >= 0 && length < limit; i--) {
    const part = output[i]
    if (part?.type !== 'text' || typeof part.text !== 'string') continue
    const line = part.text.slice(length - limit)
    lines.push(line)
    length += line.length + 1
  }
  return lines.reverse().join('\n')
}

function classified(text: string, total?: number): CheckCounts | undefined {
  let passed = 0,
    failed = 0,
    count = 0
  const seen = new Set<string>()
  for (const item of text.split(/\s*(?:,|\|)\s*/)) {
    const match = /^(\d{1,9}) (passed|failed|skipped|todo|deselected)$/.exec(item)
    if (!match || seen.has(match[2]!)) return
    seen.add(match[2]!)
    const n = Number(match[1])
    if (match[2] === 'passed') passed = n
    if (match[2] === 'failed') failed = n
    count += n
  }
  if (total !== undefined && total !== count) return
  if (passed || failed) return { passed, failed }
}

// Only pair adjacent totals from the same report. A targeted run followed by
// the full suite is two observations, not a sum. No raw output leaves here.
export function reportedTests(output: unknown, runners: Set<Runner>) {
  const lines = tail(output)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
  const results: CheckCounts[] = []
  const node = runners.has('node') || runners.has('script')
  const vitest = runners.has('vitest') || runners.has('script')
  const pytest = runners.has('pytest')
  for (const [i, line] of lines.entries()) {
    if (node) {
      const ok = /^(#|ℹ) pass (\d{1,9})\s*$/.exec(line)
      if (ok) {
        const bad = /^(#|ℹ) fail (\d{1,9})\s*$/.exec(lines[i + 1] ?? '')
        if (bad && bad[1] === ok[1]) results.push({ passed: Number(ok[2]), failed: Number(bad[2]) })
        continue
      }
    }
    if (vitest) {
      const stats = /^\s*Tests\s+(\d[^()]{1,160}) \((\d{1,9})\)\s*$/.exec(line)
      const counts = stats && classified(stats[1]!, Number(stats[2]))
      if (counts) results.push(counts)
    }
    if (pytest) {
      const stats = /^[= ]*(\d[^=]{1,160}) in \d+(?:\.\d+)?s[= ]*$/.exec(line)
      const counts = stats && classified(stats[1]!)
      if (counts) results.push(counts)
    }
  }
  return results
}
