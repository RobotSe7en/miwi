import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, X } from './icons'
import type { ChangeSet, ExecutionStep } from '../app/public'
import { Dialog, errorMessage, Failure } from './controls'
import { Diff } from './Diff'
import { nextSelection } from './diff-view'

export function ChangePanel({
  roomId,
  target,
  completed,
  lastEdit,
  onClose,
}: {
  target: { file?: string }
  roomId: string
  completed: number
  lastEdit?: ExecutionStep
  onClose: () => void
}) {
  const [wide, setWide] = useState(() => matchMedia('(min-width: 1100px)').matches)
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
  const inspector = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    const panel = inspector.current
    if (!panel) return
    const opener = document.activeElement
    panel.focus({ preventScroll: true })
    return () => {
      if (panel.contains(document.activeElement) && opener instanceof HTMLElement)
        opener.focus({ preventScroll: true })
    }
  }, [wide, target])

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
    const refresh = () => setRevision((v) => v + 1)
    window.addEventListener('focus', refresh)
    const query = matchMedia('(min-width: 1100px)')
    const update = () => setWide(query.matches)
    query.addEventListener('change', update)
    return () => {
      window.removeEventListener('focus', refresh)
      query.removeEventListener('change', update)
    }
  }, [roomId])

  const title = '工作区改动'
  const actions = (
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
  )
  const content = (
    <>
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
    </>
  )
  if (!wide)
    return (
      <Dialog wide title={title} onClose={onClose} actions={actions}>
        {content}
      </Dialog>
    )
  return (
    <section
      ref={inspector}
      tabIndex={-1}
      className="inspector"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) onClose()
      }}
    >
      <div className="inspector-tools">
        <strong>{title}</strong>
        {actions}
        <button type="button" className="icon" aria-label="关闭" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      {content}
    </section>
  )
}
