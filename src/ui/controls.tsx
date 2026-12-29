import { createContext, useContext, type ComponentPropsWithRef, type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { memberBrand } from './workspace-view'
import { ArrowLeft, Check, ChevronDown, Copy, SquareTerminal, X } from './icons'
import type { Command, Member } from '../app/public'

export type Dispatch = (command: Command) => Promise<string>

export function errorMessage(cause: unknown, fallback = '操作失败，请重试。') {
  if (!(cause instanceof Error)) return fallback
  return cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || fallback
}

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
      setError(errorMessage(cause))
    } finally {
      lock.current = false
      setPending(false)
    }
  }

  return { run, pending, error }
}

export function Mark() {
  return <span className="app-mark" aria-hidden="true" />
}

export function CopyAction({ text, code = false, command = false, subject }: {
  text: string; code?: boolean; command?: boolean; subject?: string
}) {
  const [copied, setCopied] = useState(false)
  const { run, error, pending } = useAction()
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  const label = copied ? '已复制' : subject ? '复制' + subject : command ? '复制命令' : code ? '复制代码' : '复制答复'
  return (
    <>
      <button
        className={code || command || subject ? 'icon' : 'icon copy-reply'}
        title={label}
        aria-label={label}
        data-copied={copied}
        disabled={pending}
        onClick={() =>
          void run(async () => {
            try {
              await navigator.clipboard.writeText(text)
            } catch {
              throw Error('无法写入剪贴板，请选中文本复制。')
            }
            setCopied(true)
          })
        }
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
      <Failure error={error} />
    </>
  )
}

export function Avatar({ member }: { member: Pick<Member,'id'|'driver'|'description'> }) {
  const brand = memberBrand(member)
  return (
    <span className="avatar" data-brand={brand} aria-hidden="true">
      {brand === 'terminal' ? <SquareTerminal size="66%" /> : null}
    </span>
  )
}

export function NameLabel({ name, prefix, suffix }: { name: string; prefix?: string; suffix?: string }) {
  return <span className="name-label">
    {prefix && <span>{prefix}</span>}
    <span className="truncate">{name}</span>
    {suffix && <span>{suffix}</span>}
  </span>
}

// Only the currently visible settings detail supplies the Back action.
// Activity releases it when another category takes over the page.
export const SettingsBack = createContext<{
  back: { current: (() => void) | undefined }
  edits: Set<symbol>
  confirm: (leave: () => void) => void
} | null>(null)

// Parent drafts can remain active underneath a nested editor.
export function useSettingsChanges(changed: boolean) {
  const edits = useContext(SettingsBack)?.edits
  useLayoutEffect(() => {
    if (!edits || !changed) return
    const token = Symbol()
    edits.add(token)
    return () => { edits.delete(token) }
  }, [edits, changed])
}

export function ReloadNotice({what, reload}: {what:string; reload:()=>void}) {
  return <div className="stale-settings note warning" role="alert">
    <span>{what}已更新。重新载入会替换这里的修改。</span>
    <button type="button" className="btn secondary" onClick={reload}>重新载入</button>
  </div>
}

export function SettingsPane({title, titleSuffix='', onClose, children, formRef, changed=false, focusInput=true}:{
  title:string; titleSuffix?:string; onClose:()=>void; children:ReactNode; formRef?:Ref<HTMLDivElement>; changed?:boolean; focusInput?:boolean
}) {
  const navigation = useContext(SettingsBack)
  const back = navigation?.back
  useSettingsChanges(changed)
  const goBack = () => changed && navigation ? navigation.confirm(onClose) : onClose()
  const page = useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    if (!back) return
    back.current = goBack
    return () => { back.current = undefined }
  },[back,goBack])
  useLayoutEffect(()=>{
    const el=page.current!
    const target=focusInput ? el.querySelector<HTMLElement>('input:not([type=checkbox]):not([type=search]),textarea') : null
    if (!el.contains(document.activeElement)) (target ?? el).focus({preventScroll:true})
  },[title,titleSuffix,focusInput])
  return <section className="settings-pane" ref={page} tabIndex={-1} aria-label={title+titleSuffix}>
    <div className="settings-heading">
      <button type="button" className="icon" aria-label="返回上一级" title="返回" onClick={goBack}><ArrowLeft size={18}/></button>
      <h2>{titleSuffix ? <NameLabel name={title} suffix={titleSuffix}/> : title}</h2>
    </div>
    <div className="settings-form" ref={formRef} key={title+titleSuffix}>{children}</div>
  </section>
}

