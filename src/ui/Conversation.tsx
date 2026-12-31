import { revealPassage, useQuoteSelection, type Passage } from './selection'
import { flushSync } from 'react-dom'
import {
  memo,
  useCallback,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  useImperativeHandle,
  type Ref,
} from 'react'
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Quote,
  CornerLeftUp,
  ShieldAlert,
  Clock3,
  RotateCcw,
  CircleStop,
  MessageCircleQuestion,
  LoaderCircle,
  Check,
} from './icons'
import { currentActivity, Elapsed, ExecutionDetails } from './ExecutionDetails'
import { UserInput } from './UserInput'
import { Reply } from './Reply'
import type { Live } from './live'
import type { Entry, Member, Status, Room, Quotation } from '../app/public'
import {
  type Snapshot,
  discussionReminder,
  authorName,
  retryAccess,
  retryMode,
  suspended,
  replacedDelivery,
} from '../app/public'
import { Avatar, CopyAction, Dialog, type Dispatch, useAction } from './controls'
import { MarkedText } from './MarkedText'
import {
  lastExchange,
  executionLinks,
  timelineView,
  modelDetails,
  turnHeading,
} from './workspace-view'

const labels: Record<Status, string> = {
  queued: '排队中',
  running: '执行中',
  stopping: '停止中',
  stopped: '已停止',
  done: '已完成',
  failed: '失败',
  unknown: '待核对',
}

function queueLabel(owner: Entry, member: Member) {
  const name = authorName(member, owner)
  return owner.status === 'unknown' ? '等待核对 ' + name + ' 的结果' : '等待 ' + name
}

function MemberProgress({
  entry,
  live,
  member,
  waiting,
  show,
}: {
  entry: Entry
  live?: Live
  member: Member
  waiting?: string
  show: (id: string, details: boolean) => void
}) {
  const { status, startedAt } = entry
  const name = authorName(member, entry)
  const running = status === 'running'
  const action = running
    ? currentActivity(live)
    : status === 'queued' && waiting
      ? waiting
      : status === 'stopped' && entry.absent
        ? entry.absent === 'timeout'
          ? '超时缺席'
          : '已跳过'
        : labels[status]
  const count = live?.steps?.length || entry.stepCount
  const steps = count ? count + ' 步' : ''
  const label = [name, action, steps].filter(Boolean).join(' · ')
  return (
    <button
      type="button"
      className="member-progress"
      data-state={running && live?.permission ? 'permission' : status}
      aria-label={'查看 ' + name + ' 的执行进度'}
      aria-description={label}
      title={label}
      onClick={() => show(entry.id, true)}
    >
      <Avatar member={member} />
      <strong className="truncate">{name}</strong>
      <span className="member-activity truncate">
        {running && !live?.permission && !live?.userInput && (
          <LoaderCircle size={13} className="spin" />
        )}
        {running && live?.userInput && <MessageCircleQuestion size={14} />}
        {status === 'done' && <Check size={14} />}
        {status === 'queued' && <Clock3 size={13} />}
        <span className="truncate">{action}</span>
      </span>
      <span className="member-stats">
        {steps && <span>{steps}</span>}
        {running && startedAt !== undefined && <Elapsed start={startedAt} />}
      </span>
    </button>
  )
}

const historyPage = 60
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
type Actions = {
  dispatch: Dispatch
  onEdit?: (entry: Entry) => void
}

// Per-window reading state. No messages or native execution data are copied.
export type Reading = {
  first: number
  top?: number
  bookmark?: { id: string; offset: number }
  expanded: ReadonlySet<string>
  stepOffsets: Map<string, number>
}

// A previous turn can finish while another chat is open. Remember the first
// visible message as well as scrollTop, since the height above it can change.
function readingPosition(el: HTMLElement) {
  const top = el.getBoundingClientRect().top
  const rows = el.firstElementChild?.children
  if (!rows) return
  let start = 0
  let end = rows.length
  while (start < end) {
    const mid = (start + end) >> 1
    if (rows[mid]!.getBoundingClientRect().bottom <= top) start = mid + 1
    else end = mid
  }
  const row = rows[start] as HTMLElement | undefined
  const id = row?.dataset.entryId
  if (id) return { id, offset: row!.getBoundingClientRect().top - top }
}

function readingSelection(el: HTMLElement) {
  const range = window.getSelection()
  return !!range && !range.isCollapsed && el.contains(range.anchorNode)
}

