export type Driver = 'acp' | 'codex' | 'pi' | 'claude' | 'copilot' | 'local'
export interface ProjectInfo {
  root: string
  head: string
  branch: string
  dirty: boolean
}
export interface ChangeSet {
  diff: string
  files: string[]
  blocked?: string
}
export interface Member {
  id: string
  name: string
  description: string
  canWrite: boolean
  driver?: Driver
  executable?: string
  args?: string[]
  home?: string
  model?: string
  archived?: boolean
}
export interface Room {
  id: string
  name: string
  leadId: string
  designerId?: string
  executorId?: string
  reviewerId?: string
  project?: ProjectInfo
  createdAt: number
}
export type Status =
  | 'draft'
  | 'queued'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'review'
  | 'accepted'
  | 'done'
  | 'failed'
  | 'unknown'

export interface Entry {
  id: string
  roomId: string
  memberId: string
  kind: 'chat' | 'task'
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
  worktree?: string
  changes?: ChangeSet
  applied?: boolean
  reportTo?: string
  proposal?: string
  role?: 'design' | 'execute' | 'review'
  criteria?: string
  returnResult?: boolean
  tests?: string
  recovery?: string
  external?: boolean
  externalNote?: string
  question?: boolean
  capability?: string
  inPlace?: boolean
  reportIds?: string[]
  previousStatus?: Status
  startedAt?: number
}
export interface Snapshot {
  revision: number
  rooms: Room[]
  members: Member[]
  entries: Entry[]
}
