import { useRef } from 'react'
import { LoaderCircle, Square } from './icons'
import { discussionId, type Entry, type Member } from '../app/public'
import { Avatar } from './controls'

const square = <Square size={14} fill="currentColor" strokeWidth={1} />
const spinner = <LoaderCircle size={17} className="spin" />
export type ActiveRun = { entry: Entry; member: Member; subject?: string }

// Stopping always addresses an executing turn. Editing a draft, selecting
// another recipient, or receiving a handoff cannot redirect this action.
export function StopControl({
  active,
  recipientId,
  pending,
  onStop,
}: {
  active: ActiveRun[]
  recipientId?: string
  pending: boolean
  onStop: (entry: Entry) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const choices = [
    ...new Map(active.map((run) => [run.entry.task?.batchId ?? discussionId(run.entry) ?? run.entry.id, run])).values(),
  ]
  const target = choices.length === 1 ? choices[0] : undefined
  const targetName = target && recipientId && recipientId !== target.member.id
    ? target.entry.task?'本批实施':discussionId(target.entry) ? '本轮讨论' : target.member.name
    : undefined
  const waiting = pending || choices.every(({ entry }) => entry.status === 'stopping')
  const label = waiting ? '正在停止' : '停止'
  const description = target
    ? label + (target.entry.task?'本批实施':discussionId(target.entry) ? '本轮讨论' : ' ' + target.member.name)
    : '选择要停止的回复'
  function stop(entry: Entry) {
    list.current?.hidePopover()
    if (entry.status === 'running') onStop(entry)
  }
  return (
    <>
      <button
        type="button"
        className="stop-control"
        aria-label={label}
        aria-description={description}
        title={description}
        disabled={waiting}
        popoverTarget={!target ? 'stop-options' : undefined}
        onClick={(e) => {
          // A double click on Send should not immediately interrupt the new run.
          if (e.detail > 1) e.preventDefault()
          else if (target) stop(target.entry)
        }}
      >
        {waiting ? spinner : square}
        {targetName && <span className="truncate">{targetName}</span>}
      </button>
      {!target && (
        <div popover="auto" id="stop-options" className="stop-options" ref={list}>
          <p>停止哪条回复？</p>
          {choices.map(({ entry, member, subject }) => (
            <button
              key={entry.id}
              disabled={entry.status !== 'running'}
              aria-label={
                (entry.status === 'stopping' ? '正在停止' : '停止') +
                (subject ? '讨论 ' + subject : discussionId(entry) ? '本轮讨论' : ' ' + member.name)
              }
              title={subject}
              onClick={() => stop(entry)}
            >
              <Avatar member={member} />
              <span className="truncate">
                {subject ? '讨论 · ' + subject : discussionId(entry) ? '本轮讨论' : member.name}
              </span>
              {entry.status === 'stopping' ? spinner : square}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
