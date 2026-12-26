// Input validation stays in the trusted process. The renderer needs only
// the inferred types and shared recipient selection, never the schema runtime.
import { z } from 'zod'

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
    .object({
      type: z.literal('chat'),
      roomId: id,
      memberId: id,
      text,
      direct: z.boolean().optional(),
    })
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
