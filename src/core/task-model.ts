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
  phase: 'work' | 'help' | 'integrate'
  ownerId: string
  planVersion?: number
  baseBranch?: string
  baseHead?: string
  dirty?: boolean
  multi: boolean
  progress?: string
  help?: string
  answer?: string
  workspace?: TaskWorkspace
  delivery?: Delivery
}
