import { useState } from 'react'
import { CornerDownRight } from './icons'
import type { Entry } from '../app/public'
import { Dialog, Failure, useAction, type Dispatch } from './controls'

// A pending decision belongs to a specific handoff. Keep it independent of
// the ordinary composer and any unsent messages or quoted replies there.
export function HelpReply({
  entry,
  sender,
  question,
  dispatch,
}: {
  entry: Entry
  sender: string
  question: string
  dispatch: Dispatch
}) {
  const [open, setOpen] = useState(false)
  const [answer, setAnswer] = useState('')
  const { pending, error, run } = useAction()
  const title = entry.task ? '回复解除阻塞' : '回复' + sender
  const close = () => {
    if (!pending) setOpen(false)
  }
  return (
    <>
      <button className="btn secondary help-reply" type="button" onClick={() => setOpen(true)}>
        <CornerDownRight size={15} />
        {title}
      </button>
      {open && (
        <Dialog title={title} onClose={close}>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (!answer.trim()) return
              void run(async () => {
                await dispatch({
                  type: entry.task ? 'answerTask' : 'answerHelp',
                  roomId: entry.roomId,
                  entryId: entry.id,
                  version: entry.version,
                  text: answer.trim(),
                })
                setOpen(false)
              })
            }}
          >
            <p className="help-question wrap">{question}</p>
            <label className="field">
              答复
              <textarea
                aria-label="答复"
                maxLength={4000}
                rows={3}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                disabled={pending}
              />
            </label>
            <Failure error={error} />
            <div className="action-row">
              <button type="button" className="btn subtle" onClick={close} disabled={pending}>
                取消
              </button>
              <button className="btn primary" disabled={!answer.trim() || pending}>
                答复并继续
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}
