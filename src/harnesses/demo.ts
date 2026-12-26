import { setTimeout as delay } from 'node:timers/promises'
import type { Harness, Job } from '../app/ports.ts'

// No shell, model requests or project files. Both roles are deterministic.
export class DemoHarness implements Harness {
  constructor(private readonly role: 'planner' | 'implementer') {}

  async run(job: Job, signal: AbortSignal) {
    const task = job.kind === 'task'
    await delay(task ? 5200 : 1100, undefined, { signal })
    const csv = /csv|表头/i.test(job.text)
    if (task) {
      return csv
        ? '模拟执行完成。建议核对筛选后的行数、中文表头和空结果。未修改文件或运行真实测试。'
        : '模拟执行完成。可以检查这次交接的内容，或重新起草任务。未修改文件或运行真实测试。'
    }
    if (this.role === 'implementer') {
      return '我只收到了你发给我的这条消息。当前是讨论模式，需要演示执行时，请新建任务并批准。'
    }
    return csv
      ? '建议导出时复用列表的筛选条件，保留中文表头。没有匹配行时只输出表头。验证时分别覆盖有结果、无结果和中文字段。'
      : '已收到这条讨论消息。可以先明确希望改变的行为和验收条件，再把消息转为任务。此处是本地模拟回复。'
  }
}
