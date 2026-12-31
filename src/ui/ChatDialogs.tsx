import { useState } from 'react'
import { chatRemoval, isCoordinator, projectKey, type Room, type Snapshot } from '../app/public'
import { Dialog, Failure, useAction, type Dispatch } from './controls'

export type ChatTarget = {
  room: Room
  name: string
  qualifier?: string
}
export type RemovalTarget = ChatTarget & { project?: true }

export function chatKind({ room }: ChatTarget) {
  return room.kind === 'dm' ? '单聊' : room.participants ? '群聊' : '聊天'
}

export function targetName({ name, qualifier }: ChatTarget) {
  return qualifier ? name + ' · ' + qualifier : name
}

export function RenameChatDialog({
  target,
  dispatch,
  close,
}: {
  target: ChatTarget
  dispatch: Dispatch
  close: () => void
}) {
  const { room, name } = target
  const { run, pending, error } = useAction()
  const from = room.title ?? ''
  return (
    <Dialog
      title="重命名聊天"
      onClose={() => {
        if (!pending) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const title = String(new FormData(e.currentTarget).get('title') ?? '').trim()
          void run(async () => {
            await dispatch({ type: 'renameChat', roomId: room.id, from, title })
            close()
          })
        }}
      >
        <label className="field">
          聊天名称
          <input
            name="title"
            maxLength={70}
            defaultValue={from || name}
            onFocus={(e) => e.target.select()}
          />
        </label>
        <Failure error={error} />
        <div className="action-row">
          <button className="btn subtle" type="button" disabled={pending} onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={pending}>
            保存
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function RemovalDialog({
  target,
  snapshot,
  dispatch,
  close,
  removed,
}: {
  target: RemovalTarget
  snapshot: Snapshot
  dispatch: Dispatch
  close: () => void
  removed: (rooms: Set<string>, entries: Set<string>) => void
}) {
  const { room, project } = target
  const name = targetName(target)
  const { run, pending, error } = useAction()
  // Keep the confirmation tied to what was visible when it opened.
  const [plan] = useState(() => {
    const ids = new Set(
      project
        ? snapshot.rooms
            .filter((r) => !isCoordinator(r) && projectKey(r) === projectKey(room))
            .map((r) => r.id)
        : [room.id],
    )
    const entries = new Set(snapshot.entries.filter((e) => ids.has(e.roomId)).map((e) => e.id))
    const assistants = snapshot.rooms
      .filter((r) => r.coordinated?.some((id) => ids.has(id)))
      .map((r) => r.name)
    const command = project
      ? { type: 'deleteProject' as const, roomId: room.id, revision: snapshot.revision }
      : chatRemoval(room, snapshot.entries)
    return { ids, entries, assistants, command }
  })
  return (
    <Dialog
      title={project ? '删除项目' : '删除' + chatKind(target)}
      onClose={() => {
        if (!pending) close()
      }}
    >
      <p className="wrap">
        {project ? (
          <>从 wim 删除「{name}」及其全部聊天？</>
        ) : room.kind === 'dm' ? (
          <>删除单聊「{name}」和本机执行记录？项目成员和其他聊天会保留。</>
        ) : (
          <>
            删除「{name}」的聊天记录{room.note && '、置顶笔记'}
            和本机执行记录？其他聊天、成员私聊和项目文件会保留。
          </>
        )}
      </p>
      {project && <p className="hint">置顶笔记和本机执行记录也会删除。磁盘上的项目文件会保留。</p>}
      {!!plan.assistants.length && (
        <p className="hint">
          {plan.assistants.join('、')}将不再协调该{project ? '项目' : '聊天'}。
        </p>
      )}
      <p className="hint">此操作无法撤销。</p>
      <Failure error={error} />
      <div className="action-row">
        <button className="btn secondary" disabled={pending} onClick={close}>
          取消
        </button>
        <button
          className="btn danger"
          disabled={pending}
          onClick={() =>
            void run(async () => {
              await dispatch(plan.command)
              removed(plan.ids, plan.entries)
            })
          }
        >
          {pending ? '删除中…' : '确认删除'}
        </button>
      </div>
    </Dialog>
  )
}
