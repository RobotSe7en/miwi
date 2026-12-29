import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ChevronDown, ChevronUp, CodeXml, FileCheck2, FileCode2, FileX2, ListTree, List, Search, X,
} from './icons'
import type { ChangeSet } from '../app/public'
import { diffRows, diffView, filterFiles } from './diff-view'

const batch = 200
const labels = { A: '新增', M: '修改', D: '删除', T: '类型变更', U: '合并冲突' }
type Entry = NonNullable<ChangeSet['entries']>[number]
type Counts = { added: number; removed: number }

function FilePath({ path }: { path: string }) {
  const slash = path.lastIndexOf('/')
  return (
    <>
      <span className="truncate">{path.slice(slash + 1)}</span>
      {slash >= 0 && <span className="truncate">{path.slice(0, slash)}</span>}
    </>
  )
}

function Stats({ counts, entry }: { counts?: Counts; entry?: Entry }) {
  if (counts)
    return (
      <span className="diff-total" aria-label={`新增 ${counts.added} 行，删除 ${counts.removed} 行`}>
        <b>+{counts.added}</b><b>−{counts.removed}</b>
      </span>
    )
  if (!entry) return null
  const label = labels[entry.status] + (entry.blocked ? '，无法预览' : '')
  return <span className="diff-status" title={label} aria-label={label}>{entry.status}</span>
}

const Patch = memo(function Patch({ patch, raw }: { patch: string; raw: boolean }) {
  const source = useRef<HTMLPreElement>(null)
  const rows = useMemo(() => raw ? [] : diffRows(patch).rows, [patch, raw])
  useLayoutEffect(() => {
    source.current?.scrollTo(0, 0)
  }, [patch, raw])
  return (
    <pre
      className="diff"
      ref={source}
      tabIndex={0}
      data-raw={raw}
      aria-label={raw ? '原始补丁' : '代码改动'}
    >
      {raw ? patch : (
        <span className="diff-section">
          {rows.map(({ text, kind, number }, i) =>
            kind === 'diff-heading' || kind === 'diff-header' ? null : (
              <span key={i} className={kind} data-number={number}>
                {text}{i + 1 < rows.length && '\n'}
              </span>
            ),
          )}
        </span>
      )}
    </pre>
  )
})

