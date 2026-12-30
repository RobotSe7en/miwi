export const discussionReminder='已 3 分钟没有新进展，10 分钟无进展将自动跳过'
export type { GroupTask,TaskSpec,TaskWorkspace,Delivery } from '../core/task-model.ts'
export {
  canAnswerPeer,
  taskStatus,
  latestTasks,
  taskLabels,
  cleanupStatus,
} from '../core/task-state.ts'
export {boardSections,boardMarkdown,type GroupBoard,type BoardItem,type PublishedPlan,type BoardSection} from '../core/board.ts'
export { providerConnections, providerRoles, sameConnection } from '../core/providers.ts'
export { messageProject, messageBlocker, queuedBlockers } from '../core/scheduling.ts'
export { discussionId, discussionRecord } from '../core/discussion.ts'
export { chatReaders, type ChatSource } from '../core/project-history.ts'
import type { ChatSource } from '../core/project-history.ts'
export { groupVersion, contactMemberId, hasConfiguredChat, leavesContact, replyTime, latestMessageTime, savedChatTitle } from '../core/chat.ts'
export { chatRemoval } from '../core/chat-removal.ts'
export { newProjectChat } from '../core/projects.ts'
export { replyBlocks, visibleReply, type ReplyBlock, type ReplyPart } from '../core/message-text.ts'
export { externalLink } from '../core/reply-links.ts'
// Only user-facing fields cross the renderer boundary.
import type { Snapshot, ProjectInfo, Driver } from '../core/model.ts'
import type { ApprovalOption } from '../core/approval.ts'
export { approvalLabel, approvalProvider, checkApproval, defaultApproval, expandedAccess, retryAccess, roleApproval, staticApprovals, validApproval, type ApprovalProvider } from '../core/approval.ts'
export type { ApprovalOption }
import type { Command, Request } from './requests.ts'
export type { Command, Request }
export { canDelegate, projectLeadId, sameTeam, teamIds, teamFor, labelsFor, teamProblem } from '../core/team.ts'
export { firstSentence, heading, threadTopic } from '../core/labels.ts'
export { assignmentRooms, authorName, memberNameProblem, normalizeMemberName } from '../core/routing.ts'
export { needsHelpReply, retryMode, replacedDelivery, affectedHandoffs } from '../core/cooperation.ts'
export type {
  Member,
  GroupPlan,
  Chat,
  Post,
  Quotation,
  References,
  Assignment,
  Room,
  Entry,
  Inference,
  Cooperation,
  Relay,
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

const chatReads = {
  list_project_chats: '查看项目聊天',
  search_project_messages: '搜索项目消息',
  read_project_chat: '查阅聊天记录',
}
export function isChatRead(name?: string): name is keyof typeof chatReads {
  return !!name && Object.hasOwn(chatReads, name)
}
export const groupActions = {
  converge_discussion:'邀请成员收敛分歧',
  notify_peer:'通知同伴', ask_peer:'向同伴提问', read_peer_messages:'查阅同伴消息', reply_peer_message:'答复同伴',
  dispatch_tasks:'分派群任务',read_task:'查看群任务',report_workspace:'报告工作区',report_delivery:'报告交付',
  read_message:'查阅群消息',search_discussion:'搜索群聊',read_session:'查阅公开发言',
  read_execution:'查看执行记录',read_board:'读取消息板',read_plan:'查阅方案',
  update_board:'更新消息板',publish_plan:'发布方案',
}
const collaborationActions: Record<string, string> = {
  ...groupActions,
  ...chatReads,
  mention_member: '邀请群成员回复',
  explore_alternative: '邀请成员重新构思',
  send_to_project: '向项目分派任务',
  send_to_agent: '向成员分派任务',
  read_delivery: '查看任务进度',
  publish_progress: '更新进度',
  request_help: '向项目负责人求助',
  answer_help: '回复求助',
  ask_user: '向你提问',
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
export type LiveEvent = { entryId: string } & (
  | { type: 'text'; delta: string; replace?: boolean }
  | { type: 'step'; step: ExecutionStep }
  | { type: 'stepOutput'; index: number; outputVersion?: number; offset: number; delta: string; replace?: boolean; truncated?: boolean }
  | { type: 'resume'; text: string; steps: ExecutionStep[]; activity?: string; model?: string }
  | { type: 'model'; model: string }
  | { type: 'activity'; label: string }
  | { type: 'permission'; description: string; requestId: string }
  | { type: 'answered' }
)
export type WorkspaceShortcut = 'search' | 'compose' | 'newProject' | 'newThread' | 'openProject' | 'settings'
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
  { key: 'dsh', name: 'DeepSeek Harness', driver:'acp', args:['--profile','acp'] },
  { key: 'copilot', name: 'GitHub Copilot', driver: 'copilot' },
  { key: 'pi', name: 'Pi', driver: 'pi' },
  { key: 'grok', name: 'Grok Build', driver: 'acp', args: ['--no-auto-update', 'agent', 'stdio'] },
  { key: 'acp', name: '自定义 ACP', driver: 'acp' },
  { key: 'local', name: 'Ollama', driver: 'local' },
]

export interface ModelOption {
  id: string
  label: string
  efforts: string[]
  preferred?: string
}
export interface ModelCatalog {
  approvals?: ApprovalOption[]
  approvalCurrent?: string
  current?: string
  models: ModelOption[]
  efforts?: string[]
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
  groupVersion?(roomId:string,kind:'board'|'plan',version:number):Promise<import('../core/board-model.ts').GroupBoard|import('../core/board-model.ts').PublishedPlan|undefined>
  steps(entryId: string): Promise<ExecutionStep[]>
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
  | {type:'groupVersion';roomId:string;kind:'board'|'plan';version:number}
  | { type: 'steps'; entryId: string }
  | { type: 'dispatch'; request: Request }
  | { type: 'refresh'; roomId: string }
  | { type: 'projectItem'; roomId: string; path: string }
  | { type: 'changes'; roomId: string; file?: string }
  | { type: 'inspect'; path: string }
  | { type: 'probe'; memberId: string }
  | { type: 'models'; memberId: string }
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
export { compactHistoryLabels, compactDistinct, coordinatorProjectLabels, projectKey, projectLabels, projectName, repositoryLabels, sanitizeRosterText, withoutPaths } from '../core/labels.ts'
export { DEFAULT_COORDINATOR_ID, DEFAULT_COORDINATOR_NAME, coordinatorNameProblem, coordinatorRemovalProblem, isCoordinator, affectedRelays, relaySummary, relaySummaries } from '../core/relay.ts'
