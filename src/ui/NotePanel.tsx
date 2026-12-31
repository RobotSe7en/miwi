import { useState } from 'react'
import type { Room } from '../app/public'
import { Failure, useAction, type Dispatch } from './controls'

export function NotePanel({
  room,
  mobile,
  dispatch,
}: {
  room: Room
  mobile: boolean
  dispatch: Dispatch
}) {
  const { note } = room
  const current = {
    baseVersion: note?.version ?? 0,
    locked: note?.locked ?? '',
    body: note?.body ?? '',
  }
  const [editing, setEditing] = useState<typeof current>()
  const { pending, error, run } = useAction()
  const value = editing ?? current
  const stale = value.baseVersion !== current.baseVersion
  return (
    <form
      className="room-note"
      onSubmit={(event) => {
        event.preventDefault()
        if (mobile || !editing || pending || stale) return
        void run(async () => {
          await dispatch({ type: 'updateNote', roomId: room.id, ...editing })
          setEditing(undefined)
        })
      }}
    >
      <header>
        <strong>置顶笔记</strong>
        <span>v{current.baseVersion}</span>
      </header>
      <label className="field">
        用户红线
        <textarea
          aria-label="用户红线"
          rows={5}
          maxLength={4000}
          readOnly={mobile || pending}
          value={value.locked}
          placeholder="只有你可以修改的约束"
          onChange={(e) => setEditing({ ...value, locked: e.target.value })}
        />
      </label>
      <label className="field">
        目标与共识
        <textarea
          aria-label="目标与共识"
          rows={12}
          maxLength={8000}
          readOnly={mobile || pending}
          value={value.body}
          placeholder="目标、分歧、已排除的路径与分工"
          onChange={(e) => setEditing({ ...value, body: e.target.value })}
        />
      </label>
      {mobile ? (
        <p className="hint">请在电脑上编辑笔记</p>
      ) : (
        <>
          {stale && (
            <p role="alert" className="failure">
              笔记已更新。请先复制需要保留的内容，再载入最新版。
            </p>
          )}
          <Failure error={error} />
          <div className="action-row">
            {editing && (
              <button
                type="button"
                className="btn subtle"
                disabled={pending}
                onClick={() => setEditing(undefined)}
              >
                {stale ? '载入最新版' : '取消'}
              </button>
            )}
            <button className="btn primary" disabled={pending || stale || !editing}>
              保存笔记
            </button>
          </div>
        </>
      )}
    </form>
  )
}
