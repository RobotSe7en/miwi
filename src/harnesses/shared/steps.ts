import { clean, clip, fileFor, hidden, osc, privateKey, displayData, unsafeTarget, unsafeCommand } from './display.ts'
import type { Job, StepUpdate } from '../../app/ports.ts'
import { groupActions,collaborationAction, isChatRead, isNoteKind, stepOutputLimit } from '../../app/public.ts'
import { reportedTests, testRunner, type Runner } from './test-counts.ts'

type Tool = {
  id: unknown
  state: StepUpdate['state']
  kind?: StepUpdate['kind']
  name?: unknown
  server?: unknown
  structured?: unknown
  files?: unknown[]
  command?: unknown
  input?: unknown
  message?: string
  durationMs?: unknown
  exitCode?: unknown
  output?: unknown
  outputDelta?: unknown
}

function category(name: string): StepUpdate['kind'] {
  if (/(?:^|__)send_to_(agent|project)$/.test(name)) return 'delegate'
  if (/^(?:bash|shell|local_shell|run_command|execute|powershell|terminal|exec_command)$/.test(name))
    return 'command'
  if (/^(?:read|view|view_file|read_file|list_dir|ls|cat)$/.test(name)) return 'read'
  if (
    /^(?:edit|write|create|write_to_file|replace_file_content|multi_replace_file_content|apply_patch|str_replace_editor|multiedit)$/.test(
      name,
    )
  )
    return 'edit'
  if (/search|grep|glob|find_by_name/.test(name)) return 'search'
  if (/fetch|browse/.test(name)) return 'fetch'
}

