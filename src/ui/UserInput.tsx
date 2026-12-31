import { useId, useState } from 'react'
import type { UserInputReply } from '../app/public'
import { Failure, useAction } from './controls'
import { MessageCircleQuestion } from './icons'
import type { Live } from './live'

type Field = { selected: string[]; text: string }

export function UserInput({
  request,
  sender,
}: {
  request: NonNullable<Live['userInput']>
  sender: string
}) {
  const { entryId, requestId, prompt } = request
  const { questions } = prompt
  const prefix = useId()
  const { run, pending, error } = useAction()
  const [fields, setFields] = useState<Field[]>(() =>
    questions.map(() => ({ selected: [], text: '' })),
  )
  const answers = Object.fromEntries(
    questions.flatMap(({ id }, i) => {
      const { selected, text } = fields[i]!
      const custom = text.trim()
      const values = custom && !selected.includes(custom) ? [...selected, custom] : selected
      return values.length ? [[id, values] as const] : []
    }),
  )
  const ready = questions.every((q) => q.required === false || Object.hasOwn(answers, q.id))

  function respond(reply: UserInputReply) {
    void run(() => window.room.respond(entryId, reply, requestId))
  }

  return (
    <form
      className="user-input"
      aria-label={'回复' + sender}
      onSubmit={(event) => {
        event.preventDefault()
        if (ready) respond({ kind: 'answers', answers })
      }}
    >
      <strong tabIndex={-1}>
        <MessageCircleQuestion size={17} />
        {sender} 的提问
      </strong>
      {prompt.message && <p>{prompt.message}</p>}
      {questions.map((q, i) => {
        const { selected, text } = fields[i]!
        const update = (field: Field) => setFields(fields.with(i, field))
        const name = prefix + '-' + i
        return (
          <fieldset key={q.id} disabled={pending}>
            <legend>
              {q.header && <small>{q.header}</small>}
              {q.question}
              {q.multiple && <span>可多选</span>}
              {q.required === false && <span>选填</span>}
            </legend>
            {q.options?.map(({ label, description }, index) => (
              <label key={label}>
                <input
                  type={q.multiple ? 'checkbox' : 'radio'}
                  name={name}
                  value={label}
                  aria-label={label}
                  aria-describedby={description ? name + '-' + index : undefined}
                  checked={selected.includes(label)}
                  onChange={(event) => {
                    if (!q.multiple) return update({ selected: [label], text: '' })
                    update({
                      selected: event.target.checked
                        ? [...selected, label]
                        : selected.filter((value) => value !== label),
                      text,
                    })
                  }}
                />
                <span>
                  {label}
                  {description && <small id={name + '-' + index}>{description}</small>}
                </span>
              </label>
            ))}
            {(!q.options?.length || q.allowText) && (
              <textarea
                rows={2}
                maxLength={120000}
                aria-label={questions.length === 1 ? '答复' : '答复 ' + (i + 1)}
                placeholder={q.options?.length ? '自定义答复' : '输入答复'}
                value={text}
                onChange={(event) =>
                  update({ selected: q.multiple ? selected : [], text: event.target.value })
                }
              />
            )}
            {q.required === false && !q.multiple && !!selected.length && (
              <button
                className="btn subtle"
                type="button"
                onClick={() => update({ selected: [], text })}
              >
                清除选择
              </button>
            )}
          </fieldset>
        )
      })}
      <Failure error={error} />
      <div className="action-row">
        <button
          className="btn subtle"
          disabled={pending}
          type="button"
          onClick={() => respond({ kind: 'cancel' })}
        >
          取消
        </button>
        <button
          className="btn secondary"
          disabled={pending}
          type="button"
          onClick={() => respond({ kind: 'decline' })}
        >
          拒绝
        </button>
        <button className="btn primary" disabled={pending || !ready} type="submit">
          答复并继续
        </button>
      </div>
    </form>
  )
}
