import { type RefObject, useState } from 'react'
import {
  ArrowUp,
  AtSign,
  ChevronDown,
  ClipboardPlus,
  Paperclip,
  X,
  FileSpreadsheet,
  ListTree,
  ScanLine,
} from 'lucide-react'
import { mentions } from './mentions'
import type { Member, Room } from '../app/public'
import { Avatar, type Dispatch, Failure, useAction } from './controls'

const example = '导出 CSV 时只保留筛选结果，保留中文表头，空结果也显示表头。'
const starters = [
  { label: '制定方案', icon: ListTree, prompt: '请先梳理需求并给出实施方案，暂不修改代码。\n' },
  { label: '复核代码', icon: ScanLine, prompt: '请复核以下代码，优先指出影响正确性的问题。\n' },
  { label: 'CSV 导出示例', icon: FileSpreadsheet, prompt: example },
]

type Props = {
  starter: boolean
  room: Room
  input: RefObject<HTMLTextAreaElement | null>
  members: Member[]
  recipient?: Member
  text: string
  direct: boolean
  busy: boolean
  onChange: (text: string, to?: string) => void
  onSent: () => void
  onTask: () => void
  dispatch: Dispatch
}

export function Composer({
  room,
  starter,
  input,
  members,
  recipient,
  text,
  direct,
  busy,
  onChange,
  onTask,
  onSent,
  dispatch,
}: Props) {
  const { pending, run, error } = useAction()
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(0)
  const { matches, ambiguous, body } = mentions(text, room, members)
  const target = direct ? recipient?.id : undefined
  const tooLong = text.length > 120000

  function pick(member: Member) {
    onChange(body, member.id)
    setOpen(false)
    input.current?.focus()
  }

  function updateText(value: string) {
    const found = mentions(value, room, members)
    onChange(found.pick ? found.body : value, found.pick ?? target)
    setOpen(found.prefix || found.ambiguous)
    setCursor(found.ambiguous ? -1 : 0)
  }

  function send() {
    if (ambiguous) {
      setOpen(true)
      return
    }
    if (!text.trim() || pending || tooLong || !recipient) return
    void run(async () => {
      await dispatch({
        type: 'chat',
        memberId: recipient.id,
        roomId: room.id,
        direct,
        text: text.trim(),
      })
      onChange('', direct ? recipient.id : undefined)
      onSent()
      input.current?.focus()
    })
  }

  return (
    <footer>
      <div className="footer-inner">
        <Failure error={error || (tooLong ? '消息超过 12 万字，请精简后发送。' : '')} />
        <div
          className="composer"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
          }}
        >
          {open && (
            <div className="mention-list" id="members" role="listbox" aria-label="选择收件人">
              {ambiguous && <p className="hint">有多个匹配，请选择收件人。</p>}
              {matches.map(({ member, roles }, i) => (
                <button
                  id={'member-' + i}
                  key={member.id}
                  role="option"
                  aria-selected={cursor === i}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(member)}
                >
                  <Avatar member={member} />
                  <span className="truncate">{member.name}</span>
                  <small className="truncate">
                    {member.model || roles.join(' / ') || member.description}
                  </small>
                </button>
              ))}
              {!matches.length && <p className="hint">没有匹配的成员。按 Esc 保留原文。</p>}
            </div>
          )}
          <textarea
            aria-label="消息"
            ref={input}
            rows={2}
            maxLength={120000}
            readOnly={pending}
            aria-controls={open ? 'members' : undefined}
            aria-activedescendant={open && matches[cursor] ? 'member-' + cursor : undefined}
            placeholder={recipient ? '发消息，按 @ 选择成员' : '按 @ 选择成员'}
            value={text}
            onChange={(e) => updateText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (open && e.key === 'Escape') {
                setOpen(false)
                return
              }
              if (open && matches.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault()
                const next =
                  cursor < 0
                    ? e.key === 'ArrowDown'
                      ? 0
                      : matches.length - 1
                    : (cursor + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length
                setCursor(next)
                document.getElementById('member-' + next)?.scrollIntoView({ block: 'nearest' })
              }
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                (!window.room.mobile || open || e.ctrlKey || e.metaKey)
              ) {
                e.preventDefault()
                if (open) {
                  const choice = matches[cursor]
                  if (choice) pick(choice.member)
                } else send()
              }
            }}
          />
          <div className="compose-actions">
            <button
              className={'recipient' + (direct ? ' direct' : '')}
              aria-label={'收件人 ' + (recipient?.name ?? '未指定')}
              aria-expanded={open}
              aria-haspopup="listbox"
              onClick={() => {
                setOpen(!open)
                setCursor(ambiguous ? -1 : 0)
                input.current?.focus()
              }}
            >
              <AtSign size={16} />
              <span className="truncate">{recipient?.name ?? '选择成员'}</span>
              {direct && <span className="direct-flag">直发</span>}
              <ChevronDown size={13} />
            </button>
            {direct && room.leadId && (
              <button
                className="icon"
                title="恢复发给主 Agent"
                aria-label="恢复发给主 Agent"
                onClick={() => {
                  onChange(text)
                  setOpen(false)
                  input.current?.focus()
                }}
              >
                <X size={14} />
              </button>
            )}
            {!window.room.mobile && room.project && (
              <button
                className="icon"
                title="把所选文件内容插入消息，发送前可编辑"
                aria-label="添加文件内容"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    const extra = await window.room.pickContext(room.id)
                    if (extra) onChange([text, extra].filter(Boolean).join('\n\n'), target)
                    input.current?.focus()
                  })
                }
              >
                <Paperclip size={16} />
              </button>
            )}
            {busy && <span className="busy">忙碌，消息将排队</span>}
            <button className="btn subtle create-task" disabled={pending || ambiguous} onClick={onTask}>
              <ClipboardPlus size={16} />
              新建任务
            </button>
            <button
              className="primary send"
              title={window.room.mobile ? '发送' : 'Enter 发送 · Shift + Enter 换行'}
              aria-label="发送"
              disabled={!recipient || !text.trim() || tooLong || pending || ambiguous}
              onClick={send}
            >
              <ArrowUp size={19} />
            </button>
          </div>
        </div>
        {starter && (
          <div className="starters">
            {!text &&
              starters.map(({ label, icon: Icon, prompt }) => (
                <button
                  key={label}
                  className="example"
                  aria-label={prompt === example ? '试试 CSV 导出示例' : label}
                  onClick={() => {
                    onChange(prompt, target)
                    input.current?.focus()
                  }}
                >
                  <Icon size={16} />
                  {label}
                </button>
              ))}
          </div>
        )}
      </div>
    </footer>
  )
}
