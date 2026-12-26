import { flushSync } from 'react-dom'
import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUpRight,
  Check,
  ClipboardList,
  CornerLeftUp,
  FolderOpen,
  LoaderCircle,
  PencilLine,
  Square,
} from 'lucide-react'
import { TaskFacts, TaskHeading } from './TaskFacts'
import type { Live } from './live'
import { ReviewDialog, type Operation } from './ReviewDialog'
import type { Entry, Member, Status, Room } from '../app/public'
import { Avatar, Dialog, type Dispatch, useAction } from './controls'

const labels: Record<Status, string> = {
  draft: '待批准',
  queued: '排队中',
  running: '执行中',
  stopping: '停止中',
  stopped: '已停止',
  review: '待验收',
  accepted: '已接受',
  done: '已完成',
  failed: '失败',
  unknown: '待核对',
}

const historyPage = 60
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
type Actions = {
  dispatch: Dispatch
  onReply?: (question: Entry) => void
  onEdit: (input: { text: string; entry?: Entry }) => void
}

export function Conversation({
  entries,
  room,
  live,
  members,
  tasksOnly,
  draft,
  sent,
  onShowAll,
  recipient,
  onConnect,
  dispatch,
  onEdit,
  onReply,
}: Actions & {
  entries: Entry[]
  room: Room
  live: Record<string, Live>
  members: Member[]
  tasksOnly: boolean
  draft: string
  sent: number
  recipient?: Member
  onConnect?: () => void
  onShowAll: () => void
}) {
  // Keep the recent conversation cheap to open. The task list and pending
  // permissions always cover the whole project, including earlier messages.
  const [first, setFirst] = useState(() => Math.max(0, entries.length - historyPage))
  const permission = entries.findIndex((e) => live[e.id]?.permission)
  const start = permission < 0 ? first : Math.min(first, permission)
  const visible = tasksOnly
    ? entries.filter((e) => e.kind === 'task' || live[e.id]?.permission)
    : entries.slice(start)
  const scroll = useRef<HTMLDivElement>(null)
  const [away, setAway] = useState(false)
  const request = entries[permission]
  const hasMessages = visible.length > 0
  const showSource = useCallback(
    (id: string) => {
      const index = entries.findIndex((e) => e.id === id)
      if (index < 0) return
      onShowAll()
      setFirst((previous) => Math.min(previous, index))
    },
    [entries, onShowAll],
  )

  function earlier() {
    const el = scroll.current!
    const distance = el.scrollHeight - el.scrollTop
    flushSync(() => setFirst(Math.max(0, start - historyPage)))
    el.scrollTop = el.scrollHeight - distance
  }

  useLayoutEffect(() => {
    setAway(false)
  }, [tasksOnly, sent])

  // A longer draft, keyboard or incoming reply can all change the available height.
  useLayoutEffect(() => {
    const el = scroll.current!
    if (away || !el.firstElementChild || !hasMessages) return
    const follow = () => {
      el.scrollTop = el.scrollHeight
      if (request) el.querySelector('.permission')?.scrollIntoView({ block: 'nearest' })
    }
    follow()
    const observer = new ResizeObserver(follow)
    observer.observe(el)
    observer.observe(el.firstElementChild)
    return () => observer.disconnect()
  }, [away, hasMessages, tasksOnly, request?.id])

  useLayoutEffect(() => {
    if (request) scroll.current?.querySelector('.permission')?.scrollIntoView({ block: 'nearest' })
  }, [request?.id, tasksOnly])

  return (
    <div className="feed">
      <div
        ref={scroll}
        className="conversation"
        aria-label={tasksOnly ? '任务记录' : '对话记录'}
        role="log"
        onScroll={(event) => {
          const el = event.currentTarget
          setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 64)
        }}
      >
        {!hasMessages ? (
          tasksOnly ? (
            <div className="welcome">
              <ClipboardList size={30} />
              <h2>还没有任务</h2>
              <button className="btn secondary" onClick={onShowAll}>
                返回对话
              </button>
            </div>
          ) : (
            <div className="welcome starter">
              <div className="motif" aria-hidden="true">
                <span className="terminal-glyph" />
                <span className="reply-glyph" />
              </div>
              <h2 className="truncate" title={recipient?.name}>
                {recipient?.driver ? '与 ' + recipient.name + ' 协作' : '开始协作'}
              </h2>
              <div className="intro">
                <span className="truncate">
                  {!recipient
                    ? '选择一位成员开始对话'
                    : recipient.driver
                      ? [recipient.description, recipient.model].filter(Boolean).join(' · ')
                      : '当前为本机模拟'}
                </span>
                {onConnect && (
                  <button onClick={onConnect} title="添加真实成员并设为项目主控">
                    接入主控
                    <ArrowUpRight size={14} />
                  </button>
                )}
              </div>
            </div>
          )
        ) : (
          <div className="messages">
            {!tasksOnly && start > 0 && (
              <button className="btn subtle earlier" onClick={earlier}>
                加载更早的消息
              </button>
            )}
            {visible.map((entry) => (
              <EntryView
                key={entry.id}
                entry={entry}
                live={live[entry.id]}
                members={members}
                room={room}
                member={members.find((m) => m.id === entry.memberId)!}
                dispatch={dispatch}
                onEdit={onEdit}
                onReply={entry.question && !draft ? onReply : undefined}
                replying={entry.question && draft.startsWith('关于“' + entry.result + '”')}
                showSource={showSource}
              />
            ))}
          </div>
        )}
      </div>
      {away && hasMessages && (
        <button
          className="jump"
          aria-label="回到最新消息"
          title="回到最新消息"
          onClick={() => setAway(false)}
        >
          <ArrowDown size={17} />
        </button>
      )}
    </div>
  )
}

