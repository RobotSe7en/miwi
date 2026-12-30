import { peerTools, peerPrompt } from './peer-tools.ts'
import { boardChanges } from './chair-updates.ts'
import { coordinatorNotes } from './handoff.ts'
import { dispatchTasks, implementers, reportTask } from '../core/group-tasks.ts'
import { cleanupStatus, latestTasks, taskStatus } from '../core/task-state.ts'
import {
  ToolInputError,
  resourceInputs,
  type GroupRecords,
  type ResourceHandlers,
} from './ports.ts'
import type { Entry, Snapshot, GroupTask } from './public.ts'

type Change = (s: Snapshot) => Snapshot
function summary(entry: Entry, entries: Entry[]) {
  const { key, title, dependsOn, workspace, progress, help, delivery, checks } = entry.task!
  return {
    key,
    title,
    memberId: entry.memberId,
    dependsOn,
    status: taskStatus(entry, entries),
    workspace,
    progress,
    checks,
    help,
    delivery,
    cleanup: cleanupStatus(entry, entries),
    messageId: entry.messageId,
  }
}

export function taskTools(
  entry: Entry,
  load: () => Snapshot,
  update: (fn: Change) => void,
  handlers: ResourceHandlers,
  records: GroupRecords,
) {
  const task = entry.task
  const batchId = task?.batchId ?? (entry.post?.implementation ? entry.id : undefined)
  const find = (key?: string) => {
    const entries = load().entries.filter(
      (e) => e.roomId === entry.roomId && e.post?.group && !e.post.contact,
    )
    const current = batchId ?? entries.findLast((e) => e.task)?.task?.batchId
    return latestTasks(entries, current)
      .filter((e) => !key || e.task!.key === key)
      .map((e) => summary(e, entries))
  }
  handlers.read_task = ({ key }) => JSON.stringify(find(key))
  handlers.read_delivery = ({ key }) => JSON.stringify(find(key).filter((item) => item.delivery))
  if (entry.post?.implementation) {
    handlers.dispatch_tasks = ({ tasks, planVersion }) => {
      if (planVersion !== undefined && planVersion !== entry.post?.planVersion)
        throw new ToolInputError('请使用用户发起时的方案版本')
      update((s) => dispatchTasks(s, entry, tasks, Date.now()))
      return '已安排 ' + tasks.length + ' 项任务。请结束本轮，由成员执行并交付。'
    }
  } else if (task && (task.phase === 'work' || task.phase === 'integrate')) {
    const publish = (patch: Parameters<typeof reportTask>[2], text: string) => {
      update((s) => reportTask(s, entry, patch, Date.now()))
      return text
    }
    handlers.publish_progress = ({ summary }) => publish({ progress: summary }, '已更新进度')
    handlers.request_help = ({ question }) =>
      publish({ help: question }, '已记录求助，请结束本轮。')
    handlers.report_workspace = (workspace) => publish({ workspace }, '已记录工作区')
    handlers.report_delivery = (delivery) =>
      publish({ delivery }, '已记录交付，请简要回复并结束本轮。')
  }
  if (task) peerTools(entry, load, update, handlers, records)
}

function projectGuidance(task: GroupTask, git: boolean) {
  if (!git) return '这是普通文件夹。只在当前目录顺序实施，不创建 Git 仓库，交付时 cleanup=none。'
  const original =
    '启动时本地分支 ' +
    (task.baseBranch || '（分离状态）') +
    '，基线 ' +
    task.baseHead +
    '。' +
    (task.dirty ? '起始目录有未提交内容。' : '') +
    '以启动时的当前文件为准，包括已有未提交及未跟踪的文件。保护用户改动，勿覆盖、丢弃或提交无关内容。只做本地提交，不推送。'
  if (task.phase === 'integrate')
    return (
      original +
      '\n由你负责把本批全部交付集成到启动时本地分支，完成必要的本地提交。集成成功后自行清理本批临时工作区和分支。只清理能确定由本批创建且内容已安全集成的资源。报告最终 commit、integrated=true 和 cleanup=done。若有冲突或不能安全完成，保留成果并说明。'
    )
  if (!task.multi)
    return (
      original +
      '\n直接在原目录完成实施，由你提交并集成到启动时的本地分支，清理自己创建的临时资源。报告 commit、integrated=true 和 cleanup=done 或 none。'
    )
  return (
    original +
    '\n多成员协作。优先用你自己的原生 worktree 能力自行选择隔离目录和分支，原生能力不足时由你自行解决。隔离时带入已有工作区改动。确认已隔离且之后不写原目录，才调用 report_workspace(mode="isolated",branch=实际分支,description=工作区位置)。否则在当前目录串行执行并报告 current。由你提交本项变更，交付时报告 commit、integrated=false、cleanup=pending，保留资源供集成成员使用。'
  )
}

