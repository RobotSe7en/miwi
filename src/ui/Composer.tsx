import { useLayoutEffect, useMemo, useRef, type RefObject, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  ArrowUp,
  Check,
  ChevronRight,
  X,
  Maximize2,
  Minimize2,
  Paperclip,
  FolderOpen,
  KeyboardOff,
} from './icons'
import { StopControl, type ActiveRun } from './StopControl'
import { PermissionPicker, type PickPermission } from './PermissionPicker'
import { explicitApprovals, type PermissionRow } from './permissions'
import { MarkedText } from './MarkedText'
import { chatSubmission, hasMessage, type Draft } from './drafts'
import { choices, composingInput, insertMention, editMentions, mentionAt } from './mentions'
import { isCoordinator, authorName, projectUnavailable } from '../app/public'
import type { Entry, Member, Room } from '../app/public'
import {
  useMemberName,
  NameLabel,
  Avatar,
  type Dispatch,
  Failure,
  useAction,
  errorMessage,
} from './controls'

type Props = {
  onSettings: () => void
  onOpen?: () => void
  room: Room
  input: RefObject<HTMLTextAreaElement | null>
  members: Member[]
  quoteSource?: Entry
  recipient?: Member
  mentioned?: Member
  groupOwner?: Member
  permissions: PermissionRow[]
  onPermission: PickPermission
  draft: Draft
  direct: boolean
  contact?: boolean
  toGroup: boolean
  switching?: boolean
  active: ActiveRun[]
  blocker?: Entry
  problem?: string
  onConfirm?: () => void
  onPick: (member: Member) => void
  onChange: (draft: Draft) => void
  onSent: (toGroup: boolean, stillHere: boolean) => boolean
  onDirectoryError?: () => void
  directoryBlocked: boolean
  removeQuote: () => void
  dispatch: Dispatch
}

