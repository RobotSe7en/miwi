import { useState } from 'react'
import { type Member, type Room, labelsFor } from '../app/public'
import {
  Avatar,
  Dialog,
  Failure,
  MemberSelect,
  useAction,
  useMemberName,
  type Dispatch,
} from './controls'
import { UserRoundPlus } from './icons'

export function ChatTrigger({
  room,
  members,
  open,
}: {
  room: Room
  members: Member[]
  open: () => void
}) {
  const ids = room.chat?.participants
  const participants = ids?.flatMap((id) => members.find((m) => m.id === id) ?? [])
  if (!participants)
    return (
      <button className="icon" title="发起群聊" aria-label="发起群聊" onClick={open}>
        <UserRoundPlus size={18} />
      </button>
    )
  const owner = participants.find((m) => m.id === room.chat?.memberId)
  const roster = owner ? [owner, ...participants.filter((m) => m !== owner)] : participants
  const description = owner && '群负责人 ' + owner.name
  return (
    <button
      className="chat-roster"
      aria-label="群聊成员"
      aria-description={description}
      title={[description, roster.map((m) => m.name).join('、')].filter(Boolean).join('\n')}
      onClick={open}
    >
      {roster.slice(0, 3).map((m) => (
        <Avatar member={m} key={m.id} />
      ))}
      {participants.length > 3 && <span>+{participants.length - 3}</span>}
    </button>
  )
}

export function ChatMembers({
  room,
  members,
  current,
  dispatch,
  close,
  saved,
}: {
  room: Room
  members: Member[]
  current?: Member
  dispatch: Dispatch
  close: () => void
  saved: (member: Member) => void
}) {
  const { run, pending, error } = useAction()
  const [original] = useState(room.chat)
  const group = !!original?.participants
  const [selected, setSelected] = useState(
    () =>
      new Set(
        (original?.participants ?? (current ? [current.id] : [])).filter((id) =>
          members.some((m) => id === m.id),
        ),
      ),
  )
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState(group ? original?.memberId : current?.id)
  const matches = members.filter((member) =>
    [member.name, ...labelsFor(room, member.id), member.model].some((name) =>
      name?.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  )
  const short = useMemberName(true)
  const preferred =
    current && selected.has(current.id) ? current : members.find((m) => selected.has(m.id))
  const single = group && selected.size === 1
  const ownerId = single ? undefined : chosen && selected.has(chosen) ? chosen : preferred?.id
  const changed =
    !group ||
    ownerId !== original?.memberId ||
    selected.size !== original?.participants?.length ||
    original?.participants?.some((id) => !selected.has(id))
  const valid = !pending && changed && (single || selected.size >= 2) && selected.size <= 64
  return (
    <Dialog title={group ? '群聊成员' : '发起群聊'} onClose={close}>
      <form
        className="chat-members"
        onSubmit={(event) => {
          event.preventDefault()
          if (!preferred || !valid) return
          void run(async () => {
            await dispatch({
              type: 'setChat',
              roomId: room.id,
              memberId: ownerId ?? preferred.id,
              participants: [...selected],
              version: original?.version ?? 0,
            })
            saved(members.find((m) => m.id === ownerId) ?? preferred)
          })
        }}
      >
        <div className="preferences">
          <MemberSelect
            title={single ? '收件人' : '群负责人'}
            members={members.filter((m) => selected.has(m.id))}
            empty={selected.size ? undefined : '未选择'}
            disabled={pending || selected.size < 2}
            value={ownerId ?? preferred?.id ?? ''}
            onChange={setChosen}
          />
        </div>
        {members.length > 7 && (
          <input
            type="search"
            aria-label="查找角色"
            placeholder="查找角色"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        <div className="chat-choices">
          {matches.map((member) => (
            <label key={member.id} title={member.name}>
              <Avatar member={member} />
              <span className="truncate">{short(member)}</span>
              <input
                aria-label={member.name}
                type="checkbox"
                checked={selected.has(member.id)}
                onChange={(e) => {
                  const next = new Set(selected)
                  if (e.target.checked) next.add(member.id)
                  else next.delete(member.id)
                  setSelected(next)
                }}
              />
            </label>
          ))}
          {!matches.length && <p role="status">未找到角色</p>}
        </div>
        <Failure error={error} />
        <div className="action-row">
          <button type="button" className="btn subtle" onClick={close}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={!valid}>
            {single ? '改为单聊' : group ? '保存' : '发起群聊'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
