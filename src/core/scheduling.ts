import type { Entry, Member } from './model.ts'

// One active turn per room member, one writer per physical workspace.
// A queued prompt must never be sent as steering to a busy session.
export function nextReady(entries: Entry[], members: Member[] = []): Entry | undefined {
  const held = entries.filter((e) => ['running', 'stopping', 'unknown'].includes(e.status))
  const waiting = entries.filter((e) => e.status === 'queued').sort((a, b) => a.updatedAt - b.updatedAt)
  for (const candidate of waiting) {
    const target = members.find((m) => m.id === candidate.memberId)
    function differentProfile(active: Entry) {
      if (!target?.driver || target.driver === 'local') return false
      const other = members.find((m) => m.id === active.memberId)
      return (
        other?.driver === target.driver &&
        other.home !== target.home &&
        (target.driver !== 'acp' || other.executable === target.executable)
      )
    }
    const blocked = held.some(
      (active) =>
        differentProfile(active) ||
        (active.roomId === candidate.roomId && active.memberId === candidate.memberId) ||
        ((active.external || (active.kind === 'task' && (!active.role || active.role === 'execute'))) &&
          candidate.kind === 'task' &&
          (!candidate.role || candidate.role === 'execute') &&
          (active.project?.root ?? active.roomId) === (candidate.project?.root ?? candidate.roomId)),
    )
    if (!blocked) return candidate
    // Do not allow later messages to that session to overtake its waiting task.
    held.push(candidate)
  }
}