export function DiscardChanges({ subject, discard, resume }: {
  subject: string
  discard: () => void
  resume: () => void
}) {
  return (
    <div className="settings-leave" role="alert" aria-label="未保存的更改">
      <span>{subject}有未保存的更改</span>
      <div>
        <button type="button" className="btn subtle" onClick={discard}>放弃更改</button>
        <button type="button" className="btn primary" autoFocus onClick={resume}>继续编辑</button>
      </div>
    </div>
  )
}

export function Dialog({
  title,
  titleSuffix = '',
  onClose,
  children,
  wide,
  actions,
  changed,
}: {
  title: string
  titleSuffix?: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
  actions?: ReactNode
  changed?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [leaving, ask] = useState(false)
  const lastField = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!leaving) lastField.current?.focus({preventScroll:true})
  }, [leaving])
  function dismiss() {
    if (leaving) ask(false)
    else if (changed) ask(true)
    else onClose()
  }
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    if (!window.room.mobile)
      dialog.querySelector<HTMLElement>('textarea, input:not([type=checkbox])')?.focus()
    return () => dialog.close()
  }, [title, titleSuffix])
  return (
    <dialog
      ref={ref}
      aria-label={title + titleSuffix}
      onFocusCapture={({target}) => {
        if (changed !== undefined && target.matches('input,textarea,select')) lastField.current = target
      }}
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
      className={wide ? 'wide' : undefined}
    >
      <h2 title={titleSuffix ? title + titleSuffix : undefined} aria-label={titleSuffix ? title + titleSuffix : undefined}>
        {titleSuffix ? <NameLabel name={title} suffix={titleSuffix} /> : <span>{title}</span>}
        {actions}
        <button type="button" className="icon" onClick={dismiss} disabled={leaving} aria-label="关闭">
          <X size={18} />
        </button>
      </h2>
      {leaving && <DiscardChanges subject="" discard={onClose} resume={() => ask(false)} />}
      {changed === undefined ? children : <div inert={leaving}>{children}</div>}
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

export const MemberNames = createContext<{ narrow: ReadonlyMap<string,string>; wide: ReadonlyMap<string,string> }>({
  narrow: new Map(), wide: new Map(),
})
export function useMemberName(wide = false) {
  const names = useContext(MemberNames)[wide ? 'wide' : 'narrow']
  return (member: Member) => names.get(member.id) ?? member.name
}

export function memberLabel(m: Member, name = m.name) {
  return [name, m.description === m.name ? '' : m.description, m.model]
    .filter(Boolean)
    .join(' · ')
}

// Keep the native picker and its full hit area. The shared chevron and optional
// avatar are decorative, including when the selected text is truncated.
export function Select({member, chevronSize = 14, ...props}: ComponentPropsWithRef<'select'> & {
  member?: Member
  chevronSize?: number
}) {
  return (
    <span className="select-control">
      {member && <Avatar member={member} />}
      <select {...props} />
      <ChevronDown size={chevronSize} />
    </span>
  )
}

export function MemberSelect({
  title,
  members,
  value,
  onChange,
  empty,
  disabled,
  create,
}: {
  title: string
  members: Member[]
  value: string
  onChange: (value: string) => void
  empty?: string
  disabled?: boolean
  create?: { label: string; open: () => void }
}) {
  const short = useMemberName(true)
  const selected = members.find((m) => m.id === value)
  return (
    <label className="field">
      {title}
      <Select
          member={selected}
          aria-label={title}
          disabled={disabled}
          value={value}
          onChange={(e) => {
            if (create && e.target.value === 'create-persona') create.open()
            else onChange(e.target.value)
          }}
        >
          {empty && <option value="">{empty}</option>}
          {members.map((m) => (
            <option key={m.id} value={m.id} title={memberLabel(m)} aria-label={memberLabel(m)}>
              {memberLabel(m,short(m))}
            </option>
          ))}
          {create && <option value="create-persona">{create.label}</option>}
      </Select>
    </label>
  )
}
