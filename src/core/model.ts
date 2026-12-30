import type { GroupTask, CheckCounts } from './task-model.ts'
import type {GroupBoard,PublishedPlan} from './board-model.ts'
export const DEFAULT_COORDINATOR_ID = 'coordinator'
export type Driver = 'acp' | 'codex' | 'pi' | 'claude' | 'copilot' | 'local'
export type ProjectInfo =
  | { root: string; kind: 'folder'; branch?: never; head?: never; dirty?: never }
  | {
      kind?: never
      root: string
      head: string
      branch: string
      dirty: boolean
    }
export interface ChangeSet {
  diff: string
  files: string[]
  entries?: { path: string; status: 'A' | 'M' | 'D' | 'T' | 'U'; blocked?: string }[]
  diffFiles?: string[]
  selectedFile?: string
  fileBlocked?: string
  singleFile?: boolean
  blocked?: string
}
export interface Member {
  id: string
  name: string
  description: string
  canWrite: boolean
  driver: Driver
  executable?: string
  args?: string[]
  home?: string
  model?: string
  archived?: boolean
  persona?: { instructions: string; version: number; originalName: string; effort?: string; approval?: string }
}
export interface Assignment {
  memberId: string
  duty?: string
}
export interface Grant {
  lead: number
  paired?: true
  readEpoch?: number
  scope?: Record<string, number>
  team?: Record<string, number>
}
export interface Room {
  board?: GroupBoard
  publication?: PublishedPlan
  chat?: Chat
  title?: string
  contactTitles?: Record<string, string>
  authority?: Grant & { seq: number; projectLeadId?: string }
  kind?: 'coordinator'
  coordinated?: string[]
  id: string
  name: string
  leadId: string
  team?: Assignment[]
  project?: ProjectInfo & { displayName?: string }
  createdAt: number
}

// Group membership is independent of duties. All groups share the project's lead.
export interface Chat {
  phaseEpoch?: number
  /** Stable membership when the project has no directory. */
  projectId?: string
  /** Only the directoryless project association remains after clearing this chat. */
  projectOnly?: true
  /** Sole contact in a chat, or the project lead when participants exist. */
  memberId: string
  version: number
  participants?: string[]
  /** Membership generation. Inviting a peer does not reset existing actors. */
  joined?: Record<string, number>
}

export interface Quotation {
  entryId: string
  version: number
  part: 'text' | 'result'
  text: string
}

// One visible message can have several independently scheduled deliveries.
export interface References {
  refs?:string[]
  boardRefs?:string[]
  boardVersion?:number
  planVersion?:number
  section?:string
}
export interface Post extends References {
  phaseEpoch?: number
  implementation?: { assignees?: string[] }
  context?: 'fresh' | 'independent'
  id: string
  /** Explicit choices frozen when the sender posted the question. */
  approvals?: { memberId: string; version: number; approval: string }[]
  contact?: true
  panel?: {
    boardVersion?: number
    planVersion?: number
    rootId: string
    ownerId: string
    ownerVersion: number
    invited: { memberId: string; version: number }[]
  }
  authority?: number
  paired?: true
  group?: boolean
  groupVersion?: number
  mentions?: { start: number; end: number }[]
  quote?: Quotation
  sender?: { entryId: string; memberId: string; name: string }
}
export type Status = 'queued' | 'running' | 'stopping' | 'stopped' | 'done' | 'failed' | 'unknown'

export type { CheckCounts } from './task-model.ts'

// Links to the original request, never a copy of a participant's conversation.
export interface Cooperation {
  /** This branch belongs to the user's direct conversation with leadId. */
  contact?: true
  teamEpoch: number
  rootId: string
  workId: string
  leadId: string
  workerId: string
  duty?: string
  // Old transcripts can contain review steps. New deliveries go straight to return.
  phase: 'work' | 'help' | 'resume' | 'review' | 'return'
  progress?: string
  question?: string
  answer?: string
  answeredByUser?: boolean
  checks?: CheckCounts[]
  held?: 'assignment'
}

export interface Relay {
  scopeEpoch: number
  id: string
  rootId: string
  masterRoomId: string
  removedAssistant?: string
  masterLeadId: string
  masterLeadVersion?: number
  targetRoomId: string
  targetMemberId: string
  targetVersion?: number
  targetRoot?: string
  targetLabel: string
  mode: 'lead' | 'member'
  duty?: string
  phase: 'dispatch' | 'return'
  held?: 'scope' | 'assignment'
  checks?: CheckCounts[]
}

// Only measured facts cross into the transcript. Native handles remain private.
export interface Inference {
  /** Versions included in this chair prompt. Updates during the turn remain pending. */
  seen?: { board: number; plan: number }
  absent?: 'timeout' | 'skipped'
  /** The first public reply chunk, independent of execution start and completion. */
  firstTextAt?: number
  continuation?: 'live' | 'restored'
  usage?: { scope: 'last' | 'turn'; input: number; cached: number; totalInput?: number }
}

/** An internal routing decision. Recipient identities always come from the user's post. */
export interface GroupPlan {
  mode: 'forward' | 'separate' | 'discuss'
  workspace: boolean
  context?: string
  sources?: { entryId: string; part: 'text' | 'result'; version: number }[]
}

export interface Entry {
  task?:GroupTask
  questionId?:string
  messageId?:string
  plan?: GroupPlan
  inference?: Inference
  post?: Post
  grant?: Grant
  relay?: Relay
  removedRelay?: boolean
  id: string
  roomId: string
  memberId: string
  actor?: { name: string; version: number; effort?: string; model?: string; approval?: string }
  cooperation?: Cooperation
  text: string
  status: Status
  version: number
  createdAt: number
  updatedAt: number
  result: string
  error: string
  originId?: string
  direct?: boolean
  project?: ProjectInfo
  reportTo?: string
  role?: 'review' | 'arrange' | 'individual' | 'opinion' | 'moderate' | 'respond' | 'alternative' | 'conclude' | 'audit'
  recovery?: string
  question?: boolean
  capability?: string
  reportIds?: string[]
  startedAt?: number
  stepCount?: number
}
export interface Snapshot {
  // Host capabilities for queue previews. Never persisted or set by a role.
  readOnlyDrivers?: readonly Driver[]
  revision: number
  rooms: Room[]
  members: Member[]
  entries: Entry[]
}