const EntryView = memo(function EntryView({
  entry,
  member,
  members,
  room,
  live,
  dispatch,
  onEdit,
  onReply,
  replying,
  showSource,
}: Actions & {
  replying?: boolean
  showSource: (id: string) => void
  entry: Entry
  member: Member
  members: Member[]
  room: Room
  live?: Live
}) {
  const { id, status, kind, version, text, createdAt, result } = entry
  const { run, pending, error } = useAction()
  const [resolve, setResolve] = useState(false)
  const [operation, setOperation] = useState<Operation>()
  const mobile = !!window.room.mobile
  const task = kind === 'task'
  const readOnly = task && !!entry.role && entry.role !== 'execute'
  const report = entry.reportIds?.length || id.startsWith('report-')
  const links = [
    ...new Set([
      ...(entry.originId ? [entry.originId] : []),
      ...(entry.reportIds ?? []).filter((source) => !/^(check|external)-/.test(source)),
    ]),
  ]
  const heading = entry.question ? '待澄清' : report ? '汇报' : entry.direct ? '直发' : ''
  const origins = links.map((source) => {
    const label = (report ? '关联任务' : '查看来源') + ' #' + source.slice(0, 6)
    return (
      <button
        className="source-link"
        key={source}
        title={label}
        aria-label={label}
        onClick={() => {
          showSource(source)
          requestAnimationFrame(() =>
            document.getElementById('entry-' + source)?.scrollIntoView({ block: 'center' }),
          )
        }}
      >
        <CornerLeftUp size={15} />
        {report && label}
      </button>
    )
  })
  const completed = status === 'accepted' || status === 'review'
  const output = result || (status === 'running' ? live?.text : '')
  const notify = members.find((m) => m.id === entry.reportTo)
  const hasChanges = !!entry.changes?.diff && !entry.changes.blocked
  const delivery = entry.proposal || result
  function answer(allow: boolean) {
    const question = live?.permission
    if (question) void run(() => window.room.answer(id, allow, question.requestId))
  }
  const label = entry.external
    ? '等待外部结果'
    : !task && status === 'running'
      ? '回复中'
      : labels[status]
  const busy = status === 'running' || status === 'stopping'
  function act(type: 'approve' | 'stop' | 'retry' | 'accept' | 'resolve' | 'reconcile') {
    void run(async () => {
      await dispatch({ type, entryId: id, roomId: entry.roomId, version })
    })
  }

  return (
    <article
      id={'entry-' + id}
      data-entry-id={id}
      data-kind={kind}
      data-status={status}
      data-role={entry.role}
    >
      {!task && !entry.question && !report && (
        <div className="question">
          <div className="body-text">{text}</div>
        </div>
      )}
      <div className={task ? 'task-card' : 'answer'}>
        <div className="entry-heading">
          {task ? (
            <TaskHeading entry={entry} member={member} />
          ) : (
            <>
              <Avatar member={member} />
              <strong title={member.model || member.description}>{member.name}</strong>
              {heading && <span className="message-kind">{heading}</span>}
              <time title={new Date(createdAt).toLocaleString()}>{time.format(createdAt)}</time>
            </>
          )}
          {member.archived && <span className="message-kind">已归档</span>}
          {!report && origins}
          {status !== 'done' && (
            <span className={'status ' + status}>
              {busy && <LoaderCircle className="spin" size={13} />}
              {label}
            </span>
          )}
        </div>
        {task && <TaskFacts entry={entry} member={member} notify={notify} />}
        {output &&
          (task && entry.changes && /^\s*(?:```(?:diff|patch)|diff --git |--- a\/)/.test(output) ? (
            <details className="shared">
              <summary>任务结果与补丁</summary>
              <div className="note code wrap">{output}</div>
            </details>
          ) : (
            <div className={task ? 'body-text result' : 'body-text'}>{output}</div>
          ))}
        {report && (
          <div className="origins">
            {origins}
            <details className="shared">
              <summary>已授权的汇报内容</summary>
              <div className="note wrap">{text}</div>
            </details>
          </div>
        )}
        {entry.externalNote && (
          <div className="body-text result">
            外部交接记录（用户填写）{'\n'}
            {entry.externalNote}
          </div>
        )}
        {!task && entry.externalNote && entry.recovery && (
          <div className="note wrap">{entry.recovery}</div>
        )}
        {entry.proposal && status === 'done' && (
          <div className="proposal note wrap">
            <strong>任务建议</strong>
            <p>{entry.proposal}</p>
          </div>
        )}
        {live?.permission && status === 'running' && (
          <div role="alert" className="permission">
            <strong>{member.name} 请求本次授权</strong>
            <p className="wrap code">{live.permission.description}</p>
            <div className="action-row">
              <button className="btn secondary" disabled={pending} onClick={() => answer(false)}>
                拒绝
              </button>
              <button className="btn primary" disabled={pending} onClick={() => answer(true)}>
                仅允许本次
              </button>
            </div>
          </div>
        )}
        {entry.changes && (
          <div className="files">
            <span className="hint">
              {entry.applied ? '已应用 · ' : ''}
              {entry.changes.files.length} 个文件
            </span>
            {(entry.changes.files.length > 0 || entry.changes.diff) && (
              <button className="btn subtle" onClick={() => setOperation('diff')}>
                查看差异
              </button>
            )}
            {!mobile && entry.worktree && (
              <button
                className="btn subtle"
                disabled={pending}
                title={entry.worktree}
                onClick={() => void run(() => window.room.open(id, 'folder'))}
              >
                <FolderOpen size={15} />
                打开工作区
              </button>
            )}
          </div>
        )}
        {mobile && !entry.inPlace && status === 'accepted' && !entry.applied && hasChanges && (
          <p className="hint">请在电脑端核对变更。</p>
        )}
        {entry.changes?.blocked && <p className="note warning">{entry.changes.blocked}</p>}
        {!mobile && entry.worktree && !entry.changes && (
          <button
            className="btn subtle"
            title={entry.worktree}
            disabled={pending}
            onClick={() => void run(() => window.room.open(id, 'folder'))}
          >
            <FolderOpen size={15} />
            打开工作区
          </button>
        )}
        {(entry.error || error) && (
          <p role="alert" className="failure">
            {error || entry.error}
          </p>
        )}
        <div className="action-row">
          {entry.question && (
            <button
              className="btn secondary"
              title={!onReply ? '输入框已有草稿' : undefined}
              disabled={!onReply || member.archived}
              onClick={() => onReply?.(entry)}
            >
              {replying ? '已引用问题' : '回复问题'}
            </button>
          )}
          {status === 'draft' && (
            <>
              {!(mobile && entry.inPlace) && (
                <button className="btn primary" disabled={pending} onClick={() => act('approve')}>
                  {readOnly ? '批准并发送' : entry.inPlace ? '批准直接修改' : '批准并执行'}
                </button>
              )}
              {mobile && entry.inPlace ? (
                <span className="hint">请在电脑端编辑并确认直接写入。</span>
              ) : (
                <button
                  className="btn secondary"
                  disabled={pending}
                  onClick={() => onEdit({ entry, text })}
                >
                  <PencilLine size={14} />
                  编辑
                </button>
              )}
              <button className="btn subtle" disabled={pending} onClick={() => act('stop')}>
                放弃草稿
              </button>
            </>
          )}
          {status === 'queued' && (
            <button className="btn secondary" disabled={pending} onClick={() => act('stop')}>
              撤回
            </button>
          )}
          {status === 'running' && (
            <button className="btn danger" disabled={pending} onClick={() => act('stop')}>
              <Square size={13} />
              停止
            </button>
          )}
          {status === 'unknown' &&
            entry.external &&
            (mobile ? (
              <span className="hint">请在电脑端带回外部结果。</span>
            ) : (
              <button className="btn secondary" onClick={() => setOperation('returnExternal')}>
                带回结果
              </button>
            ))}
          {status === 'unknown' && !entry.external && !mobile && entry.project && (
            <button className="btn secondary" disabled={pending} onClick={() => act('reconcile')}>
              重新核对
            </button>
          )}
          {status === 'unknown' && !entry.external && mobile && entry.inPlace && (
            <span className="hint">请在电脑端核对直接写入的状态。</span>
          )}
          {status === 'unknown' && !entry.external && !(mobile && entry.inPlace) && (
            <button className="btn secondary" disabled={pending} onClick={() => setResolve(true)}>
              核对状态
            </button>
          )}
          {status === 'review' && (
            <button className="btn primary" disabled={pending} onClick={() => act('accept')}>
              <Check size={14} />
              接受
            </button>
          )}
          {status === 'review' && !mobile && entry.worktree && !entry.inPlace && (
            <button className="btn secondary" onClick={() => setOperation('verify')}>
              运行测试
            </button>
          )}
          {completed && (entry.project || readOnly) && (
            <button className="btn secondary" onClick={() => setOperation('review')}>
              发送复核
            </button>
          )}
          {!mobile &&
            !entry.inPlace &&
            status === 'accepted' &&
            entry.worktree &&
            hasChanges &&
            !entry.applied && (
              <button className="btn primary" onClick={() => setOperation('apply')}>
                应用变更
              </button>
            )}
          {!mobile &&
            status === 'accepted' &&
            !entry.inPlace &&
            entry.applied &&
            entry.worktree && (
              <button className="btn subtle" onClick={() => setOperation('cleanup')}>
                清理工作区
              </button>
            )}
          {!member.archived && ['stopped', 'failed', 'accepted', 'review'].includes(status) && (
            <button className="btn subtle" disabled={pending} onClick={() => act('retry')}>
              {task ? '重新起草' : '重新发送'}
            </button>
          )}
          {status === 'done' && delivery && !entry.question && (
            <button className="btn subtle" onClick={() => onEdit({ text: delivery })}>
              <ClipboardList size={14} />
              转为任务
            </button>
          )}
          {!mobile &&
            !entry.question &&
            !report &&
            !readOnly &&
            room.project &&
            !busy &&
            ['done', 'draft', 'review', 'accepted', 'stopped', 'failed'].includes(status) && (
              <button className="btn subtle" onClick={() => setOperation('official')}>
                交给官方应用
              </button>
            )}
        </div>
      </div>
      {operation && (
        <ReviewDialog
          op={operation}
          entry={entry}
          room={room}
          members={members}
          dispatch={dispatch}
          onClose={() => setOperation(undefined)}
        />
      )}
      {resolve && (
        <Dialog title="核对状态" onClose={() => setResolve(false)}>
          {entry.recovery && <p className="note wrap">{entry.recovery}</p>}
          <p>上次运行中断，尚未确认结果。确认已停止后才能重新发起，本次操作不会重发。</p>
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