export function Conversation({
  snapshot,
  places,
  readingKey,
  focus,
  ref,
  waits,
  locate,
  entries: timeline,
  room,
  live,
  members,
  onQuote,
  onEdit,
  sent,
  dispatch,
}: Actions & {
  onQuote: (quote: Quotation) => void
  snapshot: Snapshot
  places: Map<string, Reading>
  readingKey: string
  focus?: string
  ref?: Ref<(entryId: string, details?: boolean, passage?: Passage) => void>
  waits?: Map<string, Entry>
  locate: (roomId: string, entryId: string, details?: boolean, passage?: Passage) => void
  entries: Entry[]
  room: Room
  live: Record<string, Live>
  members: Member[]
  sent: number
}) {
  const timelineState = useMemo(
    () => timelineView(timeline, room.kind === 'group'),
    [timeline, room.kind],
  )
  const { lines } = timelineState
  const selection = useQuoteSelection(timeline, onQuote)
  const [remembered] = useState(() => places.get(readingKey))
  const [anchor] = useState(() => (!remembered && focus ? lastExchange(timeline, room, focus) : -1))
  const [stepOffsets] = useState(() => remembered?.stepOffsets ?? new Map<string, number>())
  const [first, setFirst] = useState(() => {
    if (remembered?.top !== undefined) return remembered.first
    const latest = Math.max(0, lines.length - historyPage)
    return anchor < 0 ? latest : Math.min(anchor, latest)
  })
  const [anchorId] = useState(() => timeline[anchor]?.id)
  const firstPrompt = lines.findIndex(
    ({ entry, questionOnly }) =>
      !questionOnly &&
      entry.status === 'running' &&
      (live[entry.id]?.permission || live[entry.id]?.userInput),
  )
  const page = firstPrompt < 0 ? first : Math.min(first, firstPrompt)
  const start = page
  const links = useMemo(() => executionLinks(snapshot.entries), [snapshot.entries])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => remembered?.expanded ?? new Set(),
  )
  const visible = useMemo(() => lines.slice(start), [lines, start])
  const setDetails = useCallback(
    (id: string, open: boolean) => {
      if (!open) stepOffsets.delete(id)
      setExpanded((previous) => {
        const collapsed = 'collapsed:' + id
        if (previous.has(id) === open && (open || previous.has(collapsed))) return previous
        const next = new Set(previous)
        if (open) {
          next.add(id)
          next.delete(collapsed)
        } else {
          next.delete(id)
          if (!id.startsWith('request:')) next.add(collapsed)
        }
        return next
      })
    },
    [stepOffsets],
  )
  const byId = useMemo(() => new Map(snapshot.entries.map((e) => [e.id, e])), [snapshot.entries])
  const scroll = useRef<HTMLDivElement>(null)
  const followedTop = useRef(0)
  const [away, setAway] = useState(remembered?.top !== undefined || anchor >= 0)
  useLayoutEffect(() => {
    if (remembered?.top !== undefined) {
      const el = scroll.current!
      const { bookmark } = remembered
      const row = bookmark && document.getElementById('entry-' + bookmark.id)
      if (row)
        el.scrollTop +=
          row.getBoundingClientRect().top - el.getBoundingClientRect().top - bookmark.offset
      else el.scrollTop = remembered.top
    } else if (anchorId)
      document.getElementById('entry-' + anchorId)?.scrollIntoView({ block: 'start' })
  }, [remembered, anchorId])
  useLayoutEffect(() => {
    const el = scroll.current!
    return () => {
      places.set(readingKey, {
        first,
        top: away ? el.scrollTop : undefined,
        bookmark: away ? readingPosition(el) : undefined,
        expanded,
        stepOffsets,
      })
    }
  }, [away, expanded, first, readingKey, places, stepOffsets])
  const readHistory = useCallback((list: HTMLElement) => {
    const el = scroll.current
    if (!el) return
    // When opening history near the foot of a page, keep the author and the
    // start of the list together. Subsequent replies must not pull it away.
    const offset = list.getBoundingClientRect().top - el.getBoundingClientRect().top
    if (offset + list.clientHeight > el.clientHeight && offset > 100) el.scrollTop += offset - 100
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= 2)
  }, [])
  const request = lines[firstPrompt]?.entry
  const prompt = request && (live[request.id]?.permission ?? live[request.id]?.userInput)
  const [outOfView, setOutOfView] = useState<string>()
  useLayoutEffect(() => {
    if (!request) return
    const target = document
      .getElementById('entry-' + request.id)
      ?.querySelector('.permission .action-row, .user-input .action-row')
    if (!target) return
    const observer = new IntersectionObserver(
      ([row]) => {
        setOutOfView(row && row.intersectionRatio >= 0.8 ? undefined : request.id)
      },
      { root: scroll.current, threshold: 0.8 },
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [request?.id, prompt?.requestId])
  const waiting = request && request.id === outOfView ? request : undefined
  const hasMessages = visible.length > 0
  const showSource = useCallback(
    (id: string, details = false, passage?: Passage) => {
      const question = room.kind === 'group' && passage?.part === 'text'
      const index = lines.findIndex(
        (line) => line.entry.id === id && line.questionOnly === question,
      )
      if (index < 0) {
        const source = byId.get(id)
        if (source) locate(source.roomId, id, details, passage)
        return
      }
      flushSync(() => {
        setAway(true)
        setFirst((previous) => Math.min(previous, index))
        if (details) setDetails(id, true)
      })
      const target = document.getElementById((question ? 'question-' : 'entry-') + id)
      target?.scrollIntoView({ block: 'start' })
      target?.focus({ preventScroll: true })
      if (target && passage) revealPassage(target, passage)
    },
    [lines, byId, locate, setDetails, room.kind],
  )
  // Only explicit navigation takes focus. New questions never interrupt typing.
  useImperativeHandle(
    ref,
    () => (id: string, details?: boolean, passage?: Passage) => {
      showSource(id, details, passage)
      const article = document.getElementById('entry-' + id)
      if (!passage) {
        const heading = article?.querySelector<HTMLElement>('.user-input strong, .permission strong')
        const card = heading?.closest('.user-input, .permission')
        card?.scrollIntoView({ block: 'center' })
        const target = card?.querySelector('.action-row') ?? heading
        target?.scrollIntoView({ block: 'nearest' })
        heading?.focus({ preventScroll: true })
      }
      const el = scroll.current!
      setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= 2)
    },
    [showSource],
  )

  function earlier() {
    const el = scroll.current!
    const distance = el.scrollHeight - el.scrollTop
    flushSync(() => setFirst(Math.max(0, start - historyPage)))
    el.scrollTop = el.scrollHeight - distance
  }

  const lastSend = useRef(sent)
  useLayoutEffect(() => {
    if (lastSend.current !== sent) setAway(false)
    lastSend.current = sent
  }, [sent])

  // A longer draft, keyboard or incoming reply can all change the available height.
  useLayoutEffect(() => {
    const el = scroll.current!
    if (!el.firstElementChild || !hasMessages) return
    const follow = () => {
      if (readingSelection(el)) {
        if (!away && el.scrollHeight - el.scrollTop - el.clientHeight >= 2) setAway(true)
        return
      }
      if (away) {
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 2) setAway(false)
        return
      }
      el.scrollTop = el.scrollHeight
      followedTop.current = el.scrollTop
    }
    // showSource suspends following before it scrolls to the earlier turn.
    // Measure that position on resize, after the navigation has taken effect.
    if (!away) follow()
    const observer = new ResizeObserver(follow)
    observer.observe(el)
    observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [away, hasMessages])

  const jump = away && hasMessages && (
    <button
      className="icon jump"
      aria-label="回到最新消息"
      title="回到最新消息"
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => {
        if (!e.detail) scroll.current?.focus({ preventScroll: true })
        setAway(false)
      }}
    >
      <ArrowDown size={17} />
    </button>
  )
  return (
    <div className="feed">
      {timelineState.progress.size > 1 && (
        <section className="member-activity-list" aria-label="本轮成员进度">
          {[...timelineState.progress.values()].map((entry) => {
            const owner = waits?.get(entry.id)
            const blocker = owner && members.find((m) => m.id === owner.memberId)
            return (
              <MemberProgress
                key={entry.id}
                entry={entry}
                live={live[entry.id]}
                member={members.find((m) => m.id === entry.memberId)!}
                waiting={owner && blocker && queueLabel(owner, blocker)}
                show={showSource}
              />
            )
          })}
        </section>
      )}
      {waiting && (
        <button className="waiting" onClick={() => locate(room.id, waiting.id)}>
          {members.find((m) => m.id === waiting.memberId)?.name}
          {live[waiting.id]?.permission ? ' 请求授权' : ' 待回复'}
        </button>
      )}
      <div
        ref={scroll}
        className="conversation"
        aria-label="项目记录"
        role="log"
        tabIndex={-1}
        onContextMenu={selection.contextMenu}
        onScroll={(event) => {
          const el = event.currentTarget
          // A scroll event from follow() can arrive after the next chunk has
          // stretched the list. Only a move back up should pause following.
          if (!away && el.scrollTop >= followedTop.current) return
          // Pause before a ResizeObserver in this frame can scroll back down.
          const paused = el.scrollHeight - el.scrollTop - el.clientHeight >= 2
          if (paused !== away) flushSync(() => setAway(paused))
        }}
      >
        {!hasMessages ? (
          <div className="starter" />
        ) : (
          <div className="messages">
            {start > 0 && (
              <button className="btn subtle earlier" onClick={earlier}>
                加载更早的消息
              </button>
            )}
            {visible.map(({ entry, show, at, questionOnly }) =>
              questionOnly ? (
                <div
                  key={'q:' + entry.id}
                  tabIndex={-1}
                  id={'question-' + entry.id}
                  data-entry-id={entry.id}
                >
                  <Question
                    entry={entry}
                    canOpenQuote={!!entry.quote && byId.has(entry.quote.entryId)}
                    showSource={showSource}
                  />
                </div>
              ) : (
                <EntryView
                  key={entry.id}
                  entry={entry}
                  show={show}
                  at={at}
                  owner={waits?.get(entry.id)}
                  locate={locate}
                  next={links.get(entry.id)}
                  source={byId.get(entry.resumesEntryId ?? entry.parentId ?? '')}
                  canOpenQuote={!!entry.quote && byId.has(entry.quote.entryId)}
                  live={live[entry.id]}
                  members={members}
                  member={members.find((m) => m.id === entry.memberId)!}
                  dispatch={dispatch}
                  onEdit={onEdit}
                  retry={retryMode(entry, snapshot)}
                  access={retryAccess(entry, members)}
                  waiting={suspended(entry, snapshot.entries)}
                  skippable={
                    !!(entry.blindBatchId || entry.batchId) &&
                    !entry.absent &&
                    !replacedDelivery(entry, snapshot.entries)
                  }
                  showSource={showSource}
                  stepOffsets={stepOffsets}
                  setDetails={setDetails}
                  expanded={
                    expanded.has(entry.id) ||
                    (!expanded.has('collapsed:' + entry.id) &&
                      ['running', 'stopping', 'failed'].includes(entry.status))
                  }
                  readHistory={readHistory}
                />
              ),
            )}
          </div>
        )}
      </div>
      {selection.touch && (
        <button
          className="selection-action btn"
          aria-label="引用所选内容"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => selection.take(selection.touch!)}
        >
          <Quote size={14} />
          引用
        </button>
      )}
      {!selection.touch && jump}
    </div>
  )
}

