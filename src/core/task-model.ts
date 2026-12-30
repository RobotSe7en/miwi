export type CheckCounts = { passed: number; failed: number }

export interface TaskSpec {
  key: string
  memberId: string
  title: string
  instruction: string
  dependsOn?: string[]
}
export interface TaskWorkspace {
  mode: 'current' | 'isolated'
  branch?: string
  description?: string
}
export interface Delivery {
  summary: string
  commit?: string
  integrated?: boolean
  cleanup: 'pending' | 'done' | 'retained' | 'none'
  notes?: string
}
export interface GroupTask extends Omit<TaskSpec, 'memberId'> {
  workId: string
  batchId: string
  phase: 'work' | 'help' | 'peer_reply' | 'integrate'
  ownerId: string
  planVersion?: number
  boardVersion?: number
  waitingPeer?: {
    messageId: string
    toTaskKey: string
    title: string
    replyId?: string
    answeredBy?: string
  }
  replyFor?: { messageId: string; fromTaskKey: string; title: string; replyId?: string }
  peerAnswer?: { messageId: string; replyId?: string; fromTaskKey: string; text?: string }
  baseBranch?: string
  baseHead?: string
  dirty?: boolean
  multi: boolean
  checks?: CheckCounts[]
  progress?: string
  help?: string
  answer?: string
  workspace?: TaskWorkspace
  delivery?: Delivery
}
