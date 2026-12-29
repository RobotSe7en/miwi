import { useId, useRef, type RefObject, type ReactNode } from 'react'
import { Ellipsis, FolderOpen, FolderPlus, Gear, PencilLine, Pin, PinOff, Plus, Trash2 } from './icons'

export function ProjectMenu({
  compact, disabled, ref, openFolder, newProject,
}: {
  compact?: boolean
  disabled?: boolean
  ref?: RefObject<HTMLButtonElement | null>
  openFolder: () => void
  newProject: () => void
}) {
  return <Menu ref={ref} name="添加项目" title={compact ? '添加项目' : undefined}
    disabled={disabled} className={compact ? 'icon' : 'btn secondary'}
    items={[
      {label:'打开文件夹…',Icon:FolderOpen,run:openFolder},
      {label:'新建项目…',Icon:FolderPlus,run:newProject},
    ]}>
    <Plus size={compact ? 16 : 15} />
    {!compact && '添加项目'}
  </Menu>
}

export function RowActions({ label, kind, pinned, togglePin, edit, remove }: {
  label:string; kind:'项目'|'单聊'|'聊天'|'群聊'; pinned:boolean
  togglePin:()=>void; edit:()=>void; remove:()=>void
}) {
  const project = kind === '项目'
  return <Menu name={label+'的'+kind+'菜单'} title={kind+'菜单'}
    className={project ? 'icon project-settings' : 'icon chat-actions'} items={[
    {label:pinned ? '取消置顶' : '置顶', Icon:pinned ? PinOff : Pin, run:togglePin},
    {label:project ? '设置' : '重命名', Icon:project ? Gear : PencilLine, run:edit},
    {label:'删除', Icon:Trash2, run:remove, danger:true},
  ]}>
    <Ellipsis size={17} />
  </Menu>
}

function Menu({ ref, name, title, className, disabled, items, children }: {
  ref?: RefObject<HTMLButtonElement | null>
  name:string; title?:string; className:string; disabled?:boolean; children:ReactNode
  items:{label:string;Icon:typeof Plus;run:()=>void;danger?:boolean}[]
}) {
  const id = useId()
  const fallback = useRef<HTMLButtonElement>(null)
  const trigger = ref ?? fallback
  const menu = useRef<HTMLDivElement>(null)

  function focusItem(index: number) {
    const list = menu.current
    if (!list) return
    if (!list.matches(':popover-open')) trigger.current?.click()
    const item = list.children[(index+items.length)%items.length]
    if (item instanceof HTMLButtonElement) item.focus({ preventScroll: true })
  }

  function close() {
    menu.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
  }

  return <>
    <button
      ref={trigger} type="button" className={className}
      disabled={disabled} title={title}
      aria-label={name} aria-haspopup="menu" popoverTarget={id}
      onKeyDown={e => {
        if (!['Enter', ' ', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        if (!e.repeat) focusItem(e.key === 'ArrowUp' ? -1 : 0)
      }}
    >
      {children}
    </button>
    <div ref={menu} id={id} popover="auto" role="menu" aria-label={name}
      className="project-menu"
      onToggle={e => {
        const el = e.currentTarget
        if (el.matches(':popover-open') && !el.contains(document.activeElement)) focusItem(0)
      }}
      onKeyDown={e => {
        if (e.key === 'Tab') return close()
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
          return
        }
        if (!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return
        e.preventDefault()
        const index = Array.from(e.currentTarget.children).indexOf(document.activeElement!)
        focusItem(e.key === 'End' ? -1 : e.key === 'Home' ? 0 : index + (e.key === 'ArrowDown' ? 1 : -1))
      }}
    >
      {items.map(({label,Icon,run,danger})=>
        <button key={label} type="button" role="menuitem" className={danger ? 'danger' : undefined}
          onClick={event => {
            close()
            run()
            // Keyboard activation keeps the focus ring. A pointer choice
            // must not leave the hover controls visible after the row moves.
            if (event.detail > 0) trigger.current?.blur()
          }}>
          <Icon size={16} />{label}
        </button>)}
    </div>
  </>
}
