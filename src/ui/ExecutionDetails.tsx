import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  ArrowDown,
  ArrowUpRight,
  ChevronRight,
  CircleStop,
  Clock3,
  CornerDownRight,
  FilePenLine,
  FileSearch,
  FolderInput,
  Globe,
  LoaderCircle,
  List,
  Search,
  Terminal,
  MessageSquare,
  MessagesSquare,
  Trash2,
  Wrench,
} from './icons'
import { modelDetails } from './workspace-view'
import type { ChatSource, Entry, ExecutionStep } from '../app/public'
import { collaborationAction, isChatRead, isNoteKind } from '../app/public'
import type { Live } from './live'
import { duration } from './duration'
import { effortLabel } from './workspace-view'
import { FileNavigation, Inline } from './Reply'
import { CopyAction } from './controls'

const kinds = {
  update: ['更新进度', MessageSquare],
  summary: ['思考摘要', List],
  thinking: ['原生思考', List],
  read: ['读取', FileSearch],
  edit: ['编辑', FilePenLine],
  delete: ['删除', Trash2],
  move: ['移动', FolderInput],
  command: ['运行命令', Terminal],
  search: ['查找', Search],
  fetch: ['访问网页', Globe],
  delegate: ['向成员分派任务', CornerDownRight],
  tool: ['调用工具', Wrench],
} as const

function toolLabel(name?: string) {
  if (name === 'update_steps' || name === 'update_plan') return '更新计划'
  return collaborationAction(name)
}

type ChatLink = { title: string; excerpt: string; open: () => void }
export const ChatNavigation = createContext<
  ((source: ChatSource) => ChatLink | undefined) | undefined
>(undefined)

function SourceLink({ chat, match, list }: { chat: ChatLink; match?: boolean; list?: boolean }) {
  const name = (match ? '定位匹配 · ' : '查看原文 · ') + chat.title
  return (
    <button
      className="step-source"
      onClick={chat.open}
      aria-label={list ? name + ' · ' + chat.excerpt : name}
      title={name}
    >
      <span className="truncate">{match && !list ? '1 条匹配' : chat.title}</span>
      {list && <span className="truncate">{chat.excerpt}</span>}
      <ArrowUpRight size={13} />
    </button>
  )
}

