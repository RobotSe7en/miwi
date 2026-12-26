// Only user-facing fields cross the renderer boundary.
import type { Snapshot, ProjectInfo } from '../core/model.ts'
import type { Command, Request } from './requests.ts'
export type { Command, Request }
export { participants } from '../core/routing.ts'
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

export type RoomUpdate = (Snapshot | Omit<Snapshot, 'members'>) & {
  delta?: true
  removedRooms?: string[]
}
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
