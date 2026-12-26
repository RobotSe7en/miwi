import type { Frame } from './stdio.ts'

// Only completed native test-runner commands count. Never treat model prose,
// stdout copied into chat, or an arbitrary shell pipeline as test evidence.
export class TestCommands {
  private seen = new Set<string>()
  private passed = 0
  private failed = 0
  private lastCounts = ''
  record(item: Frame) {
    if (
      item.type !== 'commandExecution' ||
      !item.id ||
      this.seen.has(item.id) ||
      !Number.isInteger(item.exitCode)
    )
      return
    const command = String(item.command)
      .trim()
      .replace(/^(?:\S*\/)?(?:ba|z)?sh -\w*c (['"])(.*)\1$/, '$2')
    if (
      /[;&|\n]/.test(command) ||
      !/^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|node --test|(?:python3? -m )?pytest|(?:go|cargo) test|(?:npx )?(?:vitest|jest))(?:\s|$)/.test(
        command,
      )
    )
      return
    this.seen.add(item.id)
    if (item.exitCode === 0 && item.status === 'completed') this.passed++
    else this.failed++
    const log = String(item.aggregatedOutput ?? '').replace(/\x1b\[[0-9;]*m/g, '')
    const ok = log.match(/^(?:#|ℹ) pass (\d+)\s*$/m)?.[1]
    const bad = log.match(/^(?:#|ℹ) fail (\d+)\s*$/m)?.[1]
    this.lastCounts = ok && bad ? '。最近一次报告 ' + ok + ' 项通过、' + bad + ' 项失败' : ''
    return '测试命令 ' + this.passed + ' 次成功、' + this.failed + ' 次失败' + this.lastCounts
  }
}
