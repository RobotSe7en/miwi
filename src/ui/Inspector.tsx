import {
  Activity,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
} from 'react'
import type { Entry, ExecutionStep, Member, References, Room } from '../app/public'
import type { Dispatch } from './controls'
import {
  Check,
  FileCode2,
  FilePenLine,
  FolderOpen,
  List,
  ListTree,
  MessageSquare,
  PanelRight,
  Plus,
  X,
} from './icons'
import { GroupPanel } from './GroupPanel'
import { ChangePanel } from './ChangePanel'
import { FileNavigation } from './Reply'
import { ProjectFiles } from './ProjectFiles'
import { isFileTab, tabName, type InspectorState, type Tab } from './inspector-tabs'

const icons = {
  board: MessageSquare,
  plan: FilePenLine,
  tasks: List,
  changes: ListTree,
  files: FolderOpen,
}

function InspectorStart({ state }: { state: InspectorState }) {
  const first = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    first.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div className="inspector-start">
      <div role="group" aria-label="选择要打开的内容">
        {state.panes.map((pane, index) => {
          const Icon = icons[pane]
          return (
            <button key={pane} ref={index === 0 ? first : undefined} onClick={() => state.show(pane)}>
              <Icon size={18} />
              打开{tabName(pane)}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function TabMenu({ state }: { state: InspectorState }) {
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const choices: Tab[] = [...state.panes, ...state.tabs!.pages.filter(isFileTab)]
  return (
    <>
      <button
        className="icon"
        ref={trigger}
        popoverTarget={id}
        aria-haspopup="menu"
        title="打开标签页"
        aria-label="打开标签页"
      >
        <Plus size={17} />
      </button>
      <div
        ref={menu}
        className="project-menu inspector-menu"
        popover="auto"
        id={id}
        role="menu"
        aria-label="打开标签页"
        onToggle={(event) => {
          if (event.currentTarget.matches(':popover-open'))
            menu.current?.querySelector('button')?.focus()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            event.preventDefault()
            menu.current?.hidePopover()
            trigger.current?.focus()
            return
          }
          if (event.key === 'Tab') {
            menu.current?.hidePopover()
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? buttons.length - 1
                : (i + buttons.length + (event.key === 'ArrowDown' ? 1 : -1)) % buttons.length
          buttons[next]?.focus()
        }}
      >
        {choices.map((tab) => {
          const Icon = isFileTab(tab) ? FileCode2 : icons[tab]
          return (
            <button
              key={tab}
              role="menuitem"
              title={tabName(tab)}
              onClick={() => {
                menu.current?.hidePopover()
                state.show(tab)
              }}
            >
              <Icon size={16} />
              <span className="truncate">{tabName(tab)}</span>
              {state.tabs!.active === tab && <Check size={14} />}
            </button>
          )
        })}
      </div>
    </>
  )
}

function TabStrip({ state }: { state: InspectorState }) {
  const { active, pages } = state.tabs!
  // An action like “next file” can disable the focused button and return focus to the body.
  const collapse = useEffectEvent(() => state.hide())
  useEffect(() => {
    function escape(event: globalThis.KeyboardEvent) {
      if (event.target === document.body && event.key === 'Escape' && !event.isComposing) collapse()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [])
  const selected = useRef<HTMLButtonElement>(null)
  // Closing a background tab must not scroll away from its neighbours.
  useLayoutEffect(() => {
    selected.current?.focus({ preventScroll: true })
    selected.current?.parentElement?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [active])
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.nativeEvent.isComposing) return
    const length = pages.length
    switch (event.key) {
      case 'ArrowRight':
        state.show(pages[(index + 1) % length])
        break
      case 'ArrowLeft':
        state.show(pages[(index + length - 1) % length])
        break
      case 'Home':
        state.show(pages[0])
        break
      case 'End':
        state.show(pages.at(-1))
        break
      case 'Delete':
        state.close(pages[index]!)
        break
      default:
        return
    }
    event.preventDefault()
  }
  return (
    <div className="inspector-tools">
      <div className="inspector-tabs" role="tablist" aria-label="右侧标签页">
        {pages.map((tab, index) => {
          const current = tab === active
          const name = tabName(tab)
          const file = isFileTab(tab)
          const base = name.split('/').at(-1)!
          const duplicate =
            file &&
            pages.some(
              (other) =>
                other !== tab && isFileTab(other) && tabName(other).split('/').at(-1) === base,
            )
          const label = tab === 'changes' ? '改动' : duplicate ? name : base
          return (
            <div
              key={tab}
              role="presentation"
              className="inspector-tab"
              data-file={file || undefined}
              data-current={current || undefined}
            >
              <button
                ref={current ? selected : undefined}
                role="tab"
                title={name}
                aria-label={name}
                tabIndex={current || (!active && index === 0) ? 0 : -1}
                aria-selected={current}
                onKeyDown={(event) => navigate(event, index)}
                onAuxClick={(event) => {
                  if (event.button === 1) state.close(tab)
                }}
                onClick={() => state.show(tab)}
              >
                {file && <FileCode2 size={14} />}
                <span className="truncate">{label}</span>
              </button>
              <button
                className="icon tab-close"
                title="关闭标签页"
                aria-label={'关闭' + name + '标签页'}
                onClick={() => state.close(tab)}
              >
                <X size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <TabMenu state={state} />
      <button
        className="icon"
        aria-label="收起右侧栏"
        title="收起右侧栏"
        aria-expanded="true"
        onClick={() => state.hide()}
      >
        <PanelRight size={18} />
      </button>
    </div>
  )
}

type Props = {
  state: InspectorState
  room: Room
  entries: Entry[]
  members: Member[]
  completed: number
  lastEdit?: ExecutionStep
  cite: (refs: References) => void
  open: (id: string) => void
  dispatch: Dispatch
}

export function Inspector({
  state,
  room,
  entries,
  members,
  completed,
  lastEdit,
  cite,
  open,
  dispatch,
}: Props) {
  const { tabs, navigation } = state
  if (!tabs) return null
  function content(tab: Tab) {
    const project = { roomId: room.id, completed, lastEdit }
    if (tab === 'changes')
      return <ChangePanel {...project} target={tabs!.target} openFile={navigation!.open} />
    if (tab === 'files' || isFileTab(tab))
      return <ProjectFiles {...project} file={tab === 'files' ? undefined : tabName(tab)} />
    return (
      <GroupPanel
        room={room}
        entries={entries}
        members={members}
        tab={tab}
        change={state.show}
        dispatch={dispatch}
        open={open}
        cite={cite}
      />
    )
  }
  return (
    <Activity mode={tabs.expanded ? 'visible' : 'hidden'}>
      <section
        className="inspector"
        aria-label="右侧栏"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.stopPropagation()
            state.hide()
          }
        }}
      >
        <TabStrip state={state} />
        {!tabs.active && <InspectorStart state={state} />}
        <FileNavigation.Provider value={navigation}>
          {tabs.pages.map((tab) => (
            <Activity mode={tabs.active === tab ? 'visible' : 'hidden'} key={tab}>
              <div role="tabpanel" aria-label={tabName(tab)} className="inspector-body">
                {content(tab)}
              </div>
            </Activity>
          ))}
        </FileNavigation.Provider>
      </section>
    </Activity>
  )
}
