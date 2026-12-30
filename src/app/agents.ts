import type { AgentPreset, Snapshot } from './public.ts'
import { normalizeMemberName } from '../core/routing.ts'
import { canDelegate } from '../core/team.ts'
import { isCoordinator } from '../core/rooms.ts'
import { apply } from './commands.ts'

// A scan adds missing installations only. In particular, never repoint an existing
// account or resurrect a retired agent when PATH or an app bundle changes.
export function registerAgents(state: Snapshot, catalog: AgentPreset[]): Snapshot {
  let next = state
  const taken = new Set(state.members.filter(m => !m.archived).map(m => normalizeMemberName(m.name)))
  for (const { key, name, driver, args, executable } of catalog) {
    if (!executable) continue
    const id = 'installed-' + key
    if (next.members.some((m) => m.id === id || (!!m.executable && m.executable === executable)))
      continue
    let display = name
    for (let n = 2; taken.has(normalizeMemberName(display)); n++) display = name + ' #' + n
    taken.add(normalizeMemberName(display))
    next = apply(
      next,
      {
        type: 'addMember',
        name: display,
        driver,
        executable,
        args,
        description: name,
        canWrite: true,
      },
      id,
      0,
    )
  }

  if (!state.members.length && next.members.length) {
    for (const room of state.rooms) {
      const first = isCoordinator(room) ? next.members.find(canDelegate) : next.members[0]
      if (first && !room.leadId && !state.entries.some((e) => e.roomId === room.id))
        next = apply(next, { type: 'setLead', roomId: room.id, memberId: first.id }, 'setup', 0)
    }
  }
  return next
}
