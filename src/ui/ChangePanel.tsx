import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, RefreshCw } from './icons'
import type { ChangeSet, ExecutionStep } from '../app/public'
import { errorMessage, Failure } from './controls'
import { Diff } from './Diff'
import { nextSelection } from './diff-view'

export function ChangePanel({
  roomId,
  target,
  completed,
  lastEdit,
  openFile,
}: {
  target: { file?: string }
  roomId: string
  completed: number
  lastEdit?: ExecutionStep
  openFile: (path: string) => void
}) {
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const refresh = useMemo(
    () => ({ target, completed, lastEdit, revision }),
    [target, completed, lastEdit, revision],
  )
  const [view, setView] = useState<{
    target: typeof target
    loaded: typeof refresh
    changes: ChangeSet
    file?: string
    external: boolean
  }>()
  const changes = view?.changes
  const selectedFile = view?.target === target ? view.file : target.file
  const needsFile = changes?.singleFile && changes.selectedFile !== selectedFile
  const pending = !error && (view?.loaded !== refresh || !!needsFile)
  const inFlight = useRef<Promise<ChangeSet> | null>(null)

  // Only the latest effect survives the wait for the previous Git read.
  // Switching between cached patches doesn't schedule a read.
  useLayoutEffect(() => {
    if (view?.loaded === refresh && !needsFile) return
    let current = true
    setError('')
    async function read() {
      if (inFlight.current) await inFlight.current.catch(() => undefined)
      if (!current) return
      try {
        inFlight.current = window.room.changes!(roomId, selectedFile)
        const value = await inFlight.current
        if (!current) return
        setView((previous) => {
          const sameTarget = previous?.target === target
          const external = sameTarget ? previous.external : target.file !== undefined
          const file = nextSelection(
            previous?.changes.files ?? [],
            value.files,
            (sameTarget ? previous.file : target.file) ??
              value.selectedFile ??
              value.diffFiles?.[0],
            external,
          )
          return { target, loaded: refresh, changes: value, file, external }
        })
      } catch (reason) {
        if (current) setError(errorMessage(reason, '读取差异失败'))
      } finally {
        inFlight.current = null
      }
    }
    void read()
    return () => {
      current = false
    }
  }, [roomId, refresh, changes?.singleFile ? selectedFile : undefined, needsFile])
  useEffect(() => {
    const reload = () => setRevision((v) => v + 1)
    // React reactivates the tab's effects when it becomes visible again.
    if (view?.loaded === refresh) reload()
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [roomId])

  return (
    <div className="change-panel">
      <div className="inspector-heading">
        <strong>工作区改动</strong>
        {selectedFile && (
          <button
            type="button"
            className="icon"
            title={'打开文件 ' + selectedFile}
            aria-label={'打开文件 ' + selectedFile}
            onClick={() => openFile(selectedFile)}
          >
            <FileCode2 size={16} />
          </button>
        )}
        <button
          type="button"
          className="icon"
          title="刷新改动"
          aria-label="刷新改动"
          disabled={pending}
          onClick={() => setRevision((n) => n + 1)}
        >
          <RefreshCw size={15} className={pending ? 'spin' : ''} />
        </button>
      </div>
      {pending && !changes && (
        <p role="status" className="hint">
          正在读取工作区…
        </p>
      )}
      <Failure error={error} />
      {!error && changes && (
        <Diff
          changes={changes}
          selectedFile={selectedFile}
          target={target}
          pending={pending}
          onSelectFile={(file) => setView((v) => v && { ...v, target, file, external: false })}
        />
      )}
    </div>
  )
}
