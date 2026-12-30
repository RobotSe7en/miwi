import {advanceTask} from '../core/group-tasks.ts'
import { advanceRelay } from '../core/relay.ts'
import { advanceDiscussion, panelCurrent, type Followup } from '../core/discussion.ts'
import { advanceCooperation } from '../core/cooperation.ts'
import type { Entry, Snapshot } from './public.ts'
import { stillGranted } from '../core/team.ts'

export function queueReport(
  state: Snapshot,
  entry: Entry,
  at: number,
  followup?: Followup,
): Snapshot {
  if(entry.task || entry.post?.implementation) return advanceTask(state,entry,at)
  if (entry.post?.panel) return advanceDiscussion(state, entry, at, followup)
  if (entry.cooperation) state = advanceCooperation(state, entry, at)
  return entry.cooperation || entry.relay ? advanceRelay(state, entry, at) : state
}

export function ordinaryChat(entry: Entry) {
  return (
    !entry.post?.panel &&
    !entry.post?.sender &&
    !entry.role &&
    !entry.question &&
    !entry.relay &&
    !entry.cooperation &&
    !entry.reportIds &&
    !entry.reportTo
  )
}

export function awaitingReply(source: string, state: Snapshot) {
  const entry = state.entries.findLast((e) => e.id === source)
  if (!entry || (entry.status !== 'done' && entry.status !== 'running')) return false
  const { task } = entry
  if (
    task &&
    (task.delivery ||
      task.phase === 'peer_reply' ||
      state.entries.some(
        (e) => e.task?.batchId === task.batchId && e.task.delivery?.integrated && e.status === 'done',
      ))
  )
    return false
  const room = state.rooms.find((r) => r.id === entry.roomId)
  const member = state.members.find((m) => m.id === entry.memberId && !m.archived)
  if (!room || !member || member.persona?.version !== entry.actor?.version) return false
  if (entry.grant && !stillGranted(room, entry.grant)) return false
  if (!entry.post?.group) return ordinaryChat(entry)
  if ((entry.post.phaseEpoch ?? 0) !== (room.chat?.phaseEpoch ?? 0)) return false
  if ((entry.post.authority ?? 0) !== (room.authority?.seq ?? 0)) return false
  if (!entry.post.panel)
    return (
      room.chat?.version === entry.post.groupVersion &&
      (entry.post.sender
        ? !!room.chat?.participants?.includes(member.id)
        : room.chat?.memberId === member.id)
    )
  if (!panelCurrent(entry, room, state.members)) return false
  const root = entry.post.panel.rootId
  const last = state.entries.findLast((e) => e.post?.panel?.rootId === root)
  return !!last && (last.status === 'running' || last.status === 'queued' || last.status === 'done')
}

export function lane(e: Entry, origins?: ReadonlyMap<string, Entry>) {
  if(e.task) return 'work-'+e.task.workId+'-'+e.task.phase
  if (e.post?.panel) return 'panel-' + e.id
  if (e.post?.sender) return 'forward-' + e.id
  if (e.post?.group) return 'group-' + e.post.groupVersion
  const c = e.cooperation
  if (c && (c.phase === 'work' || c.phase === 'resume')) return 'delegated-' + c.workId
  if (e.relay?.phase === 'dispatch') return 'relay-' + e.relay.id
  // Help and summaries stay in the lead's original dispatch conversation.
  const source = c ? origins?.get(c.rootId) : e.relay ? origins?.get(e.relay.rootId) : e
  if (c && source?.relay?.phase === 'dispatch') return 'relay-' + c.rootId
  const prefix = source?.post?.contact ? 'contact-' : ''
  if (source?.grant?.paired) return prefix + 'paired'
  // A native conversation remembers previous tool results. Retiring a lead
  // or removing an assistant's project also retires that reading context.
  if (source?.grant?.readEpoch !== undefined) return 'assistant-' + source.grant.readEpoch
  if (source?.grant && !source.grant.scope) return prefix + 'lead-' + source.grant.lead
  return prefix + 'native'
}