export function Composer({
  room,
  onOpen,
  onSettings,
  input,
  members,
  recipient,
  mentioned,
  groupOwner,
  draft,
  quoteSource,
  direct,
  contact,
  toGroup,
  switching,
  problem,
  onConfirm,
  onPick,
  active,
  blocker,
  onChange,
  directoryBlocked,
  permissions,
  onPermission,
  onDirectoryError,
  removeQuote,
  onSent,
  dispatch,
}: Props) {
  const { text, quote } = draft
  const { pending, run, error } = useAction()
  const composing = useRef(false)
  const master = isCoordinator(room)
  const fixed = master ? recipient : (groupOwner ?? mentioned)
  const displayed = fixed ?? recipient
  const destinationLabel = groupOwner ? '群负责人' : toGroup ? '群聊' : ''
  const fixedName = fixed && [destinationLabel, fixed.name].filter(Boolean).join(' ')
  const groupChat =
    groupOwner && !window.room.mobile && room.chat?.participants ? room.chat : undefined
  const stopping = useAction()
  const [stopId, setStopId] = useState<string>()
  const stopError =
    stopping.error && active.some(({ entry }) => entry.id === stopId) ? stopping.error : ''
  function stop(entry: Entry) {
    setStopId(entry.id)
    void stopping.run(async () => {
      await dispatch({
        type: 'stop',
        roomId: entry.roomId,
        entryId: entry.id,
        version: entry.version,
      })
    })
  }
  const short = useMemberName()
  const wide = useMemberName(true)
  const quotedMember = quoteSource && members.find((m) => m.id === quoteSource.memberId)
  const quotedName =
    quote?.part === 'text'
      ? (quoteSource?.post?.sender?.name ?? '我')
      : quoteSource && quotedMember
        ? authorName(quotedMember, quoteSource)
        : quoteSource?.actor?.name
  const [menu, setMenu] = useState<'mention' | 'role' | { ownerVersion: number }>()
  const [caret, setCaret] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [cursor, setCursor] = useState(0)
  const mirror = useRef<HTMLDivElement>(null)
  // Keep native selection, undo and IME in the textarea. The underlay only paints
  // the explicit mention backgrounds, using the same line breaks and scroll.
  const marked = !!draft.mentions?.length
  useLayoutEffect(() => {
    const control = input.current
    const underlay = mirror.current
    if (!control || !underlay) return
    const sync = () => {
      underlay.style.width = control.clientWidth + 'px'
      underlay.scrollTop = control.scrollTop
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(control)
    control.addEventListener('scroll', sync)
    return () => {
      observer.disconnect()
      control.removeEventListener('scroll', sync)
    }
  }, [input, marked])
  const query =
    menu === 'mention' ? mentionAt(text, caret, room, members, draft.mentions) : undefined
  // A roster update invalidates the open picker, including its keyboard selection.
  const choosingOwner = typeof menu === 'object' && menu.ownerVersion === groupChat?.version
  const choosing = choosingOwner || (menu === 'role' && !fixed)
  const participants = groupChat?.participants
  const selectable = useMemo(
    () => participants ? members.filter((m) => participants.includes(m.id)) : members,
    [members, participants],
  )
  const matches = choosing ? choices(room, selectable) : (query?.matches ?? [])
  const open = choosing || !!query
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = list.current
    const composer = element?.parentElement
    if (!open || !element || !composer) return
    const header = composer.closest('main')?.querySelector(':scope > header')
    const layout = () => {
      const box = composer.getBoundingClientRect()
      const viewport = window.visualViewport
      const inset = viewport?.offsetTop ?? 0
      const top = Math.max(inset, header?.getBoundingClientRect().bottom ?? 0)
      const above = box.top - top - 16
      const below = (viewport?.height ?? innerHeight) + inset - box.bottom - 16
      const down = below > above && above < 150
      element.toggleAttribute('data-below', down)
      element.style.setProperty('--available', Math.max(50, down ? below : above) + 'px')
    }
    layout()
    const observer = new ResizeObserver(layout)
    observer.observe(composer)
    window.addEventListener('resize', layout)
    window.visualViewport?.addEventListener('resize', layout)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', layout)
      window.visualViewport?.removeEventListener('resize', layout)
    }
  }, [open])
  const highlighted = matches[cursor]?.member.id
  useLayoutEffect(() => {
    const popup = list.current
    const item = popup?.querySelector<HTMLElement>('[aria-selected=true]')
    if (!popup || !item) return
    const top = item.offsetTop
    const bottom = top + item.offsetHeight
    if (!cursor) popup.scrollTop = 0
    else if (top < popup.scrollTop + 6) popup.scrollTop = top - 6
    else if (bottom + 6 > popup.scrollTop + popup.clientHeight)
      popup.scrollTop = bottom + 6 - popup.clientHeight
  }, [cursor, highlighted, menu, query?.end])
  const tooLong = text.length > 120000
  const drafting = hasMessage(draft)
  const queued = drafting && blocker
  const whenBusy =
    blocker?.status === 'unknown'
      ? '等待核对上次执行结果'
      : blocker?.roomId !== room.id
        ? '其他聊天正在使用此项目或账号'
        : blocker?.memberId === displayed?.id
          ? '等待当前回复结束'
          : '等待当前工作区空闲'
  const resize = expanded ? '收起编辑器' : '展开编辑器'
  function pick(member: Member) {
    setMenu(undefined)
    if (query) {
      const binding = insertMention(draft, query, member)
      onChange({ ...draft, text: binding.text, mentions: binding.mentions })
      const element = input.current
      requestAnimationFrame(() => {
        if (element?.value === binding.text) element.setSelectionRange(binding.caret, binding.caret)
      })
    } else if (choosingOwner && groupChat && member.id !== groupChat.memberId) {
      void run(async () => {
        await dispatch({
          type: 'setChat',
          roomId: room.id,
          memberId: member.id,
          participants: groupChat.participants,
          version: groupChat.version,
        })
      })
    } else if (menu === 'role') onPick(member)
    input.current?.focus()
  }

  function updateText(value: string, position: number, complete = true) {
    const change = editMentions(draft, value)
    setMenu(complete && !master ? 'mention' : undefined)
    setCursor(0)
    setCaret(position)
    onChange({ ...draft, ...change })
  }

  const addressed = draft.mentions?.length
    ? [...new Set(draft.mentions.map((m) => text.slice(m.start, m.end)))].join('、')
    : recipient?.name
  const toNames =
    groupOwner && draft.mentions?.length
      ? addressed + '，由' + groupOwner.name + '协调'
      : toGroup
        ? '群聊中的 ' + addressed
        : addressed
  const canSend =
    !!(recipient || draft.mentions?.length) &&
    drafting &&
    !directoryBlocked &&
    !tooLong &&
    !pending &&
    !problem &&
    !switching

  function send() {
    if (!canSend || query) return
    const command = chatSubmission(
      room,
      recipient,
      direct,
      draft,
      contact,
      explicitApprovals(permissions),
    )
    if (!command) return
    const editor = input.current
    void run(async () => {
      const sent = await dispatch(command).catch((cause) => {
        if (!onDirectoryError || errorMessage(cause) !== projectUnavailable) throw cause
        onDirectoryError()
      })
      if (!sent) return
      // A delayed receipt may arrive while another composer shares this ref.
      const stillHere =
        !!editor &&
        editor === input.current &&
        editor.isConnected &&
        !editor.closest('[inert]') &&
        (document.activeElement === document.body ||
          !!editor.closest('footer')?.contains(document.activeElement))
      let follow = false
      flushSync(() => {
        follow = onSent(toGroup, stillHere)
        if (follow) setExpanded(false)
      })
      if (follow) input.current?.focus()
    })
  }

  const recipientLabel = (
    <>
      {displayed && <Avatar member={displayed} />}
      {destinationLabel && <span className="group-lead">{destinationLabel}</span>}
      <span className="truncate">{displayed ? short(displayed) : '选择成员'}</span>
    </>
  )
  return (
    <footer className={expanded ? 'expanded' : undefined} aria-busy={switching || undefined}>
      <div className="footer-inner">
        {onConfirm ? (
          <p className="failure" role="alert">
            {problem}
            <button className="confirm-version" onClick={onConfirm}>
              使用最新设置
            </button>
          </p>
        ) : (
          <Failure
            error={
              problem || stopError || error || (tooLong ? '消息超过 12 万字，请精简后发送。' : '')
            }
          />
        )}
        <div
          className="composer"
          data-context={!!quote || undefined}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
            if (open) setMenu(undefined)
            else setExpanded(false)
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setMenu(undefined)
          }}
        >
          {(draft.refs||draft.boardRefs||draft.planVersion) && <div className="group-citations">
            {(['refs','boardRefs'] as const).flatMap(field=>draft[field]?.map(id=>
              <button key={id} aria-label={'移除引用 '+id} onClick={()=>{
                const next=draft[field]?.filter(ref=>ref!==id)
                onChange({...draft,[field]:next?.length?next:undefined,...(field==='boardRefs'&&!next?.length?{boardVersion:undefined}:{})})
              }}>{id} ×</button>)??[])}
            {draft.planVersion && <button aria-label="移除方案引用" onClick={()=>onChange({...draft,planVersion:undefined,section:undefined})}>
              方案 v{draft.planVersion}{draft.section?' · '+draft.section:''} ×</button>}
          </div>}
          {open && (
            <div
              ref={list}
              className="mention-list"
              data-owner={choosingOwner || undefined}
              id="members"
              role="listbox"
              aria-label={query ? '点名角色' : choosingOwner ? '选择群负责人' : '选择收件人'}
            >
              {matches.map(({ member, roles }, i) => (
                <button
                  id={'member-' + i}
                  key={member.id}
                  role="option"
                  title={member.name}
                  aria-label={member.name}
                  aria-selected={cursor === i}
                  aria-current={choosingOwner && member.id === groupChat?.memberId || undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(member)}
                >
                  <Avatar member={member} />
                  <span className="truncate">{wide(member)}</span>
                  {choosingOwner ? (
                    member.id === groupChat?.memberId && <Check size={15} />
                  ) : (
                    <small className="truncate">
                      {[
                        roles.join(' / '),
                        member.model ||
                          (member.description !== member.name ? member.description : ''),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  )}
                </button>
              ))}
              {!matches.length && (
                <p className="hint" role="status">
                  没有匹配的成员
                </p>
              )}
            </div>
          )}
          {!window.room.mobile && (
            <button
              className="icon expand"
              title={resize}
              aria-label={resize}
              onClick={() => {
                setExpanded(!expanded)
                input.current?.focus()
              }}
            >
              {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          )}
          {quote && (
            <DraftContext
              label={quotedName}
              text={quote.text}
              remove="移除引用"
              onRemove={removeQuote}
            />
          )}
          <div className="message-input">
            {marked && (
              <div className="mention-mirror" aria-hidden="true" ref={mirror}>
                <MarkedText text={text} mentions={draft.mentions} />
                {text.endsWith('\n') && '\n'}
              </div>
            )}
            <textarea
              disabled={switching}
              aria-label="消息"
              ref={input}
              rows={window.room.mobile ? 1 : 2}
              maxLength={120000}
              aria-controls={open ? 'members' : undefined}
              aria-activedescendant={open && matches[cursor] ? 'member-' + cursor : undefined}
              placeholder="输入消息"
              autoFocus={!window.room.mobile}
              value={text}
              onCompositionStart={() => {
                composing.current = true
              }}
              onCompositionEnd={(e) => {
                composing.current = false
                updateText(e.currentTarget.value, e.currentTarget.selectionStart)
              }}
              onChange={(e) => {
                if (composingInput(composing.current, e.nativeEvent as InputEvent)) {
                  setMenu(undefined)
                  onChange({ ...draft, ...editMentions(draft, e.target.value) })
                } else
                  updateText(
                    e.target.value,
                    e.target.selectionStart,
                    !['insertFromPaste', 'insertFromDrop'].includes(
                      (e.nativeEvent as InputEvent).inputType,
                    ),
                  )
              }}
              onSelect={(e) => {
                if (menu === 'mention' && e.currentTarget.selectionStart !== caret)
                  setMenu(undefined)
              }}
              onKeyDown={(e) => {
                if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
                if (
                  query &&
                  e.key === ' ' &&
                  text.slice(query.start + 1, query.end) === matches[0]?.member.name
                ) {
                  e.preventDefault()
                  pick(matches[0].member)
                  return
                }
                if (open && e.key === 'Tab' && !e.shiftKey && matches[cursor]) {
                  e.preventDefault()
                  pick(matches[cursor].member)
                  return
                }
                if (open && matches.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                  e.preventDefault()
                  const next =
                    cursor < 0
                      ? e.key === 'ArrowDown'
                        ? 0
                        : matches.length - 1
                      : (cursor + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) %
                        matches.length
                  setCursor(next)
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
            {window.room.mobile && (
              <button
                className="icon dismiss-keyboard"
                aria-label="收起键盘"
                onClick={() => input.current?.blur()}
              >
                <KeyboardOff size={19} />
              </button>
            )}
          </div>
          <div
            className="compose-actions"
            data-busy-draft={(!!active.length && drafting) || undefined}
          >
            <div className="compose-routing">
              {!window.room.mobile && room.project && (
                <button
                  className="icon"
                  title="把所选文件内容插入消息，发送前可编辑"
                  aria-label="添加文件内容"
                  disabled={pending}
                  onClick={() =>
                    void run(async () => {
                      const extra = await window.room.pickContext(room.id)
                      if (extra) updateText([text, extra].filter(Boolean).join('\n\n'), 0, false)
                      input.current?.focus()
                    })
                  }
                >
                  <Paperclip size={17} />
                </button>
              )}
              {fixed && !groupChat ? (
                <span className="recipient" title={fixedName} aria-label={fixedName}>
                  {recipientLabel}
                </span>
              ) : master ? (
                <button
                  className="recipient"
                  title={'设置' + room.name}
                  aria-label={'设置' + room.name}
                  onClick={onSettings}
                >
                  <NameLabel prefix="设置" name={room.name} />
                </button>
              ) : (
                <button
                  className="recipient"
                  title={groupChat ? '切换群负责人 · ' + displayed?.name : recipient?.name}
                  aria-label={groupChat ? fixedName : '收件人 ' + (recipient?.name ?? '未指定')}
                  aria-expanded={choosing}
                  aria-haspopup="listbox"
                  aria-controls={choosing ? 'members' : undefined}
                  disabled={pending || switching}
                  onClick={() => {
                    setMenu(
                      choosing ? undefined : groupChat ? { ownerVersion: groupChat.version } : 'role',
                    )
                    const index = selectable.findIndex((m) => m.id === displayed?.id)
                    setCursor(Math.max(0, index))
                    input.current?.focus()
                  }}
                >
                  {recipientLabel}
                </button>
              )}
              {!!permissions.length && (
                <PermissionPicker
                  rows={permissions}
                  recipientId={displayed?.id}
                  disabled={pending || !!switching}
                  onOpen={() => setMenu(undefined)}
                  onPick={(row, option) => {
                    onPermission(row, option)
                    input.current?.focus()
                  }}
                />
              )}
              {onOpen && (
                <button
                  className="open-project"
                  onClick={onOpen}
                  aria-label="选择项目目录"
                  title="打开项目目录，保留草稿"
                >
                  <FolderOpen size={16} />
                  选择项目
                </button>
              )}
            </div>
            <div className="compose-submit">
              {!window.room.mobile && expanded && text && !queued && (
                <span className="key-hint">{text.length.toLocaleString('zh-CN')} 字</span>
              )}
              {active.length > 0 && (
                <StopControl
                  active={active}
                  pending={stopping.pending}
                  onStop={stop}
                  recipientId={displayed?.id}
                />
              )}
              {(!active.length || drafting) && (
                <button
                  className="primary send"
                  data-queued={queued ? true : undefined}
                  title={queued ? '排队发送 · ' + whenBusy : toNames ? '发送给 ' + toNames : '发送'}
                  aria-label={queued ? '排队发送' : '发送'}
                  aria-description={queued ? '将排队，' + whenBusy : toNames}
                  disabled={!canSend || !!query}
                  onClick={(e) => {
                    if (e.detail < 2) send()
                  }}
                >
                  {queued && (
                    <span className="queue-note">
                      排队<span>发送</span>
                    </span>
                  )}
                  <ArrowUp size={19} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </footer>
  )
}

function DraftContext({
  label,
  text,
  remove,
  onRemove,
}: {
  label?: string
  text: string
  remove: string
  onRemove: () => void
}) {
  return (
    <div className="quote">
      <details>
        <summary>
          <ChevronRight size={13} />
          <strong className="truncate">{label}</strong>
          <span className="truncate">{text}</span>
        </summary>
        <div className="quote-body" tabIndex={0}>
          {text}
        </div>
      </details>
      <button className="icon" aria-label={remove} onClick={onRemove}>
        <X size={15} />
      </button>
    </div>
  )
}
