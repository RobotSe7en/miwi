import { initialSnapshot } from '../src/app/ports.ts'
import type { Snapshot } from '../src/app/public.ts'

// Only for domain and view tests. No launchable program, prompt or sample conversation.
export function standalone(): Snapshot {
  return { ...initialSnapshot(), rooms: [{id:'home',kind:'chat',chatVersion:0,authoritySeq:0,name:'我的工作区',leadId:'',createdAt:0}] }
}

export function testRoom(): Snapshot {
  const state = standalone()
  state.members = [
    {
      id: 'planner',
      name: 'Antigravity',
      driver: 'acp',
      executable: '/offline/agy',
      description: 'Antigravity',
      canWrite: true,
    },
    {
      id: 'coder',
      name: 'Codex',
      driver: 'codex',
      executable: '/offline/codex',
      description: 'Codex',
      canWrite: true,
    },
  ]
  state.rooms[0]!.leadId = 'planner'
  return state
}