// A common native call writes one file, then runs its tests in the same shell.
// Resume parsing only after a matching delimiter on a line of its own.
function omitHeredoc(script: string) {
  const start = script.indexOf('<<')
  if (start < 0) return script
  const prefix = script.slice(0, start) + '<<…'
  const write = /^cat[ \t]+>>?[ \t]*[\w./-]+[ \t]+<<[ \t]*(['"]?)(\w+)\1[ \t]*\r?\n/.exec(script)
  if (!write) return prefix
  const end = '\n' + write[2] + '\n'
  const at = script.indexOf(end, write[0].length - 1)
  return at < 0 ? prefix : prefix + '\n' + script.slice(at + end.length).replace(/<<[\s\S]*/, '<<…')
}

function commandInfo(value: string, cwd?: string) {
  // Codex may concatenate differently quoted segments of a single -c argument.
  const script = value.trim().replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-\w*c\s+['"](.*)['"]$/s, '$1')
  const body = omitHeredoc(script)
    .replace(/(\b(?:node|python[\d.]*|perl|ruby|deno|bun|(?:ba|z)?sh|pwsh|powershell)\s+(?:-e|-c|-p|--eval|--execute|--command|-command)(?:=|\s+))(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s]+)/gi, '$1…')
  const command = clip(clean(body, cwd).replace(/https?:\/\/[^\s'"]+/gi, '[网址]'), 2000)
  const runners = new Set<Runner>()
  const paths: string[] = []
  let reads = true
  const quoted: string[] = []
  const simple = body.slice(0, 8192)
    .replace(/'[^']*'|"(?:[^"\\]|\\.)*"|`[^`]*`/g, raw =>
      '\x00' + (quoted.push(raw.slice(1, -1)) - 1))
  for (const part of simple.split(/&&|\|\||;|\n/, 10)) {
    const [exe, ...args] = part.trim().replace(/^\(+|\)+$/g, '').split(/\s+/)
    const program = exe?.split('/').at(-1)
    if (!program || program === 'true') continue
    const runner = testRunner(program, args)
    if (runner) runners.add(runner)
    if (!/^(?:cat|head|tail)$/.test(program)) {
      reads = false
      continue
    }
    for (const word of args) {
      if (/[<>|]/.test(word)) break
      if (cwd && !word.startsWith('-')) {
        const file = fileFor(cwd, word.startsWith('\x00') ? quoted[Number(word.slice(1))] : word)
        if (file && /^[\p{L}\p{N}_. -][\p{L}\p{N}_./ -]*$/u.test(file)) paths.push(file)
      }
    }
  }
  if (reads && /(?:^|\/|\s)(?:cat|head|tail)\b/.test(body)) return { paths, read: true, command: /[;<>|]/.test(body) ? undefined : command }
  const detail = /^echo\s+['"][^;&|]*$/.test(command) ? undefined : clip(command.replace(/\s+/g, ' '), 160)
  return { paths, command, detail, runners }
}

export function publicText(output: unknown) {
  if (typeof output === 'string') return output
  if (!Array.isArray(output)) return ''
  return output.filter(part => ['text', 'input_text', 'inputText'].includes(part?.type) && typeof part.text === 'string')
    .map(part => part.text).join('\n')
}

type CallState = {
  kind?: StepUpdate['kind']
  action?: string
  target?: boolean
  destination?: string
  runners?: Set<Runner>
  sensitive?: boolean
  tail?: string
  partial?: string
  osc?: boolean
  skipLine?: boolean
  visible?: string
  truncated?: boolean
}

// Recheck the unfinished line when a credential, escape or carriage return
// spans chunks. Keep only the bounded, sanitized tail for corrections.
function collect(state: CallState, event: StepUpdate, call: Tool, cwd?: string, formatted?: string) {
  const chunk = typeof call.outputDelta === 'string' ? call.outputDelta : ''
  const raw = chunk || publicText(call.output)
  if (!raw && !formatted) return
  const continuation = chunk && state.osc ? '\x1b]' : ''
  let line = (chunk ? state.partial ?? '' : '') + continuation + raw
  if (chunk && state.skipLine) {
    const newline = line.indexOf('\n')
    if (newline < 0) return
    line = line.slice(newline)
    state.skipLine = false
  }
  state.osc = false
  line = line.replace(osc, (_, end) => {
    state.osc = !end
    return ''
  })
  // Structured values were sanitized before serialization. Cleaning JSON
  // a second time would strip quotes from redacted key/value pairs.
  const plain = clean(line, cwd)
  const text = !chunk && formatted && formatted !== plain
    ? [plain, formatted].filter(Boolean).join('\n')
    : plain
  const previous = chunk ? state.visible ?? '' : ''
  const prefix = chunk && state.tail ? state.tail.slice(0, state.tail.length - previous.length) : ''
  const value = prefix + text
  state.tail = value.slice(-stepOutputLimit)
  state.truncated = value.length > stepOutputLimit || (!!chunk && state.truncated)
  if (chunk && text.startsWith(previous) && text.length - previous.length <= stepOutputLimit) {
    event.outputDelta = text.slice(previous.length)
  } else {
    event.output = state.tail
  }
  if (state.truncated) event.truncated = true
  if (event.state !== 'running') return
  // Carry only an opening marker and a possible split end marker, never key data.
  line = line.replace(privateKey, (block, end) => {
    if (end) return hidden
    const suffix = /-+(?:E(?:N(?:D(?: [\w -]*)?)?)?)?$/.exec(block.slice(-80))
    return '-----BEGIN PRIVATE KEY-----' + (suffix?.[0] ?? '')
  })
  const partial = line.slice(line.lastIndexOf('\n') + 1)
  const visible = text.slice(text.lastIndexOf('\n') + 1)
  // Never resume in the middle of a redacted value on an oversized line.
  state.skipLine = partial.length > 8192 && partial !== visible
  state.partial = state.skipLine ? '' : partial.slice(-8192)
  state.visible = state.skipLine ? '' : visible.slice(-8192)
}


type Context = Pick<Job, 'cwd' | 'onStep' | 'projectChats' | 'publicActivity' | 'group' | 'resources'>

function collaboration(job: Context, state: CallState, call: Tool, event: StepUpdate) {
  const action = state.action!
  // History results and handoff bodies must never cross the room boundary.
  if (job.projectChats && isChatRead(action)) return
  if (['notify_peer', 'ask_peer', 'read_peer_messages', 'reply_peer_message'].includes(action)) {
    // These payloads are scoped to a batch. Public steps are readable by the whole group.
    return job.onStep?.({ ...event, kind: 'tool', detail: action, tool: action, restricted: true })
  }
  if(job.resources && (Object.hasOwn(groupActions,action) || Object.hasOwn(job.resources.handlers,action))){
    // Lookup results link back to the published message instead of copying
    // entire responses into every subsequent tool call.
    if(['read_message','read_session','read_execution','search_discussion'].includes(action) && call.state==='done') {
      event.output='已查阅，见原消息链接'
    } else if(call.output!==undefined){
      const result=publicText(call.output)
      if(result) event.output=clip(clean(result,job.cwd),stepOutputLimit)
    }
    event.kind='tool'
    event.detail=action
    event.tool=action
    if(call.input!==undefined) event.parameters=displayData(call.input,job.cwd)
    return job.onStep?.(event)
  }
  event.kind = action.startsWith('send_to_') ? 'delegate' : 'tool'
  event.detail = action
  if (job.publicActivity) {
    event.tool = action
    const publicCall = job.group && (action === 'mention_member' || action === 'explore_alternative')
    if (publicCall && call.input && typeof call.input === 'object') {
      const label = job.group!.describeCall(action, call.input)
      if (label) {
        event.restricted = false
        state.destination = label.split(' → ').at(-1)
        const { text, quote,refs,boardRefs,planVersion } = call.input as Record<string, unknown>
        event.parameters = displayData({
          收件人: state.destination,refs,boardRefs,planVersion,
          ...(job.group!.followupFrom && action === 'mention_member' && { text, quote }),
        }, job.cwd)
      }
    }
    if (publicCall && state.destination) {
      const result = publicText(call.output)
      if (result && call.state === 'done' && /已安排|已发送给/.test(result))
        event.output = clip(clean(result, job.cwd), 512)
    } else event.restricted = true
  }
  job.onStep?.(event)
}

export function stepsFor(job?: Context) {
  const calls = new Map<string, CallState>()
  return (call: Tool) => {
    if (!job?.onStep || typeof call.id !== 'string' || !call.id) return
    const first = !calls.has(call.id)
    const state: CallState = calls.get(call.id) ?? {}
    if (call.state === 'running') calls.set(call.id, state)
    else calls.delete(call.id)
    const name = typeof call.name === 'string' && /^[a-zA-Z][\w./:-]{0,159}$/.test(call.name)
      ? call.name : ''
    const tool = name.replace(/^mcp__wim__/, '')
    if (collaborationAction(tool)) state.action = tool
    const event: StepUpdate = { id: call.id, state: call.state }
    if (typeof call.durationMs === 'number' && Number.isFinite(call.durationMs) && call.durationMs >= 0)
      event.durationMs = call.durationMs
    if (state.action) return collaboration(job, state, call, event)

    const input = call.input && typeof call.input === 'object' ? call.input as Record<string, unknown> : {}
    const command = call.command ?? input.command ?? input.CommandLine ?? input.cmd
    const inferred = category(name.toLowerCase())
    let kind = call.kind && call.kind !== 'tool' ? call.kind : inferred ?? call.kind
    if (!kind && name) kind = 'tool'
    if (state.kind && (!kind || state.kind !== 'tool')) kind = state.kind
    if (inferred === 'delegate') kind = inferred
    const shell = kind === 'command' || (kind === 'read' && typeof call.command === 'string')
    const info = shell && typeof command === 'string' ? commandInfo(command, job.cwd) : undefined
    state.kind = info?.read ? 'read' : kind
    if (state.kind) event.kind = state.kind
    const note = isNoteKind(kind)
    const expanded = job.publicActivity && !note
    const paths = [
      ...(call.files ?? []), ...(info?.paths ?? []), input.path, input.Path, input.file_path,
      input.AbsolutePath, input.TargetFile, input.FilePath, input.SearchPath, input.DirectoryPath,
      input.filePath, input.file, input.source_path, input.destination_path,
    ]
    if (typeof command === 'string' && unsafeCommand(command, job.cwd)) state.sensitive = true
    if (paths.some(path => unsafeTarget(path, job.cwd))) state.sensitive = true
    const localFile = ['read', 'edit', 'delete', 'move'].includes(state.kind ?? '')
    if (job.cwd) {
      const files = new Set<string>()
      for (const path of paths) {
        const file = fileFor(job.cwd, path, kind === 'read')
        if (file) files.add(file)
        if (files.size === 24) break
      }
      if (files.size) {
        event.files = [...files]
        state.target = true
      }
    }
    const restricted = state.sensitive || state.kind === 'delegate' ||
      (localFile && (!expanded || !state.target))
    if (expanded) {
      const server = typeof call.server === 'string' && /^[\w.-]{1,96}$/.test(call.server) ? call.server : ''
      if (name) event.tool = clean(server ? server + '.' + name : name)
      else if (first) event.tool = kind ?? 'tool'
      if (restricted) event.restricted = true
      else if (call.input != null) {
        event.restricted = false
        event.parameters = displayData(call.input, job.cwd, info?.command)
      }
    }
    if (info?.command) event.command = info.command
    if (info?.detail) event.detail = info.detail
    else if (name && !inferred && (!kind || kind === 'tool')) event.detail = clean(name)
    if (!restricted && typeof call.message === 'string' && call.message.trim()) {
      const message = clip(clean(call.message, job.cwd).trim(), note ? 16384 : 512)
      if (expanded) event.progress = message
      if (!event.detail || note) event.detail = message
    }
    if (typeof call.exitCode === 'number' && Number.isInteger(call.exitCode)) {
      event.exitCode = call.exitCode
      if (call.exitCode !== 0 && event.state === 'done') event.state = 'failed'
    }
    if (info?.runners?.size) state.runners = info.runners
    if (!restricted && (expanded || event.kind === 'command' || (kind && event.state === 'failed'))) {
      const structured = call.structured ?? (call.output && typeof call.output === 'object'
        && !Array.isArray(call.output) ? call.output : undefined)
      // Preserve live patch output when Codex only sent status at completion.
      const formatted = expanded && structured != null && !(name === 'fileChange' && state.tail)
        ? displayData(structured, job.cwd)
        : undefined
      collect(state, event, call, job.cwd, formatted)
    }
    if (!restricted && event.state !== 'running' && state.runners && event.kind === 'command') {
      const counts = reportedTests(publicText(call.output) || state.tail, state.runners)
      if (counts.length) {
        event.counts = counts
        const labels = counts.map((c) => c.passed + ' 项通过，' + c.failed + ' 项失败')
        event.summary =
          labels.length > 4 ? labels[0] + ' → … → ' + labels.at(-1) : labels.join(' → ')
      }
    }
    job.onStep(event)
  }
}
