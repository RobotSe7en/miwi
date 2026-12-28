import type { Member } from '../app/public.ts'
import type { NativeFact } from '../app/ports.ts'
import { codexTurn } from '../harnesses/native/inspection.ts'
async function inspectNative(
  member: Member,
  fact: NativeFact,
): Promise<{ summary: string; active?: boolean; completed?: boolean }> {
  if (fact.state === 'unconfirmed')
    return { summary: '工具或子任务还没有返回结果，请在原程序中确认是否已停止。' }
  if (member.driver === 'codex' && member.executable && fact.sessionId && fact.turnId) {
    const state = await codexTurn(member, fact.sessionId, fact.turnId).catch(() => 'unknown')
    if (state === 'inProgress') return { summary: 'Codex 任务仍在进行。', active: true }
    if (['completed', 'interrupted', 'failed'].includes(state))
      return {
        summary:
          'Codex 任务' +
          (state === 'completed' ? '已完成' : state === 'failed' ? '失败' : '已中断') +
          '。',
        active: false,
        completed: state === 'completed',
      }
  }
  return { summary: '无法确认上次任务的结果，请检查编程工具中的任务状态和项目改动。' }
}

export async function evidence(member: Member, fact: NativeFact) {
  const native = await inspectNative(member, fact)

  let alive = false
  if (fact.pid) {
    try {
      process.kill(fact.pid, 0)
      alive = true
    } catch {
      /* no matching process */
    }
  }
  const processInfo = !fact.pid
    ? '没有进程记录。'
    : alive
      ? '进程号仍存在，请确认是否仍在执行。'
      : '原进程已退出。'

  return {
    active: native.active || alive,
    finished: native.completed,
    recovery: native.summary + processInfo,
  }
}
