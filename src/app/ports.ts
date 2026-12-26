import type { Snapshot, ProjectInfo, ChangeSet } from './public.ts'
export type { ProjectInfo, ChangeSet } from './public.ts'
export interface Workspaces {
  currentDiff?(project: ProjectInfo): Promise<ChangeSet>
  inspect(directory: string): Promise<ProjectInfo>
  create(project: ProjectInfo, taskId: string): Promise<string>
  diff(worktree: string, base: string): Promise<ChangeSet>
  apply(project: ProjectInfo, worktree: string, changes: ChangeSet): Promise<void>
  patch(worktree: string, patch: string): Promise<void>
  remove(root: string, worktree: string): Promise<void>
}

// Storage and incremental updates share the same row identity rule. A deletion shifts array
// indexes, so only that uncommon operation needs a set of the old rows.
export function modified<T>(previous: T[], next: T[]): T[] {
  if (previous === next) return []
  if (next.length < previous.length) {
    const old = new Set(previous)
    return next.filter((item) => !old.has(item))
  }
  return next.filter((item, i) => previous[i] !== item)
}

export interface Store {
  load(): Snapshot
  transact(
    requestId: string,
    change: (current: Snapshot) => Snapshot,
    command?: import('./public.ts').Command,
  ): Snapshot
  close(): void
}

export function initialSnapshot(): Snapshot {
  return {
    revision: 0,
    members: [
      { id: 'sage', name: 'Sage', description: '规划与讨论', canWrite: false },
      { id: 'forge', name: 'Forge', description: '实施与验证', canWrite: true },
    ],
    rooms: [{ id: 'demo', name: '我的工作区', leadId: 'sage', createdAt: 0 }],
    entries: [],
  }
}

// The adapter receives one addressed message, never an entire room transcript.
export interface Job {
  id: string
  roomId: string
  memberId: string
  text: string
  kind: 'chat' | 'task'
  cwd?: string
  history?: { role: string; content: string }[]
  sessionId?: string
  onSession?: (id: string) => void
  onText?: (delta: string) => void
  onPermission?: (description: string) => Promise<boolean>
  coordination?: LeadTools
  onNative?: (fact: NativeFact) => void
  mcp?: { command: string; args: string[] }
}
export interface Harness {
  probe?(signal?: AbortSignal, stamp?: string): Promise<string>
  run(job: Job, signal: AbortSignal): Promise<string>
}

export interface SessionMemory {
  session(key: string): string | undefined
  remember(key: string, handle: string): void
}

export interface Coordinator {
  run(
    entry: import('./public.ts').Entry,
    signal: AbortSignal,
    started: (worktree: string) => void,
  ): Promise<RunReport>
}
export interface RunReport {
  result: string
  tests?: string
  uncertain?: boolean
  changes?: ChangeSet
  proposal?: string
  error?: string
}

export interface Proposal {
  text: string
  memberId?: string
  role?: 'design' | 'execute' | 'review'
  criteria?: string
}
export interface LeadTools {
  roster: string
  propose(p: Proposal): Promise<string>
  ask(question: string): Promise<string>
  read(taskId?: string): string
}
export interface NativeFact {
  pid?: number
  sessionId?: string
  turnId?: string
  state?: string
  tests?: string
}
