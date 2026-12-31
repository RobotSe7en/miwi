import { useEffect, useState } from 'react'
import { stepOutputLimit } from '../app/public'
import type { Entry, ExecutionStep, LiveEvent, PermissionPrompt } from '../app/public'

type Output = Extract<LiveEvent, { type: 'stepOutput' }>

export interface Live {
  pendingOutput?: Output[]
  model?: string
  text?: string
  steps?: ExecutionStep[]
  activity?: string
  permission?: PermissionPrompt & { requestId: string }
  userInput?: Extract<LiveEvent, { type: 'userInput' }>
}

function end(step: ExecutionStep) {
  return (step.outputOffset ?? 0) + (step.output?.length ?? 0)
}

function put(steps: ExecutionStep[], incoming: ExecutionStep, replay: boolean) {
  const i = steps.findLastIndex(step => step.index <= incoming.index)
  const old = steps[i]
  if (old?.index !== incoming.index) {
    steps.splice(i + 1, 0, incoming)
    return
  }
  const late = (old.state !== 'running' && incoming.state === 'running') ||
    (incoming.state === 'running' && (old.revision ?? 0) > (incoming.revision ?? 0))
  const step = late ? old : incoming
  const newer = (old.outputVersion ?? 0) - (incoming.outputVersion ?? 0)
  const useOld =
    late || incoming.output === undefined || newer > 0 ||
    (replay && !newer &&
      (end(old) > end(incoming) ||
        (end(old) === end(incoming) && incoming.state === 'running')))
  const source = useOld ? old : incoming
  steps[i] = {
    ...step,
    command: step.command ?? old.command ?? incoming.command,
    detail: step.detail ?? old.detail ?? incoming.detail,
    files: step.files ?? old.files ?? incoming.files,
    output: source.output,
    truncated: source.truncated,
    outputOffset: source.outputOffset,
    outputVersion: source.outputVersion,
  }
}

function append(steps: ExecutionStep[], event: Output) {
  const i = steps.findLastIndex((step) => step.index === event.index)
  const step = steps[i]
  if (!step) return false
  if (step.state !== 'running') return true
  const version = (event.outputVersion ?? 0) - (step.outputVersion ?? 0)
  if (version < 0 || (event.replace && event.outputVersion && !version)) return true
  if (!event.replace && (version > 0 || event.offset > end(step))) return false
  const delta = event.replace ? event.delta : event.delta.slice(end(step) - event.offset)
  if (!delta && !event.replace) return true
  const value = event.replace ? delta : (step.output ?? '') + delta
  const dropped = Math.max(0, value.length - stepOutputLimit)
  steps[i] = {
    ...step,
    output:value.slice(-stepOutputLimit),
    outputVersion:event.outputVersion,
    outputOffset: (event.replace ? 0 : step.outputOffset ?? 0) + dropped,
    truncated: !!(dropped || event.truncated || (!event.replace && step.truncated)),
  }
  return true
}

function drain(item: Live): Live {
  if (!item.pendingOutput?.length) return item
  const pending = item.pendingOutput.slice().sort((a, b) => a.offset - b.offset)
  return { ...item, pendingOutput: pending.filter(event => !append(item.steps!, event)) }
}

export function merge(item: Live, event: LiveEvent): Live {
  switch (event.type) {
    case 'text':
      return { ...item, text: event.replace ? event.delta : (item.text ?? '') + event.delta }
    case 'activity':
      return { ...item, activity: event.label }
    case 'model':
      return { ...item, model: event.model }
    case 'resume': {
      const steps = item.steps?.slice() ?? []
      for (const step of event.steps) put(steps, step, true)
      return drain({ ...item, text: event.text, activity: event.activity, steps, model: event.model })
    }
    case 'step': {
      const steps = item.steps?.slice() ?? []
      put(steps, event.step, false)
      return drain({ ...item, steps })
    }
    case 'stepOutput': {
      const steps = item.steps?.slice() ?? []
      if (append(steps, event)) return drain({ ...item, steps })
      // A reconnect can deliver the first new chunks ahead of their baseline.
      return { ...item, pendingOutput: [...(item.pendingOutput ?? []).slice(-63), event] }
    }
    case 'permission':
      return { ...item, permission: event, userInput: undefined }
    case 'answered':
      return { ...item, permission: undefined }
    case 'userInput':
      return { ...item, userInput: event, permission: undefined }
    case 'inputClosed':
      return item.userInput?.requestId === event.requestId ? { ...item, userInput: undefined } : item
  }
}

// Running output lives only in memory. The terminal result replaces it.
export function useLive(entries?: Entry[]) {
  const [live, setLive] = useState<Record<string, Live>>({})
  useEffect(
    () =>
      window.room?.subscribeLive((event) => {
        setLive((previous) => {
          return { ...previous, [event.entryId]: merge(previous[event.entryId] ?? {}, event) }
        })
      }),
    [],
  )
  useEffect(() => {
    if (!entries) return
    setLive((previous) => {
      const old = Object.keys(previous).filter(
        (id) =>
          !entries.some((e) => e.id === id && (e.status === 'running' || e.status === 'stopping')),
      )
      if (!old.length) return previous
      const active = { ...previous }
      old.forEach((id) => delete active[id])
      return active
    })
  }, [entries])
  return live
}
