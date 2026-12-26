import { useState } from 'react'
import type { Entry, Member, Room } from '../app/public'
import { Avatar, Dialog, Failure, type Dispatch, useAction } from './controls'

// No direct messages, task payloads or automatic reports go into a lead change.
function summary(room: Room, entries: Entry[]) {
  const recent = entries.findLast(
    (e) =>
      e.kind === 'chat' &&
      e.memberId === room.leadId &&
      e.status === 'done' &&
      !e.direct &&
      !e.originId &&
      !e.question &&
      !e.id.startsWith('report-'),
  )
  const excerpt = (text = '') => (text.length > 480 ? text.slice(0, 480) + '…' : text)
  return [
    '目标　' + excerpt(recent?.text),
    '最近的讨论　' + excerpt(recent?.result),
    '已定事项　',
    '剩余问题　',
    '证据引用　',
  ].join('\n\n')
}

export function Handover({
  room,
  entries,
  to,
  dispatch,
  onClose,
}: {
  room: Room
  entries: Entry[]
  to: Member
  dispatch: Dispatch
  onClose: () => void
}) {
  const { pending, run, error } = useAction()
  const [text, setText] = useState<string>()
  function change(send: boolean) {
    void run(async () => {
      const target = { roomId: room.id, memberId: to.id }
      await dispatch(
        send ? { type: 'handover', ...target, text: text!.trim() } : { type: 'setLead', ...target },
      )
      onClose()
    })
  }
  return (
    <Dialog title="切换主 Agent" onClose={onClose}>
      <div className="identity">
        <Avatar member={to} />
        <div>
          <strong>{to.name}</strong>
          <span>{to.model || to.description}</span>
        </div>
      </div>
      {text === undefined && <p className="hint">已有任务与汇报对象不变。只切换不会发送历史。</p>}
      {text !== undefined && (
        <>
          <label className="field">
            交接摘要
            <textarea
              aria-label="交接摘要"
              rows={9}
              maxLength={120000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <p className="hint">只发送上方摘要。已排除直发与自动汇报，请核对敏感内容。</p>
        </>
      )}
      <Failure error={error} />
      <div className="action-row">
        <button className="btn subtle" onClick={onClose}>
          取消
        </button>
        {text === undefined && (
          <button className="btn secondary" onClick={() => setText(summary(room, entries))}>
            预览交接
          </button>
        )}
        <button
          className={text === undefined ? 'btn primary' : 'btn secondary'}
          disabled={pending}
          onClick={() => change(false)}
        >
          只切换
        </button>
        {text !== undefined && (
          <button
            className="btn primary"
            disabled={pending || !text.trim()}
            onClick={() => change(true)}
          >
            切换并发送
          </button>
        )}
      </div>
    </Dialog>
  )
}
