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
  persona?: {
    instructions: string
    version: number
    originalName: string
    createdBy?: string
    effort?: string
    approval?: string
  }
}
export interface Assignment {
  memberId: string
  duty?: string
}

export type CheckCounts = { passed: number; failed: number }
export interface RoomNote {
  version: number
  locked: string
  body: string
  updatedAt: number
  updatedBy: string
}
export interface Room {
  id: string
  kind: 'assistant' | 'chat' | 'dm' | 'group'
  name: string
  title?: string
  projectKey?: string
  project?: ProjectInfo & { displayName?: string }
  leadId: string
  dmMemberId?: string
  team?: Assignment[]
  participants?: string[]
  chatVersion: number
  coordinated?: string[]
  authoritySeq: number
  note?: RoomNote
  createdAt: number
}
export interface Quotation {
  entryId: string
  version: number
  part: 'text' | 'result'
  text: string
}
export type Status = 'queued' | 'running' | 'stopping' | 'stopped' | 'done' | 'failed' | 'unknown'
export interface Entry {
  id: string
  roomId: string
  memberId: string
  actor?: { name: string; version: number; effort?: string; model?: string; approval?: string }
  sender?: { entryId: string; memberId: string; name: string }
  mentions?: { start: number; end: number }[]
  approvals?: { memberId: string; version: number; approval: string }[]
  quote?: Quotation
  text: string
  status: Status
  version: number
  createdAt: number
  updatedAt: number
  result: string
  error: string
  project?: ProjectInfo
  rootId?: string
  parentId?: string
  batchId?: string
  slotId?: string
  resumesEntryId?: string
  blindBatchId?: string
  waitingBatchId?: string
  sessionKey: string
  fresh?: boolean
  readOnly: boolean
  inputs?: { question: string; answer: string }[]
  depth: number
  absent?: 'timeout' | 'skipped'
  paired?: 'main' | 'all'
  authoritySeq: number
  noteSeenVersion?: number
  firstTextAt?: number
  continuation?: 'live' | 'restored'
  usage?: { scope: 'last' | 'turn'; input: number; cached: number; totalInput?: number }
  recovery?: string
  capability?: string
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
