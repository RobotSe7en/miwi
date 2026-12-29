import type { Job } from '../../app/ports.ts'

function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

// Codex reports a subset of the last request's input. ACP servers report
// raw turn counters and can account for cached reads separately from input.
export function reportUsage(
  job: Job | undefined,
  scope: 'last' | 'turn',
  input: unknown,
  cached: unknown,
  turn?: { totalTokens?: unknown; outputTokens?: unknown; cachedWriteTokens?: unknown },
) {
  if (!count(input) || !count(cached) || (scope === 'last' && cached > input)) return
  // agy counts reads separately. Check the complete accounting before
  // publishing a denominator. Thought tokens are already included in output.
  if (turn) {
    const { totalTokens, outputTokens, cachedWriteTokens = 0 } = turn
    if (count(totalTokens) && count(outputTokens) && count(cachedWriteTokens)) {
      const totalInput = totalTokens - outputTokens
      if (totalInput === input + cached + cachedWriteTokens)
        return job?.onUsage?.({ scope, input, cached, totalInput })
    }
  }
  job?.onUsage?.({ scope, input, cached })
}
