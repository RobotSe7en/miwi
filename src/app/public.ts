import type { UserInputEvent, UserInputReply } from '../core/user-input.ts'
export type { NativeQuestion, UserInputPrompt, UserInputReply } from '../core/user-input.ts'
export { pendingUserInput } from '../core/user-input.ts'
export const discussionReminder = '已 3 分钟没有新进展，10 分钟无进展将自动跳过'
export {
  affectedWaits,
  retryMode,
  replacedDelivery,
  blindSealed,
  latestInBatch,
} from '../core/orchestration.ts'
export { suspended, busy } from '../core/turns.ts'
export { participants } from '../core/team.ts'
export { chatReaders } from '../core/project-history.ts'
export type ChatSource = {
  entryId: string
  part: 'text' | 'result' | 'quote'
  start: number
  end: number
  version: number
}
export { providerConnections, providerRoles, sameConnection } from '../core/providers.ts'
export { messageProject, messageBlocker, queuedBlockers } from '../core/scheduling.ts'
export { hasConfiguredChat, replyTime, latestMessageTime } from '../core/chat.ts'
export { chatRemoval } from '../core/chat-removal.ts'
export { newProjectChat } from '../core/projects.ts'
export { replyBlocks, visibleReply, type ReplyBlock, type ReplyPart } from '../core/message-text.ts'
export { externalLink } from '../core/reply-links.ts'
// Only user-facing fields cross the renderer boundary.
import type { Snapshot, ProjectInfo, Driver, Member, Entry } from '../core/model.ts'
import { approvalProvider } from '../core/approval.ts'
import type { ModelCatalog } from '../core/providers.ts'
export type { ModelCatalog, ModelOption } from '../core/providers.ts'
export { approvalProvider }
export {
  approvalLabel,
  checkApproval,
  defaultApproval,
  expandedAccess,
  retryAccess,
  roleApproval,
  staticApprovals,
  validApproval,
  type ApprovalProvider,
} from '../core/approval.ts'
export type { ApprovalOption } from '../core/approval.ts'
import type { Command, Request } from './requests.ts'
export type { Command, Request }
export {
  canDelegate,
  projectLeadId,
  sameTeam,
  teamIds,
  teamFor,
  labelsFor,
  teamProblem,
} from '../core/team.ts'
export { firstSentence, heading, threadTopic } from '../core/labels.ts'
export {
  assignmentRooms,
  authorName,
  memberNameProblem,
  normalizeMemberName,
} from '../core/routing.ts'
export type {
  Member,
  Quotation,
  Assignment,
  Room,
  RoomNote,
  Entry,
  CheckCounts,
  Status,
  Snapshot,
  ProjectInfo,
  ChangeSet,
  Driver,
} from '../core/model.ts'

export type RoomUpdate = (Snapshot | Omit<Snapshot, 'members'>) & {
  delta?: true
  removedRooms?: string[]
  removedEntries?: string[]
}

export function isChatRead(name?: string) {
  return name === 'list_chats' || name === 'read_chat' || name === 'list_members'
}
const collaborationActions: Record<string, string> = {
  list_chats: '列出聊天',
  read_chat: '查阅聊天记录',
  manage_chat: '管理聊天',
  send_message: '发送消息',
  update_note: '更新置顶笔记',
  list_members: '查看成员',
  manage_member: '管理成员',
}
export function collaborationAction(name?: string) {
  if (name && Object.hasOwn(collaborationActions, name)) return collaborationActions[name]
}
// Keep the provider, the live renderer and history on the same rolling window.
export const stepOutputLimit = 65536

export type NoteKind = 'update' | 'summary' | 'thinking'
export function isNoteKind(kind?: ExecutionStep['kind']): kind is NoteKind {
  return kind === 'update' || kind === 'summary' || kind === 'thinking'
}

// A display record, never a provider frame or an authorization to act.
export interface ExecutionStep {
  sources?: ChatSource[]
  matches?: number
  index: number
  kind:
    | 'read'
    | 'edit'
    | 'delete'
    | 'move'
    | 'command'
    | 'search'
    | 'fetch'
    | 'delegate'
    | 'tool'
    | NoteKind
  state: 'running' | 'done' | 'failed' | 'stopped'
  at: number
  endedAt?: number
  durationMs?: number
  exitCode?: number
  detail?: string
  command?: string
  tool?: string
  parameters?: string
  progress?: string
  progressLog?: { at: number; text: string }[]
  progressOmitted?: number
  restricted?: boolean
  revision?: number
  output?: string
  truncated?: boolean
  // Absolute position of the first retained character in a rolling tail.
  outputOffset?: number
  outputVersion?: number
  files?: string[]
  summary?: string
}
export type PermissionPrompt = { description: string; action?: 'create_role' | 'update_role' }
export type LiveEvent = { entryId: string } & (
  | { type: 'text'; delta: string; replace?: boolean }
  | { type: 'step'; step: ExecutionStep }
  | {
      type: 'stepOutput'
      index: number
      outputVersion?: number
      offset: number
      delta: string
      replace?: boolean
      truncated?: boolean
    }
  | { type: 'resume'; text: string; steps: ExecutionStep[]; activity?: string; model?: string }
  | { type: 'model'; model: string }
  | { type: 'activity'; label: string }
  | ({ type: 'permission'; requestId: string } & PermissionPrompt)
  | { type: 'answered' }
  | UserInputEvent
  | { type: 'inputClosed'; requestId: string }
)
export type WorkspaceShortcut =
  'search' | 'compose' | 'newProject' | 'newThread' | 'openProject' | 'settings'