export function taskPrompt(
  entry: Entry,
  state: Snapshot,
  previous?: Entry,
  records?: GroupRecords,
) {
  const room = state.rooms.find((r) => r.id === entry.roomId)!
  const task = entry.task
  if (!task) {
    const roster = implementers(state, room, entry.post!.implementation!.assignees)
    return [
      '用户已明确发起实施。你是本群负责人，本轮只负责分工，不直接改动文件。按用户点名、已发布方案、可用群成员的顺序决定分工。用 dispatch_tasks 一次性提交 tasks 数组。每项使用 key、memberId、title、instruction 和可选的 dependsOn。然后向用户说明并结束。无需另设复验或等待交付。只用下列成员编号。',
      ...roster.map((m) => m.id + ' | ' + m.name + ' | ' + m.description),
      coordinatorNotes(entry, state, previous),
      !entry.post?.planVersion &&
        room.board &&
        '本群消息板 v' +
          room.board.version +
          '。先核对相关目标和已确认要求，缺少明确任务时说明需要用户补充什么。',
      '用户原话\n' + entry.text,
      entry.post?.quote?.text,
    ]
      .filter(Boolean)
      .join('\n\n')
  }
  const peers = records && peerPrompt(entry, state, records)
  if (task.phase === 'peer_reply') return peers ?? ''
  const tasks = latestTasks(state.entries, task.batchId)
  if (task.phase === 'help')
    return [
      '实施成员遇到阻碍。只回答这个问题，系统会把答复交给原执行成员。最终答复在群内公开，只写可公开的裁决，不要复述定向消息中的私密内容。',
      tasks.some((e) => e.task!.workId === task.workId && e.task!.phase === 'work') &&
        '如需私下回复，用 notify_peer 定向发送，toTaskKeys 填 ' +
          JSON.stringify([task.key]) +
          '，私密内容只放在 body。',
      '可用 read_peer_messages 查阅本批直聊，includeAll=true 包含已答复的消息。',
      task.title,
      task.instruction,
      task.help,
      '如需记录新决定，可调用 update_board 更新本群消息板。',
      peers,
    ]
      .filter(Boolean)
      .join('\n\n')
  const board =
    task.boardVersion === undefined || task.boardVersion === room.board?.version
      ? room.board
      : task.boardVersion
        ? records?.board(room.id, task.boardVersion)
        : undefined
  const last = previous?.task?.boardVersion
  const changes =
    (task.answer || task.peerAnswer) &&
    room.board &&
    last !== undefined &&
    room.board.version > last
      ? boardChanges(room.board, last ? records?.board(room.id, last) : undefined)
      : []
  const dependencies = tasks.filter((e) => task.dependsOn?.includes(e.task!.key))
  const request =
    task.phase === 'integrate' &&
    state.entries.find((e) => e.id === task.batchId && e.roomId === room.id && e.post?.implementation)
  return [
    board?.goal && '本批目标 · ' + board.goal,
    ...(board?.items ?? [])
      .filter(
        (item) => item.confirmed && (item.section === 'requirement' || item.section === 'decision'),
      )
      .map((item) => '用户已确认 ' + item.id + ' ' + item.text),
    changes.length && '消息板变更\n' + changes.join('\n'),
    '你是本群实施成员。用户已授权按以下任务实施。由你使用原生工具执行，沿用当前审批权限。',
    '任务 ' + task.key + ' · ' + task.title + '\n' + task.instruction,
    request &&
      '分工和分项实施已完成。请核对本批用户原话，落实其中的集成、验收与清理要求，遵守操作限制，不要重复分派。\n' +
        request.text,
    task.answer && '对上次求助的答复\n' + task.answer,
    peers,
    task.workspace && '上次工作区\n' + JSON.stringify(task.workspace),
    ...dependencies.map((e) => '前置交付\n' + JSON.stringify(summary(e, state.entries))),
    projectGuidance(task, room.project?.kind !== 'folder'),
    '可用 publish_progress 更新进度。确实受阻时用 request_help 并结束；完成后必须调用 report_delivery 并向群内简要说明结果。不要臆测成功。',
  ]
    .filter(Boolean)
    .join('\n\n')
}

// A tool-less harness may finish with one structured reply. Do not interpret
// prose, scan ordinary chats or issue another model call to classify it.
export function taskReply(entry: Entry, result: string, save: (fn: Change) => void) {
  let value
  try {
    value = JSON.parse(result.trim().replace(/^```(?:json)?\s*|\s*```$/gu, ''))
  } catch {
    return result
  }
  if (entry.post?.implementation) {
    const parsed = resourceInputs.dispatch_tasks.safeParse(value)
    if (!parsed.success) return result
    const { tasks, planVersion } = parsed.data
    if (planVersion && planVersion !== entry.post.planVersion) throw Error('方案版本已变化')
    save((s) => dispatchTasks(s, entry, tasks, Date.now()))
    return '已安排 ' + tasks.length + ' 项任务。'
  }
  if (!entry.task || entry.task.phase === 'help' || entry.task.phase === 'peer_reply') return result
  const parsed = resourceInputs.report_delivery.safeParse(value?.delivery)
  if (parsed.success) {
    save((state) => reportTask(state, entry, { delivery: parsed.data }, Date.now()))
    return parsed.data.summary
  }
  const help = resourceInputs.request_help.safeParse(value)
  if (help.success) {
    save((state) => reportTask(state, entry, { help: help.data.question }, Date.now()))
    return help.data.question
  }
  return result
}
export function fallbackFormat(entry: Entry) {
  if (entry.post?.implementation)
    return '本轮无法挂载 wim 工具。无需执行命令或调用分派工具，仅返回 JSON {"tasks":[{"key":"a","memberId":"成员编号","title":"名称","instruction":"执行要求","dependsOn":[]}]}。'
  if (entry.task && entry.task.phase !== 'help' && entry.task.phase !== 'peer_reply')
    return '本轮无法挂载 wim 工具。工作区按串行处理，结束时只返回 JSON {"delivery":{"summary":"结果","commit":"实际提交号，无 Git 则省略","integrated":true,"cleanup":"done"}}。多人分项 integrated=false，cleanup=pending。受阻返回 {"question":"具体问题"}。'
  return ''
}
