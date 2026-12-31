// Input validation stays in the trusted process. The renderer needs only
// the inferred types and shared recipient selection, never the schema runtime.
import { z } from 'zod'
import { coordinatorNameProblem } from '../core/rooms.ts'
import { memberNameProblem } from '../core/routing.ts'

const id = z.string().min(1).max(100)
const name = z.string().trim().min(1).max(56)
const assistantName = z
  .string()
  .superRefine((raw, ctx) => {
    const message = coordinatorNameProblem(raw)
    if (message) ctx.addIssue({ code: 'custom', message })
  })
  .transform((raw) => raw.trim())
const roleName = z
  .string()
  .superRefine((raw, ctx) => {
    const message = memberNameProblem([], raw)
    if (message) ctx.addIssue({ code: 'custom', message })
  })
  .transform((value) => value.trim())
export const modelName = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^(?!-)[^\r\n]+$/)
const paired = z.enum(['main', 'all']).optional()
const text = z.string().trim().min(1).max(120000)
const inputReply = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text }),
  z.strictObject({ kind: z.literal('answers'), answers: z.record(
    z.string().min(1), z.array(z.string().max(120000).refine(value => !!value.trim())),
  ) }),
  z.strictObject({ kind: z.literal('decline') }),
  z.strictObject({ kind: z.literal('cancel') }),
])

export function parseUserInputReply(raw: unknown) {
  const reply = inputReply.safeParse(raw)
  if (!reply.success) throw Error('请检查答复内容')
  return reply.data
}

const version = z.number().int().positive()
const personaVersion = z.number().int().nonnegative()
export const approval = z
  .string()
  .trim()
  .regex(/^(?!-)[a-zA-Z0-9_.-]{1,32}$/)
const approvalChoice = z.strictObject({ memberId: id, version: personaVersion, approval })
const quotation = z.strictObject({
  entryId: id,
  version,
  part: z.enum(['text', 'result']),
  text: z
    .string()
    .max(120000)
    .refine((value) => !!value.trim()),
})
const mention = z.strictObject({
  memberId: id,
  version: personaVersion,
  start: z.int().nonnegative().optional(),
})
const path = z.string().trim().min(1).max(4096)
const providerRoles = z.array(z.strictObject({ memberId: id, version: personaVersion })).nonempty()
const assignment = z.strictObject({
  memberId: id,
  duty: roleName.optional(),
})
const ref = { roomId: id, entryId: id, version }
export const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('addMember'),
    leadFor: id.optional(),
    name: roleName,
    driver: z.enum(['acp', 'codex', 'pi', 'claude', 'copilot', 'local']),
    executable: path.optional(),
    args: z.array(z.string()).optional(),
    home: path.optional(),
    model: modelName.optional(),
    canWrite: z.boolean(),
    description: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal('configureProvider'),
    roles: providerRoles,
    executable: path,
    home: path.optional(),
    args: z.array(z.string()).optional(),
    canWrite: z.boolean(),
  }),
  z.strictObject({ type: z.literal('removeProvider'), roles: providerRoles }),
  z.strictObject({
    type: z.literal('createCoordinator'),
    name: assistantName,
    leadId: id,
    projects: z.array(id),
  }),
  z.strictObject({ type: z.literal('deleteCoordinator'), roomId: id, name: assistantName }),
  z.strictObject({
    type: z.literal('setScope'),
    roomId: id,
    projects: z.array(id),
    name: assistantName.optional(),
    leadId: z.union([id, z.literal('')]).optional(),
    handoverText: text.optional(),
  }),
  z.strictObject({ type: z.literal('archive'), memberId: id, version: personaVersion }),
  z.strictObject({
    type: z.literal('savePersona'),
    version: personaVersion,
    mode: z.enum(['create', 'edit']),
    memberId: id,
    name: roleName,
    instructions: z.string().trim().max(6000),
    approval: z.union([approval, z.literal('')]).optional(),
    model: modelName.optional(),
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
    scope: z.literal('project').optional(),
    rename: z.strictObject({ from: z.string().min(1).max(512), to: name }).optional(),
  }),
  z.strictObject({
    type: z.literal('createRoom'),
    name,
    path: path.optional(),
    fromRoomId: id.optional(),
    dm: z.literal(true).optional(),
    memberId: id.optional(),
    leadId: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal('setChat'),
    roomId: id,
    newChatId: z.uuid().optional(),
    memberId: id,
    version: z.int().nonnegative(),
    participants: z.array(id).min(1).max(64).optional(),
  }),
  z.strictObject({ type: z.literal('handover'), roomId: id, memberId: id, text }),
  z.strictObject({
    type: z.literal('renameProject'),
    roomId: id,
    from: z.string().min(1).max(512),
    to: name,
  }),
  z.strictObject({
    type: z.literal('renameChat'),
    roomId: id,
    from: z.string().max(70),
    title: z
      .string()
      .trim()
      .max(70)
      .regex(/^[^\r\n]*$/),
  }),
  z.strictObject({ type: z.literal('deleteRoom'), roomId: id }),
  z.strictObject({ type: z.literal('deleteProject'), roomId: id, revision: z.int().nonnegative() }),
  z.strictObject({
    type: z.literal('deleteChat'),
    roomId: id,
    version: z.int().nonnegative(),
    latest: z.strictObject({ id, version }).optional(),
    title: z.string().max(70).optional(),
    noteVersion: version.optional(),
  }),
  z.strictObject({ type: z.literal('reconcile'), ...ref }),
  z.strictObject({ type: z.literal('setLead'), roomId: id, memberId: z.string() }),
  z.strictObject({
    type: z.literal('chat'),
    newChatId: z.uuid().optional(),
    allowWrite: z.boolean().optional(),
    fresh: z.boolean().optional(),
    roomId: id,
    memberId: id,
    text: z
      .string()
      .max(120000)
      .refine((value) => !!value.trim()),
    paired,
    recipientVersion: personaVersion.optional(),
    mentions: z.array(mention).min(1).max(64).optional(),
    approvals: z.array(approvalChoice).min(1).max(64).optional(),
    chatVersion: personaVersion.optional(),
    quote: quotation.optional(),
  }),
  z.strictObject({
    type: z.literal('updateNote'),
    roomId: id,
    baseVersion: personaVersion,
    body: z.string().max(8000),
    locked: z.string().max(4000).optional(),
  }),
  z.strictObject({ type: z.literal('skipEntry'), ...ref }),
  z.strictObject({ type: z.literal('stop'), ...ref }),
  z.strictObject({
    type: z.literal('retry'),
    ...ref,
    confirmAccess: z.literal(true).optional(),
    paired,
  }),
  z.strictObject({ type: z.literal('resolve'), ...ref }),
])
export type Command = z.infer<typeof commandSchema>
const requestSchema = z.strictObject({ requestId: z.uuid(), command: commandSchema })
export type Request = z.infer<typeof requestSchema>

export function parseRequest(value: unknown): Request {
  const request = requestSchema.safeParse(value)
  if (!request.success) throw Error('请检查输入内容和接收成员')
  return request.data
}
