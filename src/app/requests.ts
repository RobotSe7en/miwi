import {boardEdit,contextFields} from './group-input.ts'
// Input validation stays in the trusted process. The renderer needs only
// the inferred types and shared recipient selection, never the schema runtime.
import { z } from 'zod'
import { coordinatorNameProblem } from '../core/relay.ts'
import { memberNameProblem } from '../core/routing.ts'

const id = z.string().min(1).max(100)
const name = z.string().trim().min(1).max(56)
const assistantName = z.string().superRefine((raw, ctx) => {
  const message = coordinatorNameProblem(raw)
  if (message) ctx.addIssue({ code: 'custom', message })
}).transform(raw => raw.trim())
const roleName = z.string().superRefine((raw, ctx) => {
  const message = memberNameProblem([], raw)
  if (message) ctx.addIssue({ code: 'custom', message })
}).transform(value => value.trim())
const text = z.string().trim().min(1).max(120000)
const version = z.number().int().positive()
const personaVersion = z.number().int().nonnegative()
const approval = z.string().trim().regex(/^(?!-)[a-zA-Z0-9_.-]{1,32}$/)
const approvalChoice = z.strictObject({ memberId: id, version: personaVersion, approval })
const quotation = z.strictObject({
  entryId: id, version,
  part: z.enum(['text','result']),
  text: z.string().max(120000).refine(value => !!value.trim()),
})
const mention = z.strictObject({ memberId: id, version: personaVersion, start: z.int().nonnegative().optional() })
const path = z.string().trim().min(1).max(4096)
const providerRoles = z.array(z.strictObject({ memberId:id,version:personaVersion })).nonempty()
const assignment = z.strictObject({
  memberId: id,
  duty: roleName.optional(),
})
const ref = { roomId: id, entryId: id, version }
export const commandSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('addMember'),
      leadFor: id.optional(),
      name: roleName,
      driver: z.enum(['acp', 'codex', 'pi', 'claude', 'copilot', 'local']),
      executable: path.optional(),
      args: z.array(z.string()).optional(),
      home: path.optional(),
      model: z.string().optional(),
      canWrite: z.boolean(),
      description: z.string().optional(),
    })
    .strict(),
  z.strictObject({
    type: z.literal('configureProvider'), roles: providerRoles,
    executable: path, home: path.optional(), args: z.array(z.string()).optional(), canWrite: z.boolean(),
  }),
  z.strictObject({ type: z.literal('removeProvider'), roles: providerRoles }),
  z.strictObject({ type: z.literal('createCoordinator'), name: assistantName, leadId: id, projects: z.array(id) }),
  z.strictObject({ type: z.literal('deleteCoordinator'), roomId: id, name: assistantName }),
  z.strictObject({
    type: z.literal('setScope'),
    roomId: id,
    projects: z.array(id),
    name: assistantName.optional(),
    leadId: z.union([id, z.literal('')]).optional(),
    handoverText: text.optional(),
  }),
  z.object({ type: z.literal('archive'), memberId: id, version: personaVersion }).strict(),
  z.strictObject({
    type: z.literal('savePersona'),
    version: personaVersion,
    mode: z.enum(['create', 'edit']),
    memberId: id,
    name: roleName,
    instructions: z.string().trim().max(6000),
    approval: z.union([approval,z.literal('')]).optional(),
    model: z
      .string()
      .trim()
      .max(160)
      .regex(/^(?!-)[^\r\n]*$/)
      .optional(),
    effort: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_.-]{0,32}$/)
      .optional(),
  }),
  z.strictObject({
    type: z.literal('setTeam'),
    roomId: id,
    leadId: z.union([id, z.literal('')]),
    team: z.array(assignment),
    scope: z.enum(['project', 'thread']).optional(),
    rename: z.strictObject({from: z.string().min(1).max(512), to: name}).optional(),
  }),
  z
    .object({
      type: z.literal('createRoom'),
      name,
      path: path.optional(),
      fromRoomId: id.optional(),
      memberId: id.optional(),
      leadId: z.string().optional(),
    })
    .strict(),
  z.strictObject({
    type: z.literal('setChat'),
    roomId: id,
    memberId: id,
    version: z.int().nonnegative(),
    participants: z.array(id).min(1).max(64).optional(),
  }),
  z.object({ type: z.literal('handover'), roomId: id, memberId: id, text }).strict(),
  z.strictObject({
    type: z.literal('renameProject'), roomId: id,
    from: z.string().min(1).max(512), to: name,
  }),
  z.strictObject({
    type: z.literal('renameChat'), roomId: id,
    from: z.string().max(70), title: z.string().trim().max(70).regex(/^[^\r\n]*$/),
  }),
  z.object({ type: z.literal('deleteRoom'), roomId: id }).strict(),
  z.object({ type: z.literal('reconcile'), ...ref }).strict(),
  z.object({ type: z.literal('setLead'), roomId: id, memberId: z.string() }).strict(),
  z
    .object({
      type: z.literal('chat'),
      ...contextFields,
      implement:z.literal(true).optional(),
      roomId: id,
      memberId: id,
      text: z.string().max(120000).refine(value => !!value.trim()),
      direct: z.boolean().optional(),
      contact: z.literal(true).optional(),
      paired: z.literal(true).optional(),
      recipientVersion: personaVersion.optional(),
      mentions: z.array(mention).min(1).max(64).optional(),
      approvals: z.array(approvalChoice).min(1).max(64).optional(),
      groupVersion: personaVersion.optional(),
      quote: quotation.optional(),
    })
    .strict(),
  z.strictObject({type:z.literal('editBoard'),roomId:id,...boardEdit}),
  z.strictObject({type:z.literal('answerTask'),...ref,text:z.string().trim().min(1).max(4000)}),
  z.strictObject({ type: z.literal('skipOpinion'), ...ref }),
  z.object({ type: z.literal('stop'), ...ref }).strict(),
  z.strictObject({ type: z.literal('retry'), ...ref, confirmAccess: z.literal(true).optional(), paired: z.literal(true).optional() }),
  z.strictObject({
    type: z.literal('answerHelp'),
    ...ref,
    text: z.string().trim().min(1).max(4000),
  }),
  z.object({ type: z.literal('resolve'), ...ref }).strict(),
])
export type Command = z.infer<typeof commandSchema>
const requestSchema = z.object({ requestId: z.uuid(), command: commandSchema }).strict()
export type Request = z.infer<typeof requestSchema>

export function parseRequest(value: unknown): Request {
  const request = requestSchema.safeParse(value)
  if (!request.success) throw Error('请检查输入内容和接收成员')
  return request.data
}

const draftId = id.regex(/^[^\0/\\]+$/)
const token = z.strictObject({
  memberId: draftId, version: personaVersion, start: z.int().nonnegative(), end: z.int().positive(),
})
export const storedDraftsSchema = z.record(
  z.string().regex(/^[^\0/\\]{1,100}\0[^\0/\\]{0,100}$/),
  z.strictObject({
    text: z.string(),
    ...contextFields,
    quote: quotation.optional(),
    mentions: z.array(token).optional(),
    groupVersion: personaVersion.optional(),
    recipientId: draftId.optional(),
    recipientVersion: personaVersion.optional(),
    assigned: z.boolean().optional(),
  }).refine(({text,mentions}) => !mentions || mentions.every(({start,end},i) =>
    text[start] === '@' && start + 1 < end && end <= text.length &&
    start >= (mentions[i-1]?.end ?? 0))),
)
export type StoredDrafts = z.infer<typeof storedDraftsSchema>
