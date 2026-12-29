import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Room } from '../app/public'
import { draftKey } from './drafts'

export const paneNames = {
  board: '消息板',
  plan: '方案',
  tasks: '任务',
  changes: '工作区改动',
  files: '文件',
}
export type Pane = keyof typeof paneNames
export type Tab = Pane | `file:${string}`
export function isFileTab(tab: Tab): tab is `file:${string}` {
  return tab.startsWith('file:')
}
export function tabName(tab: Tab) {
  return isFileTab(tab) ? tab.slice(5) : paneNames[tab]
}

type Tabs = {
  expanded: boolean
  pages: Tab[]
  active?: Tab
  target: { file?: string }
}

// Keep tab choices local to each conversation and independent of message streaming.
export function useInspector(room: Room | undefined, focus?: string) {
  const group = !!room?.chat?.participants && !focus
  const project = !window.room.mobile && room?.project
  const git = !!project && project.kind !== 'folder'
  const root = project ? project.root : undefined
  const roomId = room?.id
  const panes = useMemo(() => {
    const list: Pane[] = []
    if (group) list.push('board', 'plan', 'tasks')
    if (git) list.push('changes')
    if (root) list.push('files')
    return list
  }, [group, git, root])
  const key = draftKey(room?.id ?? '', focus ?? '') + ':' + panes.join(',')
  const [sessions, setSessions] = useState<Record<string, Tabs>>({})
  const tabs = sessions[key]
  const trigger = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(false)
  useLayoutEffect(() => {
    if (returnFocus.current) trigger.current?.focus({ preventScroll: true })
    returnFocus.current = false
  }, [tabs?.expanded])
  const show = useCallback(
    (tab?: Tab, file?: string) => {
      setSessions((all) => {
        const previous = all[key]
        const pages = previous?.pages ?? []
        return {
          ...all,
          [key]: {
            expanded: true,
            // The header opens the chooser. Only an explicit selection opens a tab.
            active: tab,
            pages: tab && !pages.includes(tab) ? [...pages, tab] : pages,
            target: file !== undefined ? { file } : (previous?.target ?? {}),
          },
        }
      })
    },
    [key],
  )
  function hide(restoreFocus = true) {
    setSessions((all) => (all[key] ? { ...all, [key]: { ...all[key], expanded: false } } : all))
    returnFocus.current = restoreFocus
  }
  function close(tab: Tab) {
    if (!tabs) return
    const pages = tabs.pages.filter((t) => t !== tab)
    const active =
      tabs.active !== tab ? tabs.active : (pages[tabs.pages.indexOf(tab)] ?? pages.at(-1))
    setSessions((all) => ({
      ...all,
      [key]: { ...tabs, pages, active, target: tab === 'changes' ? {} : tabs.target },
    }))
  }
  const navigation = useMemo(
    () =>
      root && roomId
        ? {
            root,
            open: (path: string) => show(`file:${path}`),
            image: async (path: string) => {
              const file = await window.room.projectItem?.(roomId, path)
              if (file?.kind === 'image') return file.src
            },
            inspect: git ? (path: string) => show('changes', path) : undefined,
          }
        : undefined,
    [root, roomId, git, show],
  )
  return { key, panes, tabs, trigger, show, hide, close, navigation }
}
export type InspectorState = ReturnType<typeof useInspector>