export function Diff({
  changes, selectedFile, target, pending, onSelectFile,
}: {
  changes: ChangeSet
  selectedFile?: string
  target: { file?: string }
  pending: boolean
  onSelectFile: (file: string) => void
}) {
  const { files, singleFile } = changes
  const [raw, setRaw] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(batch)
  const selected = useRef<HTMLButtonElement>(null)
  const focusRow = useRef(false)
  const detail = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { patches, total } = useMemo(() => diffView(changes), [changes])
  const entries = useMemo(() => new Map(changes.entries?.map(e => [e.path, e])), [changes])
  const matches = useMemo(() => filterFiles(files, query), [files, query])
  const active = selectedFile ?? ''
  const index = matches.indexOf(active)
  const shown = Math.max(limit, Math.ceil((index + 1) / batch) * batch)
  const current = patches.get(active)
  const missing = !files.includes(active)
  const hasList = files.length > 1 || missing
  const waiting = pending && (missing || (singleFile && changes.selectedFile !== active))
  const toggle = raw ? '按文件查看' : '显示原始补丁'
  const fold = collapsed ? '展开文件列表' : '折叠文件列表'

  function filter(value: string) {
    setQuery(value)
    setLimit(batch)
  }
  useLayoutEffect(() => {
    if (index < 0 || files.length <= 8) filter('')
  }, [active, files.length <= 8])
  useLayoutEffect(() => {
    filter('')
    setCollapsed(false)
  }, [target])
  useLayoutEffect(() => {
    if (focusRow.current) selected.current?.focus({ preventScroll: true })
    focusRow.current = false
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [active, target, collapsed, index, query, files])

  useLayoutEffect(() => {
    if (document.activeElement === detail.current) detail.current?.querySelector('pre')?.focus()
  }, [active, current])

  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    const button = event.target instanceof HTMLButtonElement ? event.target : undefined
    if (button && !button.hasAttribute('aria-pressed')) return
    if (event.target === input.current && query && (event.key === 'Home' || event.key === 'End')) return
    const position = button ? matches.indexOf(button.title) : index
    let next: string | undefined
    switch (event.key) {
      case 'Home': next = matches[0]; break
      case 'End': next = matches.at(-1); break
      case 'ArrowDown': next = matches[position + 1]; break
      case 'ArrowUp': next = position < 0 ? matches.at(-1) : matches[position - 1]; break
      case 'Enter':
        if (button && button.title !== active) return
        if (index < 0 && matches[0]) onSelectFile(matches[0])
        else if (current) {
          detail.current?.querySelector('pre')?.focus()
          break
        }
        detail.current?.focus()
        break
      default: return
    }
    event.preventDefault()
    if (!next) return
    if (next === active) {
      if (button) selected.current?.focus()
      return
    }
    // Crossing a batch boundary may unmount the previously focused button.
    focusRow.current = !!button
    onSelectFile(next)
  }

  if (!files.length && !active)
    return (
      <div className="no-changes" role="status">
        <FileCheck2 size={26} />
        暂无工作区改动
      </div>
    )
  const message = waiting ? '正在读取…'
    : missing ? '当前改动中没有 ' + active
    : changes.fileBlocked ?? entries.get(active)?.blocked ?? changes.blocked ?? '无法预览该文件'

  return (
    <div
      className="diff-view"
      data-collapsed={collapsed}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && query) {
          event.preventDefault()
          event.stopPropagation()
          filter('')
        }
      }}
    >
      <div className="diff-browser" data-unavailable={!waiting && !current}>
        {hasList && (
          <div className="diff-files" onKeyDown={navigate}>
            <div className="diff-summary">
              <span>{query && matches.length + ' / '}{files.length} 个文件</span>
              {!singleFile && patches.size > 1 && <Stats counts={total} />}
            </div>
            {files.length > 8 && (
              <div className="diff-filter">
                <Search size={14} />
                <input
                  ref={input}
                  placeholder="筛选文件"
                  aria-label="筛选文件"
                  value={query}
                  onChange={(event) => filter(event.target.value)}
                />
                {query && (
                  <button type="button" className="icon" aria-label="清空筛选" onClick={() => { filter(''); input.current?.focus() }}>
                    <X size={14} />
                  </button>
                )}
              </div>
            )}
            <div className="diff-index" aria-label="变更文件">
              {!matches.length && <div className="no-changes" role="status">无匹配文件</div>}
              {matches.slice(0, shown).map((name) => {
                const entry = entries.get(name)
                return (
                  <button
                    type="button"
                    key={name}
                    ref={active === name ? selected : undefined}
                    aria-label={'跳到 ' + name}
                    title={name}
                    aria-pressed={active === name}
                    onClick={() => onSelectFile(name)}
                  >
                    {entry?.blocked ? <FileX2 size={15} /> : <FileCode2 size={15} />}
                    <span className="diff-path"><FilePath path={name} /></span>
                    <Stats counts={patches.get(name)} entry={entry} />
                  </button>
                )
              })}
              {shown < matches.length && (
                <button type="button" onClick={() => setLimit(shown + batch)}>显示更多</button>
              )}
            </div>
          </div>
        )}
        <div className="diff-detail" tabIndex={-1} ref={detail}>
          <div className="diff-toolbar">
            {hasList && (
              <button type="button" className="icon diff-fold" title={fold} aria-label={fold} aria-expanded={!collapsed}
                onClick={() => setCollapsed(!collapsed)}>
                <List size={16} />
              </button>
            )}
            <strong className="diff-path" title={active}><FilePath path={active} /></strong>
            {(!hasList || collapsed) && <Stats counts={current} entry={entries.get(active)} />}
            {matches.length > 1 && index >= 0 && (
              <>
                <span>{index + 1} / {matches.length}</span>
                <button type="button" className="icon" aria-label="上一个文件" title="上一个文件" disabled={index === 0}
                  onClick={() => onSelectFile(matches[index - 1]!)}>
                  <ChevronUp size={15} />
                </button>
                <button type="button" className="icon" aria-label="下一个文件" title="下一个文件" disabled={index + 1 >= matches.length}
                  onClick={() => onSelectFile(matches[index + 1]!)}>
                  <ChevronDown size={15} />
                </button>
              </>
            )}
            <button type="button" className="icon" title={toggle} aria-label={toggle} disabled={!current} onClick={() => setRaw(!raw)}>
              {raw ? <ListTree size={15} /> : <CodeXml size={15} />}
            </button>
          </div>
          {current && !waiting && !missing ? (
            <Patch key={active} patch={current.patch} raw={raw} />
          ) : (
            <div className="no-changes" role="status">{message}</div>
          )}
        </div>
      </div>
    </div>
  )
}
