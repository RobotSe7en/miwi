import { useContext, useEffect, useMemo, useState } from 'react'
import type { ExecutionStep, ProjectItem } from '../app/public'
import { CopyAction, Failure, errorMessage } from './controls'
import {
  ArrowLeft,
  ChevronRight,
  FileCode2,
  FolderOpen,
  ListTree,
  RefreshCw,
  Search,
} from './icons'
import { FileNavigation } from './Reply'

type Props = {
  roomId: string
  file?: string
  completed: number
  lastEdit?: ExecutionStep
}

function TextPreview({ text }: { text: string }) {
  const numbers = useMemo(() => {
    const lines = text.split('\n').length - Number(text.endsWith('\n'))
    return Array.from({ length: lines }, (_, i) => i + 1).join('\n')
  }, [text])
  if (!text) return <p className="no-changes">空文件</p>
  return (
    <div className="file-source" tabIndex={0} aria-label="文件内容">
      <pre aria-hidden="true">{numbers}</pre>
      <pre>{text}</pre>
    </div>
  )
}

export function ProjectFiles({ roomId, file, completed, lastEdit }: Props) {
  const navigation = useContext(FileNavigation)!
  const [directory, setDirectory] = useState('')
  const [query, setQuery] = useState('')
  const [revision, refresh] = useState(0)
  const [view, setView] = useState<{ path: string; item?: ProjectItem; error?: string }>()
  const path = file ?? directory
  const current = view?.path === path ? view : undefined
  const item = current?.item
  useEffect(() => {
    let active = true
    function load() {
      void window.room.projectItem!(roomId, path).then(
        (item) => {
          if (active) setView({ path, item })
        },
        (cause) => {
          if (active) setView({ path, error: errorMessage(cause, '无法读取文件') })
        },
      )
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      active = false
      window.removeEventListener('focus', load)
    }
  }, [roomId, path, revision, completed, lastEdit])
  function browse(next: string) {
    setDirectory(next)
    setQuery('')
  }
  const entries = useMemo(
    () =>
      item?.kind === 'directory'
        ? item.entries.filter((entry) =>
            entry.name.toLowerCase().includes(query.trim().toLowerCase()),
          )
        : [],
    [item, query],
  )
  const isDirectory = item?.kind === 'directory'
  const parent = directory.split('/').slice(0, -1).join('/')
  const title = file || directory || navigation.root.split('/').at(-1) || '项目文件'
  return (
    <div className="project-files">
      <div className="inspector-heading">
        {!file && directory && (
          <button
            className="icon"
            aria-label="上一级目录"
            title="上一级目录"
            onClick={() => browse(parent)}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        <strong className="truncate" title={title}>
          {title}
        </strong>
        {file && navigation.inspect && (
          <button
            className="icon"
            title="查看文件改动"
            aria-label={'查看 ' + file + ' 的改动'}
            onClick={() => navigation.inspect!(file)}
          >
            <ListTree size={16} />
          </button>
        )}
        {item?.kind === 'text' && <CopyAction subject="文件内容" text={item.text} />}
        <button
          className="icon"
          title="刷新文件"
          aria-label="刷新文件"
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {!current && (
        <p className="hint" role="status">
          正在读取…
        </p>
      )}
      <Failure error={current?.error ?? ''} />
      {isDirectory && !file && (
        <>
          <label className="diff-filter">
            <Search size={14} />
            <input
              type="search"
              placeholder="筛选当前目录"
              aria-label="筛选当前目录"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="project-files-list" key={directory}>
            {!entries.length && <p className="no-changes">{query ? '无匹配文件' : '空目录'}</p>}
            {entries.map((entry) => {
              const target = directory ? directory + '/' + entry.name : entry.name
              return (
                <button
                  key={entry.name}
                  title={target}
                  aria-label={(entry.directory ? '打开目录 ' : '打开文件 ') + target}
                  onClick={() => (entry.directory ? browse(target) : navigation.open(target))}
                >
                  {entry.directory ? <FolderOpen size={16} /> : <FileCode2 size={16} />}
                  <span className="truncate">{entry.name}</span>
                  {entry.directory && <ChevronRight size={13} />}
                </button>
              )
            })}
          </div>
        </>
      )}
      {isDirectory && file && <p className="no-changes">该路径为目录，请在「文件」中浏览。</p>}
      {item?.kind === 'text' && <TextPreview text={item.text} />}
      {item?.kind === 'image' && (
        <div className="file-image">
          <img src={item.src} alt={title} />
        </div>
      )}
    </div>
  )
}
