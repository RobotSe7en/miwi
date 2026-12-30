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
  ChevronDown,
  CornerLeftUp,
  ShieldAlert,
  Clock3,
  RotateCcw,
  CircleStop,
  MessageCircleQuestion,
  CornerDownRight,
  Radio,
  LoaderCircle,
  Check,
} from './icons'
import { currentActivity, Elapsed, ExecutionDetails } from './ExecutionDetails'
import { HelpReply } from './HelpReply'
import { Reply } from './Reply'
import type { Live } from './live'
import type { Entry, Member, Status, Room, Quotation } from '../app/public'
import { canAnswerPeer, type Snapshot, type relaySummary, type relaySummaries, discussionReminder, authorName, needsHelpReply, retryAccess, retryMode } from '../app/public'
import { Avatar, CopyAction, Dialog, NameLabel, type Dispatch, useAction } from './controls'
import { MarkedText } from './MarkedText'
import {
  lastExchange, longRequest, requestHeading,
  executionLinks, discussionView, modelDetails,
  handoffHistory,
  handoffAction,
  handoffStage,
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

function MemberProgress({ entry, live, member, waiting, show }: {
  entry: Entry
  live?: Live
  member: Member
  waiting?: string
  show: (id: string, details: boolean) => void
}) {
  const { status, startedAt } = entry
  const name = authorName(member, entry)
  const running = status === 'running'
  const action = running ? currentActivity(live)
    : status === 'queued' && waiting ? waiting
    : status === 'stopped' && entry.inference?.absent ? (entry.inference.absent === 'timeout' ? '超时缺席' : '已跳过')
    : labels[status]
  const count = live?.steps?.length || entry.stepCount
  const steps = count ? count + ' 步' : ''
  const label = [name, action, steps].filter(Boolean).join(' · ')
  return (
    <button type="button" className="member-progress" data-state={running && live?.permission ? 'permission' : status}
      aria-label={'查看 ' + name + ' 的执行进度'} aria-description={label} title={label}
      onClick={() => show(entry.id, true)}>
      <Avatar member={member} />
      <strong className="truncate">{name}</strong>
      <span className="member-activity truncate">
        {running && !live?.permission && <LoaderCircle size={13} className="spin" />}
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
  onCite?: (messageId: string) => void
  dispatch: Dispatch
  onEdit?: (entry: Entry) => void
  onReply?: (question: Entry) => void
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

function hiddenNarration(entry: Entry) {
  const event = entry.cooperation
  return entry.status === 'done' && !event?.held &&
    !!entry.stepCount && (event?.question || (event?.answer && !event.answeredByUser))
}

export function Conversation({
  snapshot,
  summaries,
  places,
  readingKey,
  focus,
  ref,
  waits,
  locate,
  entries: timeline,
  allEntries,
  room,
  live,
  members,
  onQuote,
  onCite,
  onEdit,
  draft,
  sent,
  dispatch,
  onReply,
}: Actions & {
  onQuote: (quote: Quotation) => void
  snapshot: Snapshot
  summaries: ReturnType<typeof relaySummaries>
  places: Map<string, Reading>
  readingKey: string
  focus?: string
  ref?: Ref<(entryId: string, details?: boolean, passage?: Passage) => void>
  waits?: Map<string, Entry>
  locate: (roomId: string, entryId: string, details?: boolean, passage?: Passage) => void
  entries: Entry[]
  allEntries: Entry[]
  room: Room
  live: Record<string, Live>
  members: Member[]
  draft: string
  sent: number
}) {
  const discussions = useMemo(() => discussionView(timeline), [timeline])
  const { lines } = discussions
  const selection = useQuoteSelection(timeline, onQuote)
  const [remembered] = useState(() => places.get(readingKey))
  const [anchor] = useState(() => !remembered && focus ? lastExchange(timeline, room, focus) : -1)
  const [stepOffsets] = useState(() => remembered?.stepOffsets ?? new Map<string, number>())
  const [first, setFirst] = useState(() => {
    if (remembered?.top !== undefined) return remembered.first
    const latest = Math.max(0, lines.length - historyPage)
    return anchor < 0 ? latest : Math.min(anchor, latest)
  })
  const [anchorId] = useState(() => timeline[anchor]?.id)
  const permission = lines.findIndex(({entry,part}) => part !== 'post' && live[entry.id]?.permission)
  const page = permission < 0 ? first : Math.min(first, permission)
  const pageRoot = lines[page]?.entry.post?.panel?.rootId
  const start = pageRoot ? discussions.starts.get(pageRoot) ?? page : page
  const projects = useMemo(() => {
    const deliveries = new Map<string, Entry[]>()
    if (room.kind) {
      for (const e of snapshot.entries) {
        if (e.relay?.phase !== 'dispatch' || e.relay.masterRoomId!==room.id) continue
        const id = e.relay.rootId
        const list = deliveries.get(id) ?? []
        list.push(e)
        deliveries.set(id, list)
      }
    }
    const rooms = new Map(snapshot.rooms.map(r => [r.id,r.name]))
    function source(entry: Entry) {
      const relay = entry.relay
      return relay && rooms.has(relay.targetRoomId) ? relay.targetLabel : undefined
    }
    return { source, deliveries, rooms }
  }, [room.kind, room.id, snapshot.entries, snapshot.rooms])
  const history = useMemo(() => handoffHistory(allEntries), [allEntries])
  const links = useMemo(() => executionLinks(allEntries), [allEntries])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => remembered?.expanded ?? new Set())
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
  const byId = useMemo(() => {
    // Only incoming requests need roots from the coordinator's room.
    const sources = allEntries.some(e => e.relay?.phase === 'dispatch') ? snapshot.entries : allEntries
    return new Map(sources.map(e => [e.id, e]))
  }, [allEntries, snapshot.entries])
  const scroll = useRef<HTMLDivElement>(null)
  const followedTop = useRef(0)
  const [away, setAway] = useState(remembered?.top !== undefined || anchor >= 0)
  useLayoutEffect(() => {
    if (remembered?.top !== undefined) {
      const el = scroll.current!
      const { bookmark } = remembered
      const row = bookmark && document.getElementById('entry-' + bookmark.id)
      if (row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - bookmark.offset
      else el.scrollTop = remembered.top
    } else if (anchorId) document.getElementById('entry-' + anchorId)?.scrollIntoView({ block: 'start' })
  }, [remembered, anchorId])
  useLayoutEffect(() => {
    const el = scroll.current!
    return () => {
      places.set(readingKey, {
        first, top: away ? el.scrollTop : undefined,
        bookmark: away ? readingPosition(el) : undefined, expanded, stepOffsets,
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
  const request = lines[permission]?.entry
  const [outOfView, setOutOfView] = useState<string>()
  useLayoutEffect(() => {
    if (!request) return
    const target = document.getElementById('entry-' + request.id)?.querySelector('.permission .action-row')
    if (!target) return
    const observer = new IntersectionObserver(([row]) => {
      setOutOfView(row && row.intersectionRatio >= 0.8 ? undefined : request.id)
    }, { root: scroll.current, threshold: 0.8 })
    observer.observe(target)
    return () => observer.disconnect()
  }, [request?.id])
  const waiting = request && request.id === outOfView ? request : undefined
  const hasMessages = visible.length > 0
  const showSource = useCallback(
    (id: string, details = false, passage?: Passage) => {
      const post = passage?.part === 'text' || passage?.part === 'quote'
      const index = lines.findIndex(line => line.entry.id === id && line.part !== (post ? 'reply' : 'post'))
      if (index < 0) {
        const source = byId.get(id)
        if (source) locate(source.roomId, id, details, passage)
        return
      }
      flushSync(() => {
        setAway(true)
        setFirst((previous) => Math.min(previous, index))
        if (details || (passage?.part === 'result' && hiddenNarration(lines[index]!.entry)))
          setDetails(id, true)
      })
      const target = document.getElementById((lines[index]!.part==='post'?'post-':'entry-')+id)
      target?.scrollIntoView({ block: 'start' })
      target?.focus({ preventScroll: true })
      if (target && passage) revealPassage(target, passage)
    },
    [lines, byId, locate, setDetails],
  )
  // Only explicit navigation takes focus. Receiving help must never interrupt typing.
  useImperativeHandle(
    ref,
    () => (id: string, details?: boolean, passage?: Passage) => {
      showSource(id, details, passage)
      const article = document.getElementById('entry-' + id)
      if (!passage) {
        const heading = article?.querySelector<HTMLElement>('.help-reply, .permission strong')
        const card = heading?.closest('.permission')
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
      onPointerDown={e => e.preventDefault()}
      onClick={e => {
        if (!e.detail) scroll.current?.focus({ preventScroll: true })
        setAway(false)
      }}
    >
      <ArrowDown size={17} />
    </button>
  )
  return (
    <div className="feed">
      {discussions.progress.size > 1 && (
        <section className="discussion-progress" aria-label="本轮成员进度">
          {[...discussions.progress.values()].map(entry => {
            const owner = waits?.get(entry.id)
            const blocker = owner && members.find(m => m.id === owner.memberId)
            return <MemberProgress key={entry.id} entry={entry} live={live[entry.id]}
              member={members.find(m => m.id === entry.memberId)!}
              waiting={owner && blocker && queueLabel(owner, blocker)} show={showSource} />
          })}
        </section>
      )}
      {waiting && (
        <button className="waiting" onClick={() => locate(room.id, waiting.id)}>
          {members.find(m => m.id === waiting.memberId)?.name} 请求授权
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
            {visible.map(({entry,part,at},index) => (
              <EntryView
                key={part==='post'?'post-'+entry.id:entry.id}
                part={part}
                at={at}
                trail={history.get(entry.id)}
                owner={waits?.get(entry.id)}
                locate={entry.status === 'queued' || entry.relay ? locate : undefined}
                masterName={entry.relay && (entry.relay.removedAssistant ?? projects.rooms.get(entry.relay.masterRoomId))}
                projectName={projects.source(entry)}
                projectSource={entry.relay && summaries.get(entry.relay.id)?.source}
                deliveries={projects.deliveries.get(entry.id)?.map(item => {
                  const summary = summaries.get(item.id)!
                  const { source, progress } = summary
                  const { label, state, actor } = relayLine(summary, members, room.name, projects.source(item))
                  const title = [label, actor ? actor + ' ' + state : state, progress].filter(Boolean).join(' · ')
                  return <button key={item.id} className="relay-line" title={title} aria-label={title}
                    onClick={() => locate(source.roomId, source.id)}>
                    <span className="truncate">{label}</span>
                    <small>{actor ? <NameLabel name={actor} suffix={' ' + state} /> : state}</small>
                  </button>
                })}
                entry={entry}
                onCite={onCite}
                canOpenQuote={!!entry.post?.quote && byId.has(entry.post.quote.entryId)}
                retrySource={entry.post && !entry.post.panel && !entry.post.sender &&
                  entry.post.id !== entry.id && visible[index-1]?.entry.post?.id !== entry.post.id
                  ? entry.post.id : undefined}
                discussionLink={discussions.links.get(entry.id)}
                asked={discussions.asked.has(entry.id)}
                recipients={entry.role === 'respond' && entry.post ? discussions.responders.get(entry.post.id) : undefined}
                outgoing={(entry.role === 'moderate' || entry.role === 'conclude') &&
                  visible[index+1]?.entry.role === 'respond' &&
                  visible[index+1]?.entry.post?.sender?.entryId === entry.id
                  ? discussions.responders.get(visible[index+1]!.entry.post!.id) : undefined}
                attached={entry.role === 'respond' && visible[index-1]?.entry.id === entry.post?.sender?.entryId}
                source={entry.relay?.phase === 'dispatch'
                  ? byId.get(entry.relay.rootId)
                  : entry.originId ? byId.get(entry.originId) : undefined}
                live={live[entry.id]}
                members={members}
                member={members.find((m) => m.id === entry.memberId)!}
                dispatch={dispatch}
                onEdit={
                  entry.status === 'stopped' || entry.status === 'failed' ? onEdit : undefined
                }
                unblockPeer={canAnswerPeer(entry, snapshot.entries)}
                retry={retryMode(entry, room, members, snapshot.entries)}
                access={entry.status === 'stopped' || entry.status === 'failed'
                  ? retryAccess(entry, members, snapshot.entries) : undefined}
                onReply={entry.question && !draft ? onReply : undefined}
                replying={entry.question && (!room.kind || entry.memberId === room.leadId)
                  ? draft.startsWith('关于“' + entry.result + '”') : undefined}
                showSource={showSource}
                stepOffsets={stepOffsets}
                requestOpen={expanded.has('request:' + entry.id)}
                expanded={expanded.has(entry.id) || (
                  !expanded.has('collapsed:' + entry.id) &&
                  (entry.status === 'running' || entry.status === 'stopping' || entry.status === 'failed')
                )}
                setDetails={setDetails}
                next={links.get(entry.id)}
                readHistory={readHistory}
              />
            ))}
          </div>
        )}
      </div>
      {selection.touch && (
        <button className="selection-action btn" aria-label="引用所选内容"
          onPointerDown={e => e.preventDefault()} onClick={() => selection.take(selection.touch!)}>
          <Quote size={14}/>引用
        </button>
      )}
      {!selection.touch && jump}
    </div>
  )
}

function heldLabel(entry: Entry) {
  return entry.relay?.held === 'scope' ? '已移出助理的项目范围' : '分工已更改'
}

const relayStatus: Record<string, string> = {
  unknown: '待核对', stopping: '停止中', queued: '排队中', running: '执行中',
  failed: '失败', stopped: '已停止', incomplete: '未交付',
}

function relayLine(summary: ReturnType<typeof relaySummary>, members: Member[], masterName: string, project?: string) {
  const { activeEntry, workerEntry, leadEntry, branchCount, status } = summary
  function name(e: Entry) {
    return authorName(members.find(m => m.id === e.memberId)!, e)
  }
  const path = leadEntry ? [name(leadEntry)] : []
  if (leadEntry && branchCount > 1) path.push(branchCount + ' 项任务')
  else if (workerEntry && workerEntry !== leadEntry) {
    path.push((leadEntry ? '' : '点名 ') + name(workerEntry))
  }

  const report = activeEntry.relay?.phase === 'return'
  const actor = status === 'permission' || status === 'help' ? (report ? masterName : name(activeEntry)) : undefined
  function stage() {
    if (status === 'done') return '已汇总'
    if (status === 'held') return heldLabel(activeEntry)
    if (status === 'permission') return '待授权'
    if (status === 'help') return '待回复'
    const phase = activeEntry.cooperation?.phase
    const task = report ? '汇总' : phase === 'return' ? '项目汇总'
      : phase === 'help' ? '处理求助' : ''
    if (task && status === 'queued') return '待' + task
    if (task && status === 'running') return report ? '助理汇总中' : task + '中'
    return task + relayStatus[status]
  }
  return { label: project + ' · ' + path.join(' → '), actor, state: stage() }
}

function IncomingRequest({ heading, text, open, toggle, readHistory }: {
  heading: string; text: string; open: boolean; toggle: () => void; readHistory: (el: HTMLElement) => void
}) {
  const long = longRequest(text)
  return <section className="incoming">
    <strong>{heading}</strong>
    <div className="request-text" inert={long && !open}><Reply text={text} /></div>
    {long && <button aria-expanded={open} onClick={e => {
      const section = e.currentTarget.parentElement!
      flushSync(toggle)
      if (open) section.scrollIntoView({ block: 'nearest' })
      readHistory(section)
    }}>{open ? '收起委托' : '展开完整委托'}</button>}
  </section>
}

const EntryView = memo(function EntryView({
  masterName = '助理',
  projectName,
  projectSource,
  deliveries,
  entry,
  retrySource,
  unblockPeer,
  discussionLink,
  part,
  at,
  asked,
  onCite,
  outgoing,
  recipients,
  attached,
  trail,
  member,
  source,
  canOpenQuote,
  members,
  live,
  dispatch,
  onReply,
  onEdit,
  retry,
  access,
  replying,
  stepOffsets,
  owner,
  locate,
  showSource,
  expanded,
  requestOpen,
  setDetails,
  next,
  readHistory,
}: Actions & {
  masterName?: string
  projectName?: string
  projectSource?: Entry
  deliveries?: React.ReactNode
  retrySource?: string
  unblockPeer: boolean
  discussionLink?: {target:string}
  part: 'post' | 'reply' | 'both'
  at: number
  asked: boolean
  outgoing?: Map<string, Entry>
  recipients?: Map<string, Entry>
  attached?: boolean
  trail?: Entry[]
  source?: Entry
  canOpenQuote: boolean
  replying?: boolean
  retry?: ReturnType<typeof retryMode>
  access?: string[]
  stepOffsets: Map<string, number>
  owner?: Entry
  locate?: (roomId: string, entryId: string) => void
  showSource: (id: string, details?: boolean, passage?: Passage) => void
  requestOpen: boolean
  expanded: boolean
  setDetails: (id: string, open: boolean) => void
  next?: Entry[]
  readHistory: (list: HTMLElement) => void
  entry: Entry
  member: Member
  members: Member[]
  live?: Live
}) {
  const { id, status, version, text, result, messageId } = entry
  const { run, pending, error } = useAction()
  const [resolve, setResolve] = useState(false)
  const [retryVersion, setRetryVersion] = useState<number>()
  const mobile = !!window.room.mobile
  const report = !!entry.reportIds?.length
  const links = [
    ...new Set([...(entry.originId ? [entry.originId] : []), ...(entry.reportIds ?? [])]),
  ]
  const ownerMember = owner && members.find((m) => m.id === owner.memberId)
  const delegated = entry.reportTo
  const post = entry.post
  const addressed = outgoing ?? recipients
  const tags = addressed && [...addressed.values()].map(e =>
    '@' + authorName(members.find(m => m.id === e.memberId)!, e)).join(' ')
  const senderMember = post?.sender && members.find(m => m.id === post.sender!.memberId)
  const excerpt = post?.quote && (canOpenQuote ?
    <button className="cited" aria-label="查看引用原文" title={post.quote.text}
      onClick={() => showSource(post.quote!.entryId, false, post.quote)}>
      <CornerLeftUp size={13} />
      <span className="truncate">{post.quote.text}</span>
    </button>
    : <span className="cited" title={post.quote.text}>
        <CornerLeftUp size={13} />
        <span className="truncate">{post.quote.text}</span>
      </span>
  )
  const event = entry.cooperation
  const sender =
    source &&
    authorName(
      members.find((m) => m.id === source.memberId)!,
      source,
    )
  const relay = entry.relay
  const incoming = relay?.phase === 'dispatch'
  const deleted = relay?.phase === 'return' && (!projectName || !projectSource)
  const missing = projectName ? '已删除聊天' : '已删除项目'
  const sourceLabel = incoming ? '查看' + masterName + '的原消息' : undefined
  const heading = incoming ? '来自 ' + masterName : turnHeading(entry, deleted ? missing : projectName ?? sender)
  const origins = relay?.removedAssistant ? null : relay && locate ? (
    <button className="source-link" disabled={deleted} title={deleted ? missing : sourceLabel} aria-label={sourceLabel}
      onClick={() => incoming
        ? locate(relay.masterRoomId, relay.rootId)
        : locate(projectSource?.roomId ?? relay.targetRoomId, projectSource?.id ?? relay.id)}>
      <CornerLeftUp size={15} />{incoming ? <NameLabel prefix="查看" name={masterName} suffix="的原消息" /> : '查看项目记录'}
    </button>
  ) : links.map((source) => {
    const label = report ? '查看结果来源' : delegated ? '原始请求' : entry.question ? '原问题' : '查看引用'
    return (
      <button
        className="source-link"
        key={source}
        title={label}
        aria-label={label}
        onClick={() => showSource(source)}
      >
        <CornerLeftUp size={15} />
        {label}
      </button>
    )
  })
  const folded = !expanded && hiddenNarration(entry)
  const output = folded || entry.role === 'arrange'
    ? ''
    : result || (status === 'running' || status === 'stopping' ? live?.text : '')
  const notify = members.find((m) => m.id === entry.reportTo)
  function answer(allow: boolean) {
    const question = live?.permission
    if (question) void run(() => window.room.answer(id, allow, question.requestId))
  }
  const label = labels[status]
  const busy = status === 'running' || status === 'stopping'
  function act(type: 'skipOpinion' | 'stop' | 'retry' | 'resolve' | 'reconcile') {
    void run(async () => {
      const ref={ entryId: id, roomId: entry.roomId, version }
      if (type==='retry' && retryVersion===version) {
        setRetryVersion(undefined)
        await dispatch({type, ...ref, confirmAccess:true})
      } else await dispatch({ type,...ref })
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
  if (asked && !output && !outgoing && !entry.stepCount && status === 'done') return null
  const retryAction = retry && (
    <button
      className="btn subtle"
      disabled={pending || (retry === 'edit' && !onEdit)}
      title={retry === 'edit' && !onEdit ? '输入框已有草稿' : undefined}
      onClick={(e) => {
        if (e.detail >= 2) return
        if (retry==='edit') onEdit?.(entry)
        else if (access?.length) setRetryVersion(version)
        else act('retry')
      }}
    >
      <RotateCcw size={13} />
      {entry.role === 'opinion' && status === 'stopped' ? '继续讨论'
        : entry.post?.panel ? '重试' : { message: '重新发送', edit: '重新编辑', summary: '重试汇总' }[retry]}
    </button>
  )
  return (
    <article
      tabIndex={-1}
      id={(part === 'post' ? 'post-' : 'entry-') + id}
      data-entry-id={id}
      data-status={part==='post'?undefined:status}
      data-role={part==='post'?'post':entry.role}
    >
      {incoming && (
        <IncomingRequest text={text} open={requestOpen} readHistory={readHistory}
          toggle={() => setDetails('request:' + id, !requestOpen)}
          heading={requestHeading(masterName, sender ?? members.find(m => m.id === relay.masterLeadId)?.name ?? '未指定',
            authorName(member, entry), relay)} />
      )}
      {!incoming && delegated && (
        <details className="delegation">
          <summary>
            <ChevronDown size={14} />
            <span className="truncate">
              {sender || notify?.name} → {authorName(member, entry)}
            </span>
          </summary>
          <div className="request-text">
            <Reply text={text} />
          </div>
        </details>
      )}
      {part!=='reply' && !incoming && !entry.question && !report && !delegated && (!post || post.id === id) && (!post?.sender || entry.role === 'respond') && (
        post?.sender ? (
          <div className="group-forward" data-sender={post.sender.name} data-attached={attached || undefined}>
            {!attached && <div className="entry-heading">
              {senderMember && <Avatar member={senderMember} />}
              <strong>{post.sender.name}</strong>
              <span className="mention-tag">{tags ?? '@' + authorName(member,entry)}</span>
            </div>}
            {excerpt}
            <div className="body-text" data-quote-part="text">{text}</div>
          </div>
        ) : (
          <div className="question">
            {excerpt}
            {entry.questionId && <small className="group-question-id">{entry.questionId}</small>}
            <div className="body-text" data-quote-part="text">
              <MarkedText text={text} mentions={post?.mentions} />
            </div>
          </div>
        )
      )}
      {part === 'post' ? null : entry.role === 'arrange' && status === 'done' ? (
        <>
          {discussionLink && <div className="group-decision">
            <button className="discussion-link" aria-label="查看讨论结论" title="查看讨论结论"
              onClick={()=>showSource(discussionLink.target)}>结论<ArrowDown size={13}/></button>
          </div>}
          {!!(entry.stepCount || live?.steps?.length) && <div className="answer">
            <div className="entry-heading"><Avatar member={member} /><strong>{authorName(member,entry)}</strong></div>
            {execution}
          </div>}
        </>
      ) : <div className="answer">
        <div className="entry-heading">
          <Avatar member={member} />
          <strong title={modelDetails(entry, entry.capability || entry.actor?.model || member.model || member.description)}>
            {authorName(member, entry)}
          </strong>
          {outgoing ? (
            <span className="mention-tag">{tags}</span>
          ) : discussionLink && entry.role!=='arrange' ? (
            <>
              <span className="message-kind">结论</span>
              <button className="discussion-link" aria-label="查看讨论原问题" title="查看讨论原问题"
                onClick={()=>showSource(discussionLink.target)}>原问题<CornerLeftUp size={13}/></button>
            </>
          ) : trail ? (
            <HandoffMenu
              trail={trail}
              members={members}
              heading={heading}
              showSource={showSource}
            />
          ) : (
            heading && <span className="message-kind">{heading}</span>
          )}

          {retrySource && <button className="discussion-link" aria-label="查看重试的原问题" title="查看重试的原问题"
            onClick={()=>showSource(retrySource)}>原问题<CornerLeftUp size={13}/></button>}
          <time title={new Date(at).toLocaleString()}>{time.format(at)}</time>
          {onCite && messageId && status==='done' && output && !asked && <button className="group-message-id"
            aria-label={'引用消息 '+messageId} title="引用完整答复" onClick={()=>onCite(messageId)}>{messageId}</button>}
          {status === 'done' && output && <CopyAction text={result} />}
          {member.archived && <span className="message-kind">已归档</span>}
          {!report && !post?.quote && origins}
          {(status === 'failed' || status === 'unknown') && (
            <span className={'status ' + status}>{label}</span>
          )}
        </div>
        {entry.task && <div className="task-label">
          <strong>{entry.task.title}</strong> · {entry.task.replyFor
            ? '答复 ' + entry.task.replyFor.fromTaskKey + ' · ' + entry.task.replyFor.title
            : entry.task.waitingPeer
              ? (entry.task.waitingPeer.replyId ? '已收到答复' : '等待同伴答复') +
                ' · ' + entry.task.waitingPeer.toTaskKey + ' · ' + entry.task.waitingPeer.title
              : entry.task.help || (entry.status === 'done' && entry.task.delivery ? '已交付' :
                entry.task.progress || entry.task.instruction)}
        </div>}
        {unblockPeer && entry.task?.waitingPeer && (
          <HelpReply entry={entry} sender={entry.task.waitingPeer.toTaskKey}
            question={entry.task.waitingPeer.title} dispatch={dispatch} />
        )}
        {(entry.relay?.held || event?.held) && (
          <div className="shared-update" data-help>
            <ShieldAlert size={15} />
            <span>{heldLabel(entry)}{entry.relay?.phase === 'dispatch' ? ' · 结果未转发' : '，未自动转交'}</span>
          </div>
        )}
        {event?.progress && (busy || expanded || !entry.stepCount) && (
          <div className="shared-update">
            <Radio size={15} aria-label="共享进度" />
            <span>{event.progress}</span>
          </div>
        )}
        {event?.question && (
          <div className="shared-update" data-help>
            <MessageCircleQuestion size={15} />
            <span>
              <strong>向项目负责人求助</strong>
              {event.question}
            </span>
          </div>
        )}
        {execution}
        {status==='running' && live?.activity===discussionReminder && <p className="note warning" role="status">{discussionReminder}</p>}
        {(status === 'queued' || status === 'stopped') && (
          <div className="delivery-state">
            {status === 'queued' ? <Clock3 size={14} /> : <CircleStop size={14} />}
            {owner && ownerMember && locate ? (
              <button
                className="queue-owner"
                title={'转到 ' + ownerMember.name + ' 的执行'}
                aria-label={'转到 ' + ownerMember.name + ' 的执行'}
                onClick={() => locate(owner.roomId, owner.id)}
              >
                <span className="truncate">
                  {queueLabel(owner, ownerMember)}
                </span>
                <ArrowUpRight size={14} />
              </button>
            ) : (
              <span>{entry.inference?.absent ? (entry.inference.absent==='timeout'?'超时缺席':'已跳过') : status === 'stopped' && !entry.startedAt ? '已撤回' : labels[status]}</span>
            )}
            {status === 'queued' ? (
              <button disabled={pending} onClick={() => act('stop')}>
                {entry.role === 'opinion' ? '停止讨论' : '撤回'}
              </button>
            ) : (
              retryAction
            )}
          </div>
        )}
        {output && <div data-quote-part={status === 'done' ? 'result' : undefined}><Reply text={output} /></div>}
        {event?.answer && (
          <div className="shared-update">
            <CornerDownRight size={15} />
            <span>
              <strong>{event.answeredByUser ? '你的答复' : '答复'}</strong>
              {event.answer}
            </span>
          </div>
        )}
        {(expanded || (!entry.stepCount && !live?.steps?.length)) && next && (
          <div className="execution-links">
            {next.map((turn) => {
              const target = members.find((m) => m.id === turn.memberId)
              if (!target) return null
              const action = handoffAction(turn)
              return (
                <button
                  key={turn.id}
                  aria-label={'前往 ' + authorName(target, turn) + ' 的' + action + '记录'}
                  onClick={() => showSource(turn.id, true)}
                >
                  <ArrowRight size={14} />
                  <Avatar member={target} />
                  <span className="truncate">{authorName(target, turn)}</span>
                  <span>{action}</span>
                </button>
              )
            })}
          </div>
        )}
        {needsHelpReply(entry) && sender && source?.cooperation?.question && (
          <HelpReply
            entry={entry}
            sender={sender}
            question={source.cooperation.question}
            dispatch={dispatch}
          />
        )}
        {report && (
          <div className="origins">
            {origins}
            <details className="shared">
              <summary>
                <ChevronDown size={14} />
                查看转发内容
              </summary>
              <div className="note wrap">{text}</div>
            </details>
          </div>
        )}
        {entry.recovery && <div className="note wrap">{entry.recovery}</div>}
        {live?.permission && status === 'running' && (
          <div key={live.permission.requestId} role="alert" className="permission">
            <strong tabIndex={-1}>
              <ShieldAlert size={17} />
              {member.name} 请求本次授权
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
                仅允许本次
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
          {replying !== undefined && !member.archived && (
            <button
              className="btn secondary"
              title={!onReply ? '输入框已有草稿' : undefined}
              disabled={!onReply || member.archived}
              onClick={() => onReply?.(entry)}
            >
              {replying ? '已引用问题' : '回复问题'}
            </button>
          )}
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
          {status==='running' && ['opinion','alternative','respond'].includes(entry.role??'') &&
            <button disabled={pending} onClick={()=>act('skipOpinion')}>跳过此人</button>}
          {status === 'failed' && retryAction}
        </div>
      </div>}
      {retryVersion===version && retry && !!access?.length && (
        <Dialog title="按原权限重试？" onClose={()=>setRetryVersion(undefined)}>
          {access.map(label=><p key={label} className="wrap">{label}</p>)}
          <div className="action-row">
            <button className="btn subtle" onClick={()=>setRetryVersion(undefined)}>取消</button>
            <button className="btn primary" disabled={pending} onClick={()=>act('retry')}>确认重试</button>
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
      {deliveries}
      {entry.removedRelay && <small className="scan-result">原项目聊天已删除</small>}
    </article>
  )
})

function HandoffMenu({
  trail,
  members,
  heading,
  showSource,
}: {
  trail: Entry[]
  members: Member[]
  heading: string
  showSource: (id: string) => void
}) {
  const menu = 'handoff-' + trail.at(-1)!.id
  const branches = trail.filter((e) => e.cooperation?.phase === 'work').length
  return (
    <>
      <button
        className="message-kind history"
        title="本轮协作记录"
        aria-label="本轮协作记录"
        popoverTarget={menu}
      >
        {branches > 1 ? branches + ' 次委托' : heading || '协作记录'}
        <ChevronDown size={12} />
      </button>
      <nav
        id={menu}
        popover="auto"
        className="handoff-trail"
        data-list={branches > 1 || trail.length > 3 || undefined}
        aria-label="本轮协作"
      >
        {trail.map((step, index) => {
          const member = members.find((m) => m.id === step.memberId)
          if (!member) return null
          const label = handoffStage(step)
          const status = step.status === 'done' ? '' : labels[step.status]
          const name = authorName(member, step)
          return (
            <div
              key={step.id}
              data-branch={(branches > 1 && step.cooperation?.phase === 'work') || undefined}
            >
              {index > 0 && <ArrowRight size={13} />}
              <button
                title={[name, label, labels[step.status]].join(' · ')}
                onClick={() => {
                  document.getElementById(menu)?.hidePopover()
                  showSource(step.id)
                }}
              >
                <Avatar member={member} />
                <span className="truncate">{name}</span>
                <small data-status={step.status}>{status || label}</small>
              </button>
            </div>
          )
        })}
      </nav>
    </>
  )
}