export interface AgentPreset {
  key: string
  name: string
  driver: Driver
  args?: string[]
  executable?: string
}
// The same catalog backs discovery and manual account setup. Only fixed CLI names
// have an automatic launch configuration. Custom ACP and Ollama need user input.
export const defaultAgentPresets: [AgentPreset, ...AgentPreset[]] = [
  { key: 'codex', name: 'Codex', driver: 'codex' },
  { key: 'claude', name: 'Claude Code', driver: 'claude' },
  { key: 'opencode', name: 'OpenCode', driver: 'acp', args: ['acp'] },
  {
    key: 'agy',
    name: 'Antigravity',
    driver: 'acp',
    args: ['acp', '--process-per-session', '--disable-telemetry'],
  },
  { key: 'dsh', name: 'DeepSeek Harness', driver: 'acp', args: ['--profile', 'acp'] },
  { key: 'copilot', name: 'GitHub Copilot', driver: 'copilot' },
  { key: 'pi', name: 'Pi', driver: 'pi' },
  { key: 'grok', name: 'Grok Build', driver: 'acp', args: ['--no-auto-update', 'agent', 'stdio'] },
  { key: 'acp', name: '自定义 ACP', driver: 'acp' },
  { key: 'local', name: 'Ollama', driver: 'local' },
]

export function providerKey(
  member: Pick<Member, 'id' | 'driver' | 'description' | 'executable' | 'args'>,
) {
  if (member.driver !== 'acp') return member.driver
  const preset = defaultAgentPresets.find(
    (p) =>
      p.driver === 'acp' && (member.id === 'installed-' + p.key || member.description === p.name),
  )
  return preset?.key ?? approvalProvider(member)
}

export const projectUnavailable = '未找到原项目目录，请恢复目录后重试'
export type ProjectItem =
  | { kind: 'directory'; entries: { name: string; directory: boolean }[] }
  | { kind: 'text'; text: string }
  | { kind: 'image'; src: string }

export interface RoomAPI {
  selectionMenu?(): Promise<boolean>
  discover?(): Promise<AgentPreset[]>
  mobile?: boolean
  includeContacts?: boolean
  onShortcut?(callback: (action: WorkspaceShortcut) => void): () => void
  disconnect?(): Promise<void>
  phone?(action: PhoneAction): Promise<PhoneState>
  onPhone?(cb: (state: PhoneState) => void): () => void
  onConnection?(callback: (up: boolean) => void): () => void
  load(): Promise<void>
  dispatch(command: Command, requestId?: string): Promise<string>
  subscribe(onChange: (state: RoomUpdate) => void): () => void
  subscribeLive(onEvent: (event: LiveEvent) => void): () => void
  steps(entryId: string): Promise<ExecutionStep[]>
  respond(entryId: string, reply: UserInputReply, requestId: string): Promise<void>
  answer(entryId: string, allow: boolean, requestId: string): Promise<void>
  probe(memberId: string): Promise<string>
  models?(memberId: string): Promise<ModelCatalog>
  chooseDirectory(): Promise<string | undefined>
  chooseExecutable(): Promise<string | undefined>
  refresh?(roomId: string): Promise<void>
  projectItem?(roomId: string, path: string): Promise<ProjectItem>
  changes?(roomId: string, file?: string): Promise<import('../core/model.ts').ChangeSet>
  inspect(path: string): Promise<ProjectInfo>
  pickContext(roomId: string): Promise<string>
}
declare global {
  interface Window {
    room: RoomAPI
  }
}

// Private IPC between the two Electron processes. No renderer method accepts this union.
export type HostAction =
  | { type: 'load' }
  | { type: 'discover' }
  | { type: 'snapshot' }
  | { type: 'replay' }
  | { type: 'steps'; entryId: string }
  | { type: 'dispatch'; request: Request }
  | { type: 'refresh'; roomId: string }
  | { type: 'projectItem'; roomId: string; path: string }
  | { type: 'changes'; roomId: string; file?: string }
  | { type: 'inspect'; path: string }
  | { type: 'probe'; memberId: string }
  | { type: 'models'; memberId: string }
  | { type: 'respond'; entryId: string; reply: UserInputReply; requestId: string; paired?: Entry['paired'] }
  | { type: 'answer'; entryId: string; allow: boolean; requestId: string }
  | { type: 'context'; roomId: string }

export type PhoneAction =
  | { type: 'status' | 'deny' | 'stop' }
  | { type: 'allow'; includeContacts?: boolean }
  | { type: 'start'; roomId: string; origin: string; certFile?: string; keyFile?: string }
export interface PhoneState {
  active: boolean
  includeContacts?: boolean
  roomId?: string
  url?: string
  qr?: string
  expiresAt?: number
  pending?: string
  connected?: boolean
}
export {
  compactHistoryLabels,
  compactDistinct,
  coordinatorProjectLabels,
  projectKey,
  projectLabels,
  projectName,
  repositoryLabels,
  sanitizeRosterText,
  withoutPaths,
} from '../core/labels.ts'
export {
  DEFAULT_COORDINATOR_ID,
  DEFAULT_COORDINATOR_NAME,
  coordinatorNameProblem,
  coordinatorRemovalProblem,
  isCoordinator,
} from '../core/rooms.ts'
