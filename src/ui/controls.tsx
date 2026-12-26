import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Command, Member } from '../app/public'

export type Dispatch = (command: Command) => Promise<string>

export function useAction() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)

  async function run(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setError('')
    setPending(true)
    try {
      await action()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '操作失败，请重试。'
      setError(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      lock.current = false
      setPending(false)
    }
  }

  return { run, pending, error }
}

export function Mark() {
  return <img className="app-mark" src="./icon-192.png" alt="" draggable={false} />
}

export function Avatar({ member }: { member: Member }) {
  return (
    <span className="avatar" data-hue={member.name.codePointAt(0)! % 6} aria-hidden="true">
      {Array.from(member.name)[0]?.toUpperCase()}
    </span>
  )
}

export function Dialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    if (!window.room.mobile)
      dialog.querySelector<HTMLElement>('textarea, input:not([type=checkbox])')?.focus()
    return () => dialog.close()
  }, [title])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      className={wide ? 'wide' : undefined}
    >
      <h2>
        {title}
        <button className="icon" onClick={onClose} aria-label="关闭">
          <X size={18} />
        </button>
      </h2>
      {children}
    </dialog>
  )
}

export function Failure({ error }: { error: string }) {
  return error ? (
    <p className="failure" role="alert">
      {error}
    </p>
  ) : null
}

export function memberLabel(m: Member) {
  return [m.name, m.driver ? m.description : '模拟', m.model].filter(Boolean).join(' · ')
}

export function MemberSelect({
  title,
  members,
  value,
  onChange,
  empty,
  disabled,
}: {
  title: string
  members: Member[]
  value: string
  onChange: (value: string) => void
  empty?: string
  disabled?: boolean
}) {
  return (
    <label className="field">
      {title}
      <select
        aria-label={title}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {empty && <option value="">{empty}</option>}
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {memberLabel(m)}
          </option>
        ))}
      </select>
    </label>
  )
}
