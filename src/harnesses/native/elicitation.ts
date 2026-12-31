import { z } from 'zod'
import type { NativeQuestion, UserInputReply } from '../../app/public.ts'
import { sensitive } from './prompts.ts'

// Only advertise form mode. Unknown constraints cannot be enforced by the
// question UI, so reject the whole form instead of silently dropping a field.
const name = z.string().min(1)
const label = { title: name.nullish(), description: z.string().nullish(), _meta: z.unknown().optional() }
const values = z.array(name).min(1).nullish()
const choices = z.array(z.strictObject({ const: name, title: name, description: z.string().nullish() })).min(1).nullish()
const field = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('string'), ...label, enum: values, oneOf: choices }),
  z.strictObject({ type: z.literal('boolean'), ...label }),
  z.strictObject({ type: z.literal('array'), ...label,
    items: z.strictObject({ type: z.literal('string').optional(), enum: values, anyOf: choices }),
  }),
])
const schema = z.strictObject({
  ...label,
  type: z.literal('object'),
  properties: z.record(name, field),
  required: z.array(name).nullish(),
})

export function formInput(message: unknown, requestedSchema: unknown) {
  if (typeof message !== 'string' || !message.trim() || sensitive.test(message)) return
  const parsed = schema.safeParse(requestedSchema)
  if (!parsed.success) return
  const { properties, required, title, description } = parsed.data
  if (sensitive.test([title, description].join(' '))) return
  if (required?.some(key => !Object.hasOwn(properties, key))) return
  const questions: NativeQuestion[] = []
  const codes = new Map<string, Map<string, string>>()
  for (const [id, field] of Object.entries(properties)) {
    const { title, description, type } = field
    if (sensitive.test([id, title, description].join(' '))) return
    const options = type === 'array' ? field.items.enum : type === 'string' ? field.enum : ['是', '否']
    const titled = type === 'array' ? field.items.anyOf : type === 'string' ? field.oneOf : undefined
    if ((titled && options) || (type === 'array' && !titled && !options)) return
    const labels = titled?.map(t => ({ label: t.title, description: t.description ?? undefined }))
      ?? options?.map(label => ({ label }))
    if (labels && new Set(labels.map(o => o.label)).size !== labels.length) return
    if (titled) codes.set(id, new Map(titled.map(t => [t.title, t.const])))
    questions.push({
      id, question: description || title || id, header: description ? title ?? undefined : undefined,
      multiple: type === 'array', options: labels, required: !!required?.includes(id), allowText: !labels,
    })
  }
  if (!questions.length) return
  function result(reply: UserInputReply) {
    if (reply.kind !== 'answers') return { action: reply.kind === 'decline' ? 'decline' : 'cancel' }
    const content = Object.fromEntries(Object.entries(reply.answers).filter(([, values]) => values.length)
      .map(([id, values]) => {
        const type = properties[id]!.type
        const raw = values.map(value => codes.get(id)?.get(value) ?? value)
        return [id, type === 'array' ? raw : type === 'boolean' ? raw[0] === '是' : raw[0]]
      }))
    return { action: 'accept', content }
  }
  const canSteer = questions.length > 1 || !questions[0]?.allowText
  return { prompt: { message, questions, canSteer }, result }
}
