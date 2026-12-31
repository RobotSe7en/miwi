import { DEFAULT_COORDINATOR_ID, DEFAULT_COORDINATOR_NAME } from '../core/rooms.ts'
import type {
  Snapshot,
  ProjectInfo,
  ExecutionStep,
  UserInputPrompt,
  UserInputReply,
  CheckCounts,
  ChangeSet,
  Entry,
} from './public.ts'
export type { ProjectInfo, ChangeSet } from './public.ts'
export interface Workspaces {
  inspect(directory: string): Promise<ProjectInfo>
  diffSnapshot(project: ProjectInfo, file?: string): Promise<ChangeSet>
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

// Removing an entire room already invalidates all its rows by room ID.
export function removedEntries(previous: Snapshot, next: Snapshot) {
  if (next.rooms.length < previous.rooms.length || next.entries.length >= previous.entries.length)
    return
  const kept = new Set(next.entries.map((e) => e.id))
  return previous.entries.filter((e) => !kept.has(e.id)).map((e) => e.id)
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
    members: [],
    rooms: [
      {
        id: DEFAULT_COORDINATOR_ID,
        kind: 'assistant',
        chatVersion: 1,
        authoritySeq: 0,
        name: DEFAULT_COORDINATOR_NAME,
        leadId: '',
        createdAt: 0,
      },
    ],
    entries: [],
  }
}

export type StepUpdate = {
  id: string
  state: ExecutionStep['state']
  outputDelta?: string
  counts?: CheckCounts[]
} & Partial<Omit<ExecutionStep, 'index' | 'at' | 'endedAt' | 'outputOffset'>>

// A single-use reference to a quiet native connection, scoped to one session.
// No protocol frames, child processes, or session handles go to the UI.
export interface LiveSession {
  readonly sessionId: string
  readonly available: boolean
  append(job: Job, signal: AbortSignal): Promise<string>
  close(): void
}

// The adapter receives one addressed message, never an entire room transcript.
export interface Job {
  id: string
  roomId: string
  memberId: string
  text: string
  readOnly?: boolean
  effort?: string
  approval?: string
  cwd?: string
  history?: { role: string; content: string }[]
  sessionId?: string
  onResumeRejected?: () => void
  onSession?: (id: string) => void
  onIdle?: (session: LiveSession) => void
  onText?: (delta: string, replace?: boolean) => void
  onUserInput?: (prompt: UserInputPrompt, revoked?: AbortSignal) => Promise<UserInputReply>
  onPermission?: (description: string, revoked?: AbortSignal) => Promise<boolean>
  tools?: WimTools
  // Extra display data belongs to the public turn, never a private routing plan.
  publicActivity?: boolean
  onActivity?: (text: string) => void
  onStep?: (step: StepUpdate) => void
  onModel?: (model: string) => void
  onUsage?: (usage: NonNullable<Entry['usage']>) => void
  onIdentity?: (identity: string) => void
  onNative?: (fact: NativeFact) => void
  mcp?: { command: string; args: string[] }
}
export interface Harness {
  probe?(signal?: AbortSignal): Promise<string>
  models?(): Promise<import('./public.ts').ModelCatalog>
  run(job: Job, signal: AbortSignal): Promise<string>
}

export interface SessionMemory {
  session(key: string): string | undefined
  remember(key: string, handle: string): void
}

export interface Coordinator {
  readonly readOnlyDrivers?: Snapshot['readOnlyDrivers']
  synchronize?(state: Snapshot): void
  run(entry: import('./public.ts').Entry, signal: AbortSignal): Promise<RunReport>
}
export interface RunReport {
  firstTextAt?: number
  continuation?: Entry['continuation']
  usage?: Entry['usage']
  absent?: Entry['absent']
  stepCount?: number
  model?: string
  result: string
  uncertain?: boolean
  error?: string
}

// Only fixed, public instructions may cross the harness boundary. Never
// include a rejected argument, provider exception, project path or excerpt.
export class ToolInputError extends Error {}
export interface WimTools {
  readonly definitions: readonly {
    name: string
    description: string
    input: import('zod').ZodObject
  }[]
  describeCall?(name: string, input: unknown): string | undefined
  readonly waiting?: boolean
  call(name: string, input: unknown): Promise<string>
}
export interface NativeFact {
  pid?: number
  sessionId?: string
  turnId?: string
  state?: string
}
