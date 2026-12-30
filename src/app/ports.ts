import { DEFAULT_COORDINATOR_ID, DEFAULT_COORDINATOR_NAME } from '../core/relay.ts'
import type { Snapshot, ProjectInfo, ExecutionStep, CheckCounts, ChangeSet, Inference, GroupBoard, PublishedPlan } from './public.ts'
import type { PeerMessage, NewPeerMessage, PeerHeader } from '../core/peer-chat.ts'
import type { ResourceHandlers } from './group-input.ts'
export { alignGroupOwners } from '../core/chat.ts'
export { referenceFields, resourceInputs, type ResourceHandlers } from './group-input.ts'
export interface GroupResources {
  scope:string
  chair?:boolean
  handlers:ResourceHandlers
}
export type { PeerMessage, NewPeerMessage, PeerHeader, PeerArtifacts, PeerMessageKind, PeerMessageStatus } from '../core/peer-chat.ts'
export interface GroupRecords {
  peerHeaders?(roomId: string, batchId: string, sinceSeq?: number): PeerHeader[]
  peerMessages(roomId: string, batchId: string): PeerMessage[]
  peerMessage(roomId: string, id: string): PeerMessage | undefined
  savePeerMessage(
    message: NewPeerMessage,
    options?: { answerId?: string; supersedeId?: string },
  ): PeerMessage
  board(roomId: string, version: number): GroupBoard | undefined
  plan(roomId: string, version: number): PublishedPlan | undefined
  steps(entryId: string): ExecutionStep[]
}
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
  if (next.rooms.length < previous.rooms.length || next.entries.length >= previous.entries.length) return
  const kept = new Set(next.entries.map(e => e.id))
  return previous.entries.filter(e => !kept.has(e.id)).map(e => e.id)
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
    rooms: [{ id: DEFAULT_COORDINATOR_ID, kind: 'coordinator', name: DEFAULT_COORDINATOR_NAME, leadId: '', createdAt: 0 }],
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
  onPermission?: (description: string, revoked?: AbortSignal) => Promise<boolean>
  coordination?: LeadTools
  projectChats?: ProjectChats
  participation?: ParticipantTools
  group?: GroupTools
  resources?: GroupResources
  // Extra display data belongs to the public turn, never a private routing plan.
  publicActivity?: boolean
  onActivity?: (text: string) => void
  onStep?: (step: StepUpdate) => void
  onModel?: (model: string) => void
  onUsage?: (usage: NonNullable<Inference['usage']>) => void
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
  plan?: import('../core/model.ts').GroupPlan
  inference?: Inference
  followup?: import('../core/discussion.ts').Followup
  checks?: CheckCounts[]
  stepCount?: number
  model?: string
  result: string
  uncertain?: boolean
  error?: string
}

export class UnknownRecipient extends Error {}
// Only fixed, public instructions may cross the harness boundary. Never
// include a rejected argument, provider exception, project path or excerpt.
export class ToolInputError extends Error {}
export interface Delegation {
  text: string
  memberId: string
  criteria?: string
}
export interface ProjectDelegation {
  projectId: string
  memberId?: string
  text: string
  criteria?: string
}
export interface LeadTools {
  describeCall?(name: string, input: unknown): string | undefined
  projectIds?: string[]
  sendProject?(input: ProjectDelegation): Promise<string>
  roster: string
  delegate(p: Delegation): Promise<string>
  ask(question: string): Promise<string>
  read(workId?: string): string
}
export interface ProjectChats {
  scope: '全部项目' | '当前项目' | '已勾选项目'
  title?(chatId: string): string | undefined
  list(input: { project?: string; offset?: number }): string
  search(input: { query: string; project?: string; chatId?: string; offset?: number }): string
  read(input: { chatId: string; at?: number }): string
}
export interface ParticipantTools {
  read(workId?: string): string
  publish(summary: string): Promise<string>
  requestHelp?(question: string): Promise<string>
  answerHelp?(answer: string): Promise<string>
}
export interface GroupTools {
  readonly followup?: RunReport['followup']
  roster: string
  memberIds: string[]
  followupFrom?: 'discussion' | 'response'
  converge?(input: { memberIds: string[]; text: string; boardRefs: string[]; refs?: string[] }): Promise<string>
  explore?(memberId: string): Promise<string>
  describeCall(name: string, input: unknown): string | undefined
  mention(message: import('./public.ts').References & { memberId: string; text: string; quote?: string; fresh?:boolean }): Promise<string>
}
export type CollaborationTools = LeadTools | ParticipantTools | GroupTools
export interface NativeFact {
  pid?: number
  sessionId?: string
  turnId?: string
  state?: string
}
