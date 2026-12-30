export const boardSections = {
  requirement: '用户要求',
  proposal: '成员方案',
  agreement: '一致意见',
  dispute: '分歧点',
  question: '待解决问题',
  decision: '决定',
  ruled_out: '已排除路径',
}
export const prefixes = {
  requirement: 'R',
  proposal: 'P',
  agreement: 'A',
  dispute: 'D',
  question: 'Q',
  decision: 'C',
  ruled_out: 'X',
}
export type BoardSection = keyof typeof boardSections
export interface BoardItem {
  id: string
  section: BoardSection
  text: string
  sources?: string[]
  confirmed?: boolean
  author: string
}
export interface GroupBoard {
  version: number
  goal: string
  goalByUser?: boolean
  items: BoardItem[]
  counters: Partial<Record<BoardSection, number>>
  at: number
  author: string
}
export interface PublishedPlan {
  version: number
  boardVersion: number
  title: string
  body: string
  author: string
  at: number
}
export interface BoardChange {
  baseVersion: number
  goal?: string
  items?: (Pick<BoardItem, 'section' | 'text' | 'sources' | 'confirmed'> & { id?: string })[]
  remove?: string[]
}
