import { useState } from 'react'
import { ArrowRight } from './icons'
import { affectedRelays, affectedHandoffs, type Entry, type Member, type Room } from '../app/public'
import { Avatar, Select, Dialog, SettingsPane, Failure, type Dispatch, useAction } from './controls'
import { handoverSources, handoverText, heading } from './workspace-view'

export function Handover({
  room,
  threadOnly,
  projects,
  name,
  entries,
  lead,
  to,
  blocked,
  dispatch,
  onClose,
}: {
  room: Room
  threadOnly?: boolean
  projects?: string[]
  name?: string
  entries: Entry[]
  lead?: Member
  to: Member | null
  blocked?: string
  dispatch: Dispatch
  onClose: () => void
}) {
  const { pending, run, error } = useAction()
  const [attach, setAttach] = useState(false)
  // Keep the preview fixed if a new reply arrives while the user edits it.
  const [sources] = useState(() => handoverSources(room, lead, entries))
  const [sourceId, pick] = useState(sources[0]?.id ?? '')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const text = drafts[sourceId] ?? handoverText(sources.find((e) => e.id === sourceId))
  const edited = Object.entries(drafts).some(
    ([id, value]) => value !== handoverText(sources.find((e) => e.id === id)),
  )
  const memberId = to?.id ?? ''
  const coordinator = room.kind === 'coordinator'
  const title = coordinator
    ? to
      ? '更换助理角色'
      : '取消助理角色'
    : (to ? '更换' : '取消') + (threadOnly ? '聊天负责人' : '项目负责人')
  const empty = coordinator ? '未指定角色' : '手动选择成员'
  const affected = coordinator
    ? affectedRelays(entries, room, memberId, projects ?? room.coordinated ?? [])
    : affectedHandoffs(entries, [room], { ...room, leadId: memberId })

  function change() {
    if (blocked) return
    void run(async () => {
      const target = { roomId: room.id, memberId }
      const summary = attach && to ? text.trim() : undefined
      if (projects) {
        await dispatch({
          type: 'setScope',
          roomId: room.id,
          projects,
          name,
          leadId: memberId,
          handoverText: summary,
        })
      } else {
        await dispatch(
          summary ? { type: 'handover', ...target, text: summary } : { type: 'setLead', ...target },
        )
      }
      onClose()
    })
  }

  const Container = coordinator ? SettingsPane : Dialog
  return (
    <Container title={title} onClose={onClose} changed={edited}>
      <div className="identity lead-route">
        {lead && <Avatar member={lead} />}
        <strong className="truncate" title={lead?.name}>
          {lead?.name || empty}
        </strong>
        <ArrowRight size={16} />
        {to && <Avatar member={to} />}
        <strong className="truncate" title={to?.name}>
          {to?.name || empty}
        </strong>
      </div>
      {to && (
        <label className="tick">
          <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
          附带交接摘要
        </label>
      )}
      {to && attach && (
        <>
          {sources.length > 0 && (
            <label className="field">
              来源
              <Select aria-label="摘要来源" value={sourceId} onChange={(e) => pick(e.target.value)}>
                {sources.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {heading(entry.text).slice(0, 88) || '讨论'}
                  </option>
                ))}
                <option value="">自行填写</option>
              </Select>
            </label>
          )}
          <label className="field">
            交接摘要
            <textarea
              aria-label="交接摘要"
              rows={7}
              maxLength={120000}
              value={text}
              onChange={(e) => setDrafts({ ...drafts, [sourceId]: e.target.value })}
            />
          </label>
        </>
      )}
      <div className="settings-submit">
        {blocked && (
          <p role="alert" className="note warning">
            {blocked}
          </p>
        )}
        {!blocked && affected > 0 && (
          <p role="status" className="note warning">
            更换后，{affected} 项任务的后续消息将不再转发。正在执行的任务会继续。
          </p>
        )}
        <Failure error={error} />
        <div className="action-row">
          <button className="btn subtle" disabled={pending} onClick={onClose}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={!!blocked || pending || (attach && !text.trim())}
            onClick={change}
          >
            {to
              ? attach
                ? '更换并发送摘要'
                : '仅更换'
              : coordinator
                ? '不再指定'
                : '改为手动选择成员'}
          </button>
        </div>
      </div>
    </Container>
  )
}
