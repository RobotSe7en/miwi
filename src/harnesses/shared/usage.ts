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
) {
  if (!count(input) || !count(cached) || (scope === 'last' && cached > input)) return
  job?.onUsage?.({ scope, input, cached })
}
