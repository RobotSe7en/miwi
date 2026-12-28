import { useId, useRef, type RefObject } from 'react'
import { FolderOpen, FolderPlus, Plus } from './icons'

export function ProjectMenu({
  compact, disabled, ref, openFolder, newProject,
}: {
  compact?: boolean
  disabled?: boolean
  ref?: RefObject<HTMLButtonElement | null>
  openFolder: () => void
  newProject: () => void
}) {
  const id = useId()
  const fallback = useRef<HTMLButtonElement>(null)
  const trigger = ref ?? fallback
  const menu = useRef<HTMLDivElement>(null)

  function focusItem(last: boolean) {
    const list = menu.current
    if (!list) return
    if (!list.matches(':popover-open')) trigger.current?.click()
    const item = last ? list.lastElementChild : list.firstElementChild
    if (item instanceof HTMLButtonElement) item.focus({ preventScroll: true })
  }

  function close() {
    menu.current?.hidePopover()
    trigger.current?.focus({ preventScroll: true })
  }

  return <>
    <button
      ref={trigger} type="button" className={compact ? 'icon' : 'btn secondary'}
      disabled={disabled} title={compact ? '添加项目' : undefined}
      aria-label="添加项目" aria-haspopup="menu" popoverTarget={id}
      onKeyDown={e => {
        if (!['Enter', ' ', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        if (!e.repeat) focusItem(e.key === 'ArrowUp')
      }}
    >
      <Plus size={compact ? 16 : 15} />
      {!compact && '添加项目'}
    </button>
    <div ref={menu} id={id} popover="auto" role="menu" aria-label="添加项目"
      className="project-menu"
      onToggle={e => {
        const el = e.currentTarget
        if (el.matches(':popover-open') && !el.contains(document.activeElement)) focusItem(false)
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
        focusItem(e.key === 'End' || (e.key !== 'Home' && e.target === e.currentTarget.firstElementChild))
      }}
    >
      <button type="button" role="menuitem" onClick={() => { close(); openFolder() }}>
        <FolderOpen size={16} />打开文件夹…
      </button>
      <button type="button" role="menuitem" onClick={() => { close(); newProject() }}>
        <FolderPlus size={16} />新建项目…
      </button>
    </div>
  </>
}