const EntryView = memo(function EntryView({
  entry,
  show,
  at,
  member,
  members,
  live,
  dispatch,
  onEdit,
  source,
  canOpenQuote,
  waiting,
  skippable,
  retry,
  access,
  stepOffsets,
  owner,
  locate,
  showSource,
  expanded,
  setDetails,
  next,
  readHistory,
}: Actions & {
  entry: Entry
  show: boolean
  at: number
  member: Member
  members: Member[]
  live?: Live
  source?: Entry
  canOpenQuote: boolean
  waiting: boolean
  skippable: boolean
  retry?: ReturnType<typeof retryMode>
  access?: string[]
  stepOffsets: Map<string, number>
  owner?: Entry
  locate: (roomId: string, entryId: string) => void
  showSource: (id: string, details?: boolean, passage?: Passage) => void
  expanded: boolean
  setDetails: (id: string, open: boolean) => void
  next?: Entry[]
  readHistory: (list: HTMLElement) => void
}) {
  const { id, status, version, result } = entry
  const { run, pending, error } = useAction()
  const [resolve, setResolve] = useState(false)
  const [retryVersion, setRetryVersion] = useState<number>()
  const mobile = !!window.room.mobile
  const ownerMember = owner && members.find((m) => m.id === owner.memberId)
  const heading = turnHeading(entry)
  const output = result || (status === 'running' || status === 'stopping' ? live?.text : '')
  const roleAction = live?.permission?.action
  function answer(allow: boolean) {
    const question = live?.permission
    if (question) void run(() => window.room.answer(id, allow, question.requestId))
  }
  const label = labels[status]
  function act(type: 'skipEntry' | 'stop' | 'retry' | 'resolve' | 'reconcile') {
    void run(async () => {
      const ref = { entryId: id, roomId: entry.roomId, version }
      if (type === 'retry' && retryVersion === version) {
        setRetryVersion(undefined)
        await dispatch({ type, ...ref, confirmAccess: true })
      } else await dispatch({ type, ...ref })
    })
  }

  const execution = (
    <ExecutionDetails
      entry={entry}
      live={live}
      readHistory={readHistory}
      open={expanded}
      stepOffsets={stepOffsets}
      setOpen={setDetails}
    />
  )
  const retryAction = retry && (
    <button
      className="btn subtle"
      disabled={pending || (retry === 'edit' && !onEdit)}
      title={retry === 'edit' && !onEdit ? '输入框已有草稿' : undefined}
      onClick={(e) => {
        if (e.detail >= 2) return
        if (retry === 'edit') onEdit?.(entry)
        else if (access?.length) setRetryVersion(version)
        else act('retry')
      }}
    >
      <RotateCcw size={13} />
      {retry === 'edit' ? '重新编辑' : '重试'}
    </button>
  )
  return (
    <article tabIndex={-1} id={'entry-' + id} data-entry-id={id} data-status={status}>
      {show && (
        <Question entry={entry} canOpenQuote={canOpenQuote} showSource={showSource} />
      )}
      <div className="answer">
        <div className="entry-heading">
          <Avatar member={member} />
          <strong
            title={modelDetails(
              entry,
              entry.capability || entry.actor?.model || member.model || member.description,
            )}
          >
            {authorName(member, entry)}
          </strong>
          {heading && <span className="message-kind">{heading}</span>}
          {waiting && <span className="message-kind">等待回复</span>}
          {source && (
            <button className="source-link" onClick={() => locate(source.roomId, source.id)}>
              <CornerLeftUp size={14} />
              原消息
            </button>
          )}
          <time title={new Date(at).toLocaleString()}>{time.format(at)}</time>
          {status === 'done' && output && <CopyAction text={result} />}
          {member.archived && <span className="message-kind">已归档</span>}
          {(status === 'failed' || status === 'unknown') && (
            <span className={'status ' + status}>{label}</span>
          )}
        </div>
        {execution}
        {status === 'running' && live?.activity === discussionReminder && (
          <p className="note warning" role="status">
            {discussionReminder}
          </p>
        )}
        {(status === 'queued' || status === 'stopped') && (
          <div className="delivery-state">
            {status === 'queued' ? <Clock3 size={14} /> : <CircleStop size={14} />}
            {owner && ownerMember ? (
              <button
                className="queue-owner"
                title={'转到 ' + ownerMember.name + ' 的执行'}
                aria-label={'转到 ' + ownerMember.name + ' 的执行'}
                onClick={() => locate(owner.roomId, owner.id)}
              >
                <span className="truncate">{queueLabel(owner, ownerMember)}</span>
                <ArrowUpRight size={14} />
              </button>
            ) : (
              <span>
                {entry.absent
                  ? entry.absent === 'timeout'
                    ? '超时缺席'
                    : '已跳过'
                  : status === 'stopped' && !entry.startedAt
                    ? '已撤回'
                    : labels[status]}
              </span>
            )}
            {status === 'queued' ? (
              <button disabled={pending} onClick={() => act('stop')}>
                撤回
              </button>
            ) : (
              retryAction
            )}
          </div>
        )}
        {entry.inputs?.map(({ question, answer }, index) => (
          <div key={index} className="input-history">
            <p>
              <MessageCircleQuestion size={15} />
              {question}
            </p>
            <p>
              <span>我的答复</span>
              {answer}
            </p>
          </div>
        ))}
        {output && (
          <div data-quote-part={status === 'done' ? 'result' : undefined}>
            <Reply text={output} />
          </div>
        )}
        {next && (
          <div className="execution-links">
            {next.map((row) => (
              <button
                key={row.id}
                className="delivery-link"
                onClick={() => locate(row.roomId, row.id)}
              >
                <ArrowRight size={14} />
                <span>
                  {row.actor?.name} · {labels[row.status]}
                </span>
              </button>
            ))}
          </div>
        )}
        {entry.recovery && <div className="note wrap">{entry.recovery}</div>}
        {live?.userInput && status === 'running' && (
          <UserInput
            key={live.userInput.requestId}
            request={live.userInput}
            sender={authorName(member, entry)}
          />
        )}
        {live?.permission && status === 'running' && (
          <div key={live.permission.requestId} role="alert" className="permission">
            <strong tabIndex={-1}>
              <ShieldAlert size={17} />
              {member.name}{' '}
              {roleAction === 'create_role' ? '请求创建高权限角色' : roleAction ? '请求扩大角色权限' : '请求本次授权'}
            </strong>
            <p className="wrap code">{live.permission.description}</p>
            <div className="action-row">
              <button
                className="btn secondary"
                disabled={pending}
                onClick={(e) => {
                  if (e.detail < 2) answer(false)
                }}
              >
                拒绝
              </button>
              <button
                className="btn primary"
                disabled={pending}
                onClick={(e) => {
                  if (e.detail < 2) answer(true)
                }}
              >
                {roleAction === 'create_role' ? '创建并开启' : roleAction ? '保存并开启' : '仅允许本次'}
              </button>
            </div>
          </div>
        )}
        {(entry.error || error) && (
          <p role="alert" className="failure">
            {error || entry.error}
          </p>
        )}
        <div className="action-row">
          {status === 'unknown' && !mobile && entry.project && (
            <button className="btn secondary" disabled={pending} onClick={() => act('reconcile')}>
              重新检查
            </button>
          )}
          {status === 'unknown' && (
            <button className="btn secondary" disabled={pending} onClick={() => setResolve(true)}>
              手动确认已停止…
            </button>
          )}
          {skippable && ['running', 'failed', 'stopped'].includes(status) && (
            <button disabled={pending} onClick={() => act('skipEntry')}>
              跳过并继续
            </button>
          )}
          {waiting && (
            <button disabled={pending} onClick={() => act('stop')}>
              停止等待
            </button>
          )}
          {status === 'failed' && retryAction}
        </div>
      </div>
      {retryVersion === version && retry && !!access?.length && (
        <Dialog title="按原权限重试？" onClose={() => setRetryVersion(undefined)}>
          {access.map((label) => (
            <p key={label} className="wrap">
              {label}
            </p>
          ))}
          <div className="action-row">
            <button className="btn subtle" onClick={() => setRetryVersion(undefined)}>
              取消
            </button>
            <button className="btn primary" disabled={pending} onClick={() => act('retry')}>
              确认重试
            </button>
          </div>
        </Dialog>
      )}
      {resolve && (
        <Dialog title="任务已停止吗？" onClose={() => setResolve(false)}>
          {entry.recovery && <p className="note wrap">{entry.recovery}</p>}
          <p>wim 无法确认上次任务的结果。请先在原工具中确认任务已停止。确认后不会自动重发。</p>
          <div className="action-row">
            <button className="btn subtle" onClick={() => setResolve(false)}>
              取消
            </button>
            <button
              className="btn primary"
              onClick={() => {
                setResolve(false)
                act('resolve')
              }}
            >
              确认已停止
            </button>
          </div>
        </Dialog>
      )}
    </article>
  )
})

function Question({
  entry,
  canOpenQuote,
  showSource,
}: {
  entry: Entry
  canOpenQuote: boolean
  showSource: (id: string, details?: boolean, passage?: Passage) => void
}) {
  const { text, quote } = entry
  return (
    <div className={entry.sender ? 'group-forward' : 'question'}>
      {entry.sender && (
        <strong>
          {entry.sender.name} → {entry.actor?.name ?? entry.memberId}
        </strong>
      )}
      {quote && (
        <button
          className="cited"
          disabled={!canOpenQuote}
          aria-label="查看引用原文"
          title={quote.text}
          onClick={() => showSource(quote.entryId, false, quote)}
        >
          <CornerLeftUp size={13} />
          <span className="truncate">{quote.text}</span>
        </button>
      )}
      <div className="body-text" data-quote-part="text">
        <MarkedText text={text} mentions={entry.mentions} />
      </div>
    </div>
  )
}
