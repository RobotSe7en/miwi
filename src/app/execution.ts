import type { StepUpdate } from './ports.ts'
import type { CheckCounts, ExecutionStep, LiveEvent } from './public.ts'
import { collaborationAction, isNoteKind, stepOutputLimit } from './public.ts'

type OutputEvent = Omit<Extract<LiveEvent, { type: 'stepOutput' }>, 'entryId'>

// A tool may stream progress or finish out of order. IDs never leave this turn.
export class Execution {
  private positions = new Map<string, number>()
  readonly steps: ExecutionStep[] = []
  readonly checks: CheckCounts[] = []

  constructor(
    private save: (step: ExecutionStep) => void,
    private stream?: (event: OutputEvent) => void,
  ) {}

  lookup(name:string,sources:NonNullable<ExecutionStep['sources']>){
    // Some transports only report the invocation through the local tool.
    for(const [id,index] of this.positions){
      const step=this.steps[index]!
      if(step.state==='running' && step.tool===name && !step.sources){
        this.update({id,state:'running',sources,matches:sources.length})
        return
      }
    }
    this.update({id:'lookup-'+crypto.randomUUID(),state:'done',kind:'tool',detail:name,sources,matches:sources.length})
  }

  update({ id, counts, outputDelta, ...patch }: StepUpdate, now = Date.now()) {
    const index = this.positions.get(id) ?? this.steps.length
    const previous = this.steps[index]
    if (previous && previous.state !== 'running') return
    if (counts && (patch.state === 'done' || patch.state === 'failed'))
      for (const { passed, failed } of counts) {
        const count = { passed, failed }
        // Keep at most the baseline, the first failing run and the latest run.
        const [first, second] = this.checks
        if (!second || (this.checks.length === 2 && !first!.failed && second.failed))
          this.checks.push(count)
        else this.checks[this.checks.length - 1] = count
      }
    for (const key of Object.keys(patch) as (keyof typeof patch)[])
      if (patch[key] === undefined) delete patch[key]
    const step: ExecutionStep = { index, at: now, kind: 'tool', ...previous, ...patch }
    if (previous?.parameters && (patch.parameters === '{}' || patch.parameters === '[]'))
      step.parameters = previous.parameters
    if (patch.files)
      step.files = [...new Set([...(previous?.files ?? []), ...patch.files])].slice(0, 24)
    if (
      previous &&
      (step.kind === 'tool' ||
        (step.kind === 'command' &&
          (['read', 'search', 'delegate'].includes(previous.kind) ||
            collaborationAction(previous.detail))))
    )
      step.kind = previous.kind
    // Preserve the operation name and the provider's progress across completion.
    const message = patch.progress ?? (previous?.command && !patch.command ? patch.detail : undefined)
    if (message) {
      if (patch.detail === message) step.detail = previous?.detail ?? patch.tool
      step.progress = message
      if (step.progressLog?.at(-1)?.text !== message) {
        const log = step.progressLog ?? []
        if (log.length >= 64) step.progressOmitted = (step.progressOmitted ?? 0) + 1
        step.progressLog = [...log.slice(-63), { at: now, text: message }]
      }
    }
    if (step.state !== 'running') {
      step.endedAt = now
      delete step.progress
    }
    const before = previous?.output ?? ''
    const offset = previous?.outputOffset ?? 0
    // A replacement establishes a new offset origin. Only appends advance it.
    const replace = patch.output !== undefined || (outputDelta?.length ?? 0) > stepOutputLimit
    if (replace || outputDelta) {
      const value = (patch.output ?? before) + (outputDelta ?? '')
      const dropped = Math.max(0, value.length - stepOutputLimit)
      step.output = value.slice(-stepOutputLimit)
      if (replace) {
        delete step.outputOffset
        if (!patch.truncated) delete step.truncated
      } else if (dropped) step.outputOffset = offset + dropped
      if (dropped) step.truncated = true
    }
    const corrected = replace && !!previous && (
      offset > 0 || (!!step.truncated && step.output !== before) ||
      !step.output?.startsWith(before) || (!!previous.truncated && !step.truncated)
    )
    if (corrected) step.outputVersion = (previous.outputVersion ?? 0) + 1
    this.positions.set(id, index)
    this.steps[index] = step
    if (
      !previous ||
      previous.state !== step.state ||
      previous.kind !== step.kind ||
      previous.command !== step.command ||
      previous.tool !== step.tool ||
      previous.parameters !== step.parameters ||
      previous.restricted !== step.restricted ||
      previous.sources !== step.sources ||
      previous.progressLog !== step.progressLog ||
      previous.progress !== step.progress ||
      previous.detail !== step.detail ||
      previous.durationMs !== step.durationMs ||
      previous.exitCode !== step.exitCode ||
      previous.summary !== step.summary ||
      previous.files?.length !== step.files?.length
    ) {
      if (previous && (step.tool || isNoteKind(step.kind)))
        step.revision = (previous.revision ?? 0) + 1
      return this.save(step)
    }
    if (
      previous.output === step.output &&
      previous.truncated === step.truncated &&
      previous.outputOffset === step.outputOffset
    ) return
    if (!this.stream) return this.save(step)
    // Snapshot providers often repeat the entire growing result.
    const output = step.output ?? ''
    const event = { type:'stepOutput' as const, index, truncated:step.truncated,
      outputVersion:step.outputVersion }
    if (corrected) this.stream({ ...event, replace:true, offset:0, delta:output })
    else this.stream({
      ...event,
      offset: offset + before.length,
      delta: outputDelta ?? output.slice(before.length),
    })
  }
}