function preview(step: ExecutionStep) {
  if ((step.kind === 'thinking' || step.kind === 'summary') && step.detail) {
    const text = step.detail.trimEnd()
    const line = text.slice(text.lastIndexOf('\n') + 1).trim().replace(/\*\*|__|`/g, '')
    return line.length > 64 ? '…' + Array.from(line).slice(-60).join('') : line
  }
  if (step.kind !== 'command' || !step.detail || !step.command?.includes('\n')) return step.detail
  return step.command.replace(/\r?\n/g, ' ↵ ')
}

export function Elapsed({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const seconds = Math.floor((now - start) / 1000)
  return seconds > 0 ? (
    <span className="elapsed" aria-live="off">
      {duration(seconds * 1000)}
    </span>
  ) : null
}

const clock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})
function extraParameters(step: ExecutionStep) {
  if (!step.command || !step.parameters) return step.parameters
  // The command already has a dedicated, copyable line.
  try {
    const input = JSON.parse(step.parameters)
    if (!input || Array.isArray(input) || typeof input !== 'object') return step.parameters
    for (const key of ['command', 'CommandLine', 'cmd'])
      if (input[key] === step.command) delete input[key]
    const keys = Object.keys(input)
    if (!keys.length) return
    return JSON.stringify(input, null, keys.length === 1 ? 0 : 2)
  } catch {
    return step.parameters
  }
}

function Drawer({ step, state, waiting }: { step: ExecutionStep; state: string; waiting: boolean }) {
  const running = state === '进行中'
  const progress = useRef<HTMLDivElement>(null)
  const followProgress = useRef(running)
  useLayoutEffect(() => {
    const el = progress.current
    if (el && followProgress.current) el.scrollTop = el.scrollHeight
  }, [step.progressLog, state])
  const output = useRef<HTMLPreElement>(null)
  const following = useRef(step.state === 'running')
  useLayoutEffect(() => {
    const el = output.current
    if (el && following.current) el.scrollTop = el.scrollHeight
  }, [step.output, step.outputOffset])
  const parameters = extraParameters(step)
  const command = step.command ?? (step.kind === 'command' ? step.detail : undefined)
  const content =
    step.output ?? (!step.tool && step.kind !== 'command' && step.state === 'failed' ? step.detail : undefined)
  const details = step.tool || step.parameters || step.progressLog?.length
  const end = step.endedAt ? clock.format(step.endedAt) : ''
  return (
    <div className="step-drawer">
      {details && (
        <div className="step-section">
          <span>调用参数</span>
          {step.tool && <code>{step.tool}</code>}
          {parameters && step.parameters && <CopyAction subject="调用参数" text={step.parameters} />}
        </div>
      )}
      {command && (
        <div className="command-line">
          <pre className="step-command">$ {command}</pre>
          <CopyAction command text={command} />
        </div>
      )}
      {parameters && <pre className="step-params" tabIndex={0}>{parameters}</pre>}
      {details && !step.parameters && !command &&
        <div className="step-empty">{step.restricted ? '参数已隐藏' : running ? '等待参数…' : '未提供参数'}</div>}
      {details && (
        <>
          <div className="step-section"><span>执行过程</span></div>
          <div className="step-events" ref={progress}
            onScroll={({currentTarget: el}) => {
              followProgress.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16
            }}>
            {step.at !== step.endedAt &&
              <div><time>{clock.format(step.at)}</time><span>开始调用</span></div>}
            {!!step.progressOmitted && <div>已省略较早的 {step.progressOmitted} 条进度</div>}
            {step.progressLog?.map((item, i) => (
              <div key={i}><time>{clock.format(item.at)}</time><span>{item.text}</span></div>
            ))}
            <div data-current={running || undefined}><time>{end}</time>
              <span>{running && waiting ? '等待授权' : state}</span>
            </div>
          </div>
          <div className="step-section">
            <span>返回结果</span>
            {content && <CopyAction subject="返回结果" text={content} />}
          </div>
        </>
      )}
      {step.truncated && <span>仅保留最近输出</span>}
      {content ? (
        <pre
          className="step-output"
          ref={output}
          tabIndex={0}
          onScroll={({ currentTarget: el }) => {
            following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16
          }}
        >
          {content}
        </pre>
      ) : (
        <div className="step-empty">
          {step.restricted ? '内容已隐藏' : running ? (waiting ? '等待授权' : '等待输出…') :
            details ? '工具未返回可展示的内容' : null}
        </div>
      )}
      {(step.summary || step.exitCode !== undefined) && (
        <div className="test-outcome">
          {step.summary}
          {step.summary && step.exitCode !== undefined && ' · '}
          {step.exitCode !== undefined && (
            <span className="exit-code" data-error={step.exitCode !== 0 || undefined}>
              退出码 {step.exitCode}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

const Step = memo(function Step({
  step,
  status,
  waiting,
  pin,
}: {
  pin: (index: number | null) => void
  waiting: boolean
  step: ExecutionStep
  status: Entry['status']
}) {
  const [expanded, setExpanded] = useState(false)
  const navigation = useContext(FileNavigation)
  const resolve = useContext(ChatNavigation)
  const search = step.detail === 'search_project_messages' || step.detail==='search_discussion'
  const sources =
    resolve && !!step.sources?.length
      ? (step.sources?.flatMap((source) => resolve(source) ?? []) ?? [])
      : []
  const multiple = search && (step.matches ?? 0) > 1 && sources.length > 0
  const [label, DefaultIcon] = kinds[step.kind]
  const Icon =
    step.kind !== 'tool'
      ? DefaultIcon
      : step.detail === 'list_project_chats'
        ? MessagesSquare
        : step.detail === 'search_project_messages'
          ? Search
          : step.detail === 'read_project_chat'
            ? MessageSquare
            : DefaultIcon
  const action = step.kind === 'tool' && toolLabel(step.detail)
  const active = status === 'running' || status === 'stopping'
  const state =
    step.state !== 'running' || active ? step.state : status === 'stopped' ? 'stopped' : 'unknown'
  const elapsed =
    step.durationMs ?? (step.endedAt && step.endedAt > step.at ? step.endedAt - step.at : undefined)
  const change = ['edit', 'move', 'delete'].includes(step.kind)
  const states = {
    running: ['进行中', LoaderCircle],
    done: ['完成', null],
    failed: ['失败', null],
    stopped: ['已停止', CircleStop],
    unknown: ['未确认', Clock3],
  } as const
  const [result, Mark] = states[state]
  const time = clock.format(step.at)
  if (isNoteKind(step.kind) && step.detail)
    return (
      <li className="step-note" title={label + ' · ' + time} data-note={step.kind}>
        <Icon size={15} aria-label={step.kind === 'update' ? '进度' : label} />
        <span>
          {step.kind !== 'update' && <span className="step-note-label">{label}</span>}
          <Inline text={step.detail} />
        </span>
      </li>
    )
  const command = step.kind === 'command'
  const toggle =
    multiple ||
    !!step.tool ||
    !!step.parameters ||
    !!step.progressLog?.length ||
    !!step.command ||
    !!step.output ||
    !!step.summary ||
    step.exitCode !== undefined ||
    (command && !!step.detail) ||
    (state === 'failed' && !!step.detail && !action)
  const title =
    command && (expanded || step.detail) ? (
      expanded ? (
        <span>命令详情</span>
      ) : (
        <code>{preview(step)}</code>
      )
    ) : (
      <>
        <span title={action && !isChatRead(step.detail) ? step.detail : undefined}>
          {action || label}
        </span>
        {action &&
          step.matches !== undefined &&
          (step.detail === 'list_project_chats' ? (
            <span>{step.matches} 个聊天</span>
          ) : search && (multiple || !sources.length) ? (
            <span>{step.matches} 条匹配</span>
          ) : null)}
        {!action && step.tool && step.kind === 'tool' && <code>{step.tool}</code>}
        {!action && step.detail && !(step.tool && step.kind === 'tool') &&
          !(expanded && step.command) && <code>{step.detail}</code>}
      </>
    )
  const durationHint =
    step.durationMs !== undefined ? '工具报告的耗时' : '从请求到完成，含等待授权的时间'
  const timing = elapsed === undefined ? undefined : elapsed < 1 ? '<1 毫秒' : duration(elapsed)
  const info = [time, result, timing, timing && durationHint].filter(Boolean).join(' · ')
  const paths = command
    ? step.files?.filter((file) => !(step.command || step.detail)?.includes(file))
    : step.files
  return (
    <li data-step-state={state} data-step-index={step.index} title={info} aria-description={info}>
      <Icon size={15} />
      <div className="step-content">
        {toggle ? (
          <button
            className="step-toggle"
            aria-label={command && step.detail ? label + ' ' + step.detail : undefined}
            aria-expanded={expanded}
            onClick={() => {
              pin(expanded ? null : step.index)
              setExpanded(!expanded)
            }}
          >
            {title}
            <ChevronRight size={13} />
          </button>
        ) : (
          title
        )}
        {!multiple && sources[0] && <SourceLink chat={sources[0]} match={search} />}
        {paths?.map((file) =>
          navigation ? (
            <button
              key={file}
              className="step-file"
              aria-label={change && navigation.inspect ? '查看 ' + file + ' 的改动' : '打开文件 ' + file}
              title={(change && navigation.inspect ? '查看改动 · ' : '打开文件 ') + file}
              onClick={() => (change && navigation.inspect ? navigation.inspect : navigation.open)(file)}
            >
              <code>{file}</code>
            </button>
          ) : (
            <code key={file}>{file}</code>
          ),
        )}
        {!expanded && state === 'running' && step.progress &&
          <span className="step-progress">{step.progress}</span>}
        {!expanded && state !== 'failed' && step.summary && (
          <span className="test-outcome">{step.summary}</span>
        )}
      </div>
      <span className="step-outcome">
        {(state === 'failed' || state === 'unknown') && result}
        {elapsed !== undefined && (expanded || elapsed >= 1000) && <span>{timing}</span>}
        {Mark && (
          <Mark className={state === 'running' ? 'spin' : ''} size={13} aria-label={result} />
        )}
      </span>
      {expanded && multiple ? (
        <div className="step-matches">
          {sources.map((chat, i) => (
            <SourceLink key={i} chat={chat} list match />
          ))}
        </div>
      ) : (
        expanded && toggle && <Drawer step={step} state={result} waiting={waiting} />
      )}
    </li>
  )
})

type DetailsProps = {
  stepOffsets: Map<string, number>
  entry: Entry
  readHistory: (el: HTMLElement) => void
}

const Steps = memo(function Steps({
  entry,
  current,
  waiting,
  readHistory,
  stepOffsets,
  pin,
  latest,
}: DetailsProps & {
  current?: ExecutionStep[]
  waiting: boolean
  pin: () => void
  latest?: string
}) {
  const active = entry.status === 'running' || entry.status === 'stopping'
  const lastLive = useRef(current)
  const [history] = useState(() => entry.status !== 'running' && entry.status !== 'stopping')
  const [saved, setSaved] = useState<ExecutionStep[]>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const list = useRef<HTMLOListElement>(null)
  const [previous] = useState(() => stepOffsets.get(entry.id))
  const following = useRef(previous === undefined || previous < 0)
  const [reading, setReading] = useState<{ index: number } | null>(null)
  const [away, setAway] = useState(!following.current)
  const expand = useCallback(
    (index: number | null) => {
      pin()
      if (history) return
      following.current = false
      setReading(index === null ? null : { index })
    },
    [history, pin],
  )
  useLayoutEffect(() => {
    // A negative value means the user was following live output.
    if (!stepOffsets.has(entry.id)) stepOffsets.set(entry.id, -1)
    if (list.current && !history && previous !== undefined && previous >= 0)
      list.current.scrollTop = previous
  }, [previous, history, entry.id, stepOffsets])
  // Reveal once after expansion, even when the same row is reopened.
  useLayoutEffect(() => {
    const el = list.current
    if (!el || !reading) return
    const row = el.querySelector(`[data-step-index="${reading.index}"]`)
    if (!row) return
    const bounds = el.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    if (rect.top < bounds.top || rect.height > el.clientHeight)
      el.scrollTop += rect.top - bounds.top
    else if (rect.bottom > bounds.bottom) el.scrollTop += rect.bottom - bounds.bottom
    stepOffsets.set(entry.id, el.scrollTop)
  }, [reading, entry.id, stepOffsets])
  const steps = saved ?? current ?? lastLive.current
  useLayoutEffect(() => {
    if (history && previous === undefined && saved && list.current) readHistory(list.current)
  }, [history, saved, readHistory, previous])
  // Follow the viewport, not the index of the last row the user opened.
  // Streaming and resizing can move the bottom without firing a scroll event.
  const measure = useCallback(() => {
    const el = list.current
    if (!el || !active) return
    if (following.current) el.scrollTop = el.scrollHeight
    const hidden = el.scrollHeight - el.scrollTop - el.clientHeight >= 16
    setAway(hidden)
    if (!hidden && !reading && !following.current) {
      following.current = true
      stepOffsets.set(entry.id, -1)
    }
  }, [active, reading, entry.id, stepOffsets])
  useLayoutEffect(() => {
    if (current) lastLive.current = current
    measure()
  }, [current, saved, measure])
  useLayoutEffect(() => {
    if (!active || !list.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [active, !!steps, measure])
  useEffect(() => {
    if (active || !entry.stepCount || saved) return
    let alive = true
    void window.room.steps(entry.id).then(
      (rows) => {
        if (alive) setSaved(rows)
      },
      () => {
        if (alive) setFailed(true)
      },
    )
    return () => {
      alive = false
    }
  }, [active, entry.id, entry.stepCount, retry, saved])
  if (failed)
    return (
      <button
        className="btn subtle"
        onClick={() => {
          setFailed(false)
          setRetry((n) => n + 1)
        }}
      >
        读取失败，重试
      </button>
    )
  if (!steps)
    return (
      <span className="hint" role="status">
        正在读取执行过程…
      </span>
    )
  return (
    <>
      <ol
        ref={list}
        className="steps"
        data-history={!active || history || undefined}
        aria-label="执行步骤"
        tabIndex={history ? undefined : 0}
        onScroll={({ currentTarget: el }) => {
          const scrolled = el.scrollHeight - el.scrollTop - el.clientHeight >= 16
          setAway(scrolled)
          following.current = !reading && !scrolled
          stepOffsets.set(entry.id, following.current ? -1 : el.scrollTop)
        }}
      >
        {steps.map((step) => (
          <Step key={step.index} step={step} status={entry.status} waiting={waiting} pin={expand} />
        ))}
      </ol>
      {active && away && (
        <button
          className="steps-latest"
          onClick={() => {
            const el = list.current
            if (!el) return
            following.current = true
            setReading(null)
            setAway(false)
            stepOffsets.set(entry.id, -1)
            el.scrollTop = el.scrollHeight
          }}
        >
          {latest && (
            <span className="truncate" title={latest}>
              当前 · {latest}
            </span>
          )}
          <ArrowDown size={13} />
          最新步骤
        </button>
      )}
    </>
  )
})

function handoffStatus(activity?: string, model?: string) {
  const stage = activity === '正在回复' ? '正在整理交接内容'
    : activity === '正在思考' ? '正在思考如何交接'
    : activity || (model ? '正在判断协作方式' : '正在准备交接')
  return model ? stage + ' · ' + model : stage
}

// The always-visible overview uses activity and public progress only. Detailed
// commands, tool output and thought text stay in their original execution rows.
export function currentActivity(live?: Live) {
  if (live?.permission) return '等待授权'
  const step = live?.steps?.findLast(s => s.state === 'running')
  if (step) {
    if (step.kind === 'summary' || step.kind === 'thinking') return '正在思考'
    if (!step.restricted && step.progress) return step.progress
    return '正在' + (toolLabel(step.tool) || kinds[step.kind][0])
  }
  return live?.activity || (live?.text ? '正在回复' : '正在处理')
}

export function ExecutionDetails({
  entry,
  live,
  readHistory,
  stepOffsets,
  open,
  setOpen,
}: DetailsProps & { live?: Live; open: boolean; setOpen: (id: string, open: boolean) => void }) {
  const active = entry.status === 'running' || entry.status === 'stopping'
  const pin = useCallback(() => setOpen(entry.id, true), [entry.id, setOpen])
  const count = live?.steps?.length || entry.stepCount || 0
  const expandable = count > 0
  const model = live?.model || entry.capability
  if (!active && !count) return null
  const start = entry.startedAt ?? entry.createdAt
  const step = live?.steps?.findLast((s) => s.state === 'running')
  const name = step && (preview(step) ?? step.files?.[0] ?? step.command)
  const latest = step && (
    (step.kind === 'tool' && toolLabel(name)) ||
    [kinds[step.kind][0], name].filter(Boolean).join(isNoteKind(step.kind) ? ' · ' : ' ')
  )
  const showingStep = open && step && !live?.permission && entry.status === 'running'
  const action =
    entry.status === 'stopping'
      ? '正在停止'
      : live?.permission
        ? '等待授权'
        : step?.kind === 'summary' || step?.kind === 'thinking'
          ? (showingStep ? '正在思考' : latest)
          : step
            ? step.progress || (showingStep ? '执行中' : '正在' + latest)
            : entry.role === 'arrange'
              ? handoffStatus(live?.activity, model)
              : live?.activity || (live?.text ? '正在回复' : '正在处理')
  const info = (
    <>
      {active && !showingStep && <LoaderCircle className="spin" size={14} />}
      <span className="truncate">{active ? action : '执行过程'}</span>
      {active ? (
        <Elapsed start={start} />
      ) : (
        entry.startedAt &&
        entry.updatedAt >= start && (
          <span className="elapsed">{duration(entry.updatedAt - start)}</span>
        )
      )}
      {expandable && <ChevronRight className="step-chevron" size={13} />}
    </>
  )
  return (
    <div className="execution">
      {expandable ? (
        <button
          className="progress-line"
          aria-expanded={open}
          aria-label={open ? '收起执行过程' : '展开执行过程'}
          aria-description={active ? action : undefined}
          title={active ? action : '查看本轮执行过程'}
          onClick={() => setOpen(entry.id, !open)}
        >
          {info}
        </button>
      ) : (
        <div className="progress-line" role="status">
          {info}
        </div>
      )}
      {open && count > 0 && (
        <>
          {(model || entry.actor?.model || entry.actor?.effort) && (
            <span className="execution-model">
              <span title={modelDetails(entry, model ? '本轮程序报告的模型' : '角色选定的模型')}>
                {model || entry.actor?.model}
              </span>
              {entry.actor?.effort &&
                !model?.toLowerCase().endsWith('(' + entry.actor.effort.toLowerCase() + ')') && (
                  <span title={'角色设置的思考强度 · ' + entry.actor.effort}>
                    {(model || entry.actor.model) && ' · '}思考强度{' '}
                    {effortLabel(entry.actor.effort)}
                  </span>
                )}
            </span>
          )}
          <Steps
            entry={entry}
            current={live?.steps}
            waiting={!!live?.permission}
            latest={showingStep ? latest : undefined}
            pin={pin}
            readHistory={readHistory}
            stepOffsets={stepOffsets}
          />
        </>
      )}
    </div>
  )
}
