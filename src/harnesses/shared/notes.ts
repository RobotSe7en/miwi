import type { NoteKind } from '../../app/public.ts'
import type { stepsFor } from './steps.ts'

// Feed only public display blocks to this accumulator. Adapters determine which
// fields are summaries. Keep separate streams for concurrently reported items.
export function publicNotes(step: ReturnType<typeof stepsFor>) {
  const open = new Map<string, { kind: NoteKind; text: string; part?: number }>()
  function push(id: string, delta: unknown, kind: NoteKind = 'summary', part?: number) {
    if (typeof delta !== 'string' || !delta) return
    const note = open.get(id) ?? { text: '', kind, part }
    if (note.text.length >= 16384) return
    if (note.part !== part) note.text += '\n'
    note.part = part
    note.text = (note.text + delta).slice(0, 16384)
    open.set(id, note)
    if (note.text.trim()) step({ id, kind, state: 'running', message: note.text })
  }
  function finish(id: string, value?: unknown, kind: NoteKind = 'summary') {
    const note = open.get(id)
    open.delete(id)
    const text = typeof value === 'string' && value.trim() ? value : note?.text
    if (text?.trim()) step({ id, kind: note?.kind ?? kind, state: 'done', message: text })
  }
  return { push, finish, flush() { for (const id of open.keys()) finish(id) } }
}

// Adapters without a dedicated summary stream may ask for one short, public
// status line in the normal answer. No second inference and no hidden text.
const prefix = '【工作说明】'
const guide = '处理需要判断或操作的问题时，可以先用一行“【工作说明】”加一句面向用户的简短计划或核对依据，换行后正常作答。不要写内部推理、私下交接或敏感内容。简单寒暄、用户要求仅给答案或指定严格格式时跳过此行。'

export function publicReply(job: import('../../app/ports.ts').Job | undefined, notes: ReturnType<typeof publicNotes>) {
  let checking = !!job?.publicActivity
  let buffer = ''
  let published = 0
  const id = 'display:work-note'
  let split = 0
  // Some clients close a public status line with a tool call instead of a
  // newline, then concatenate the next message with the first in the result.
  function boundary() {
    if (!checking || !published) return
    checking = false
    split = buffer.length
    notes.finish(id)
  }
  function push(delta: string) {
    if (!checking) return job?.onText?.(delta)
    buffer += delta
    if (prefix.startsWith(buffer)) return
    if (!buffer.startsWith(prefix)) {
      checking = false
      return job?.onText?.(buffer)
    }
    const end = buffer.indexOf('\n')
    const line = buffer.slice(prefix.length, end < 0 ? undefined : end)
    const part = line.slice(published)
    if (part) notes.push(id, part, 'update')
    published = line.length
    if (end < 0 && buffer.length < 512) return
    checking = false
    notes.finish(id)
    split = end < 0 ? buffer.length : end + 1
    const body = buffer.slice(split).trimStart()
    if (body) job?.onText?.(body)
  }
  return {
    prompt: job?.publicActivity ? guide + '\n\n' + job.text : job?.text ?? '',
    push,
    boundary,
    finish(text: string) {
      if (checking && published) notes.finish(id)
      if (!job?.publicActivity || !text.startsWith(prefix)) return text
      const offset = split && text.startsWith(buffer.slice(0, split)) ? split : text.indexOf('\n') + 1
      const body = text.slice(offset).trimStart()
      if (!offset || offset > 513 || !body) return text
      if (!published) notes.finish(id, text.slice(prefix.length, offset).trim(), 'update')
      return body
    },
  }
}
