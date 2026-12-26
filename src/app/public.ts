// Only user-facing fields cross the renderer boundary.
import { z } from 'zod'
import type { Snapshot, ProjectInfo } from '../core/model.ts'
export type {
  Member,
  Room,
  Entry,
  Status,
  Snapshot,
  ProjectInfo,
  ChangeSet,
  Driver,
} from '../core/model.ts'

const id = z.string().min(1).max(100)
const name = z.string().trim().min(1).max(56)
const text = z.string().trim().min(1).max(120000)
const version = z.number().int().positive()
const path = z.string().trim().min(1).max(4096)
const roles = {
  leadId: z.string(),
  designerId: z.string().optional(),
  executorId: z.string().optional(),
  reviewerId: z.string().optional(),
}
const assignment = {
  memberId: id,
  text,
  reportTo: id.optional(),
  role: z.enum(['design', 'execute', 'review']).optional(),
  criteria: z.string().trim().max(12000).optional(),
  returnResult: z.boolean().optional(),
  inPlace: z.boolean().optional(),
}
const ref = { roomId: id, entryId: id, version }
export const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('addMember'),
      name,
      driver: z.enum(['acp', 'codex', 'pi', 'claude', 'copilot', 'local']),
      executable: path.optional(),
      args: z.array(z.string()).optional(),
      home: path.optional(),
      model: z.string().optional(),
      canWrite: z.boolean(),
      description: z.string().optional(),
    })
    .strict(),
  z.object({ type: z.literal('archive'), memberId: id }).strict(),
  z.object({ type: z.literal('roles'), roomId: id, ...roles }).strict(),
  z
    .object({
      type: z.literal('createRoom'),
      name,
      path: path.optional(),
      leadId: z.string().optional(),
    })
    .strict(),
  z.object({ type: z.literal('handover'), roomId: id, memberId: id, text }).strict(),
  z.object({ type: z.literal('deleteRoom'), roomId: id }).strict(),
  z.object({ type: z.literal('verify'), ...ref }).strict(),
  z.object({ type: z.literal('reconcile'), ...ref }).strict(),
  z.object({ type: z.literal('returnExternal'), ...ref, text }).strict(),
  z.object({ type: z.literal('setLead'), roomId: id, memberId: z.string() }).strict(),
  z
    .object({ type: z.literal('chat'), roomId: id, memberId: id, text, direct: z.boolean().optional() })
    .strict(),
  z.object({ type: z.literal('draft'), roomId: id, ...assignment }).strict(),
  z.object({ type: z.literal('edit'), ...ref, ...assignment }).strict(),
  z.object({ type: z.literal('approve'), ...ref }).strict(),
  z.object({ type: z.literal('stop'), ...ref }).strict(),
  z.object({ type: z.literal('retry'), ...ref }).strict(),
  z.object({ type: z.literal('accept'), ...ref }).strict(),
  z.object({ type: z.literal('resolve'), ...ref }).strict(),
  z.object({ type: z.literal('review'), ...ref, memberId: id, text }).strict(),
  z.object({ type: z.literal('apply'), ...ref }).strict(),
  z.object({ type: z.literal('cleanup'), ...ref }).strict(),
])
export type Command = z.infer<typeof commandSchema>
export const requestSchema = z.object({ requestId: z.uuid(), command: commandSchema }).strict()
export type Request = z.infer<typeof requestSchema>
export type RoomUpdate = Snapshot | Omit<Snapshot, 'members'>
export type LiveEvent = { entryId: string } & (
  | { type: 'text'; delta: string }
  | { type: 'permission'; description: string; requestId: string }
  | { type: 'answered' }
)
export type OpenTarget = 'folder' | 'official' | 'officialOnly'
export interface RoomAPI {
  mobile?: boolean
  disconnect?(): Promise<void>
  phone?(action: PhoneAction): Promise<PhoneState>
  onPhone?(cb: (state: PhoneState) => void): () => void
  onConnection?(callback: (up: boolean) => void): () => void
  load(): Promise<void>
  dispatch(command: Command, requestId?: string): Promise<string>
  subscribe(onChange: (state: RoomUpdate) => void): () => void
  subscribeLive(onEvent: (event: LiveEvent) => void): () => void
  answer(entryId: string, allow: boolean, requestId: string): Promise<void>
  capabilities?(memberId: string): Promise<string>
  probe(memberId: string): Promise<string>
  chooseDirectory(): Promise<string | undefined>
  chooseExecutable(): Promise<string | undefined>
  inspect(path: string): Promise<ProjectInfo>
  pickContext(roomId: string): Promise<string>
  open(entryId: string, target: OpenTarget): Promise<void>
}
declare global {
  interface Window {
    room: RoomAPI
  }
}

// Private IPC between the two Electron processes. No renderer method accepts this union.
export type HostAction =
  | { type: 'load' }
  | { type: 'snapshot' }
  | { type: 'permissions' }
  | { type: 'dispatch'; request: Request; mobile?: boolean }
  | { type: 'inspect'; path: string }
  | { type: 'releaseExternal'; entryId: string }
  | { type: 'capabilities'; memberId: string }
  | { type: 'probe'; memberId: string }
  | { type: 'answer'; entryId: string; allow: boolean; requestId: string }
  | { type: 'directory'; entryId: string; target: 'folder' | 'official' }
  | { type: 'context'; roomId: string }

export type PhoneAction =
  | { type: 'status' | 'allow' | 'deny' | 'stop' }
  | { type: 'start'; roomId: string; origin: string; certFile?: string; keyFile?: string }
export interface PhoneState {
  active: boolean
  roomId?: string
  url?: string
  qr?: string
  expiresAt?: number
  pending?: string
  connected?: boolean
}
