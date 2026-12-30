import { z } from 'zod'
import { boardSections } from '../core/board.ts'

const id = z.string().trim().min(1).max(100)
const nonnegative = z.int().nonnegative()
const version = nonnegative.optional()
const messageId = z.string().regex(/^M[1-9]\d*$/)
export const referenceFields = {
  refs: z.array(messageId).min(1).max(12).optional(),
  boardRefs: z.array(id).min(1).max(16).optional(),
  boardVersion: z.int().positive().optional(),
  planVersion: z.int().positive().optional(),
  section: id.optional(),
}
export const contextFields = {
  ...referenceFields,
  context: z.enum(['fresh', 'independent']).optional(),
}
const section = z.enum(Object.keys(boardSections) as (keyof typeof boardSections)[])
const item = z.strictObject({
  id: id.optional(),
  section,
  text: z.string().trim().min(1).max(600),
  sources: z.array(messageId).max(24).optional(),
})
const patch = {
  baseVersion: nonnegative,
  goal: z.string().trim().max(1500).optional(),
  remove: z.array(id).optional(),
  items: z.array(item).max(60).optional(),
}
export const boardEdit = {
  ...patch,
  items: z
    .array(item.extend({ confirmed: z.boolean().optional() }))
    .max(60)
    .optional(),
}
const page = { offset: version, limit: z.int().positive().max(8000).optional() }
const summary = z.string().trim().min(1).max(2000)
const task = z.strictObject({
  key: id,
  memberId: id,
  title: z.string().trim().min(1).max(160),
  instruction: z.string().trim().min(1).max(12000),
  dependsOn: z.array(id).optional(),
})
const peerId = z.string().regex(/^P[1-9]\d*$/)
const body = z.string().min(1).max(64000).regex(/\S/)
const title = z.string().trim().min(1).max(120)
const artifacts = z
  .strictObject({
    branch: summary.optional(),
    commit: summary.optional(),
    files: z.array(summary).max(256).optional(),
  })
  .optional()
export const resourceInputs = {
  notify_peer: z.strictObject({
    kind: z.enum(['contract', 'finding']),
    title,
    body,
    artifacts,
    toTaskKeys: z.array(id).min(1).max(32).optional(),
    supersedes: peerId.optional(),
  }),
  ask_peer: z.strictObject({ toTaskKey: id, title, body, artifacts }),
  read_peer_messages: z.strictObject({
    id: peerId.optional(),
    sinceSeq: version,
    includeAll: z.boolean().optional(),
    ...page,
  }),
  reply_peer_message: z.strictObject({ inReplyTo: peerId, body, artifacts }),
  dispatch_tasks: z.strictObject({
    planVersion: z.int().positive().optional(),
    tasks: z.array(task).min(1).max(64),
  }),
  read_task: z.strictObject({ key: id.optional() }),
  read_delivery: z.strictObject({ key: id.optional() }),
  publish_progress: z.strictObject({ summary }),
  request_help: z.strictObject({ question: summary }),
  report_workspace: z.strictObject({
    mode: z.enum(['current', 'isolated']),
    branch: id.optional(),
    description: summary.optional(),
  }),
  report_delivery: z.strictObject({
    summary,
    commit: z.string().trim().min(1).max(240).optional(),
    integrated: z.boolean().optional(),
    cleanup: z.enum(['pending', 'done', 'retained', 'none']),
    notes: summary.optional(),
  }),
  read_message: z.strictObject({ messageId, ...page }),
  search_discussion: z.strictObject({
    query: z.string().trim().min(1).max(200),
    memberId: id.optional(),
    offset: version,
  }),
  read_session: z.strictObject({ memberId: id, cursor: version, limit: page.limit }),
  read_execution: z.strictObject({ messageId, stepIndex: version, ...page }),
  read_board: z.strictObject({ section: section.optional(), version, ...page }),
  read_plan: z.strictObject({ version, section: id.optional(), ...page }),
  update_board: z.strictObject(patch),
  publish_plan: z.strictObject({
    allowUnresolved: z.boolean().optional(),
    baseVersion: nonnegative,
    boardVersion: nonnegative,
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(120000),
  }),
}
export type ResourceHandlers = {
  [K in keyof typeof resourceInputs]?: (input: z.output<(typeof resourceInputs)[K]>) => string
}
