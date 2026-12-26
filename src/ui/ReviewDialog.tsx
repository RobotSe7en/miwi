import { useRef, useState } from 'react'
import { FileCode2 } from 'lucide-react'
import type { Entry, Member, Room } from '../app/public'
import { Dialog, type Dispatch, Failure, MemberSelect, useAction } from './controls'

export type Operation =
  | 'review'
  | 'apply'
  | 'cleanup'
  | 'official'
  | 'diff'
  | 'verify'
  | 'returnExternal'

function Diff({ entry }: { entry: Entry }) {
  const source = useRef<HTMLPreElement>(null)
  const changes = entry.changes
  if (!changes) return null
  if (!changes.diff) return (
    <>
      <p className="note">{changes.files.join('、') || '没有实际变更'}</p>
      {changes.blocked && <p className="note warning">{changes.blocked}</p>}
    </>
  )
  const files: { line: number; added: number; removed: number }[] = []
  let inHunk = false
  const lines = changes.diff.split('\n')
  const patch = lines.map((line, index) => {
    if (line.startsWith('diff --git ')) {
      files.push({ line: index, added: 0, removed: 0 })
      inHunk = false
    }
    const file = files.at(-1)
    if (line.startsWith('@@')) inHunk = true
    if (file && inHunk && line.startsWith('+')) file.added++
    if (file && inHunk && line.startsWith('-')) file.removed++
    const kind = line.startsWith('diff --git ') ? 'diff-heading'
      : line.startsWith('@@') ? 'hunk'
      : !inHunk ? 'diff-meta'
      : line.startsWith('+') ? 'inserted'
      : line.startsWith('-') ? 'deleted' : ''
    return <span key={index} className={kind}>{line}{index + 1 < lines.length && '\n'}</span>
  })
  return (
    <>
      {changes.blocked && <p className="note warning">{changes.blocked}</p>}
      <div className="diff-index" aria-label="变更文件">
        {changes.files.map((name, index) => {
          const file = files[index]
          return (
            <button
              key={name}
              disabled={!file}
              aria-label={'跳到 ' + name}
              title={name}
              onClick={() => {
                const el = source.current
                const target = file && el?.children[file.line]
                if (target instanceof HTMLElement) el?.scrollTo({ top: target.offsetTop, left: 0 })
              }}
            >
              <FileCode2 size={15} />
              <span className="truncate">{name}</span>
              {file && <><b>+{file.added}</b><b>−{file.removed}</b></>}
            </button>
          )
        })}
      </div>
      <pre className="diff" ref={source}>{patch}</pre>
    </>
  )
}

export function ReviewDialog({
  op,
  entry,
  room,
  members,
  dispatch,
  onClose,
}: {
  op: Operation
  entry: Entry
  room: Room
  members: Member[]
  dispatch: Dispatch
  onClose: () => void
}) {
  const ref = { entryId: entry.id, roomId: room.id, version: entry.version }
  const { pending, error, run } = useAction()
  const [memberId, setMemberId] = useState(room.reviewerId || room.leadId || '')
  const [text, setText] = useState('请复核下方任务结果，区分已验证内容和待核实部分。\n\n' + entry.result)
  const [summary, setSummary] = useState('')
  const [appOnly, setAppOnly] = useState(false)
  const title = {
    review: '发送复核',
    apply: '应用变更',
    cleanup: '清理工作区',
    official: '交给官方应用',
    diff: '查看差异',
    verify: '运行测试',
    returnExternal: '带回结果',
  }[op]
  function perform() {
    void run(async () => {
      if (op === 'official') {
        await window.room.open(entry.id, appOnly ? 'officialOnly' : 'official')
        onClose()
        return
      }
      if (op === 'review') await dispatch({ type: op, ...ref, memberId, text: text.trim() })
      if (op === 'returnExternal') await dispatch({ type: op, ...ref, text: summary.trim() })
      if (op === 'apply' || op === 'cleanup' || op === 'verify') await dispatch({ type: op, ...ref })
      onClose()
    })
  }
  return (
    <Dialog title={title} wide={op === 'diff' || op === 'apply' || op === 'review'} onClose={onClose}>
      {op === 'review' && (
        <>
          <p className="hint">仅发送下方内容，请核对代码与文件名。</p>
          <MemberSelect
            title="复核成员"
            members={members.filter((m) => !m.archived)}
            value={memberId}
            onChange={setMemberId}
            empty="选择收件人"
          />
          <label className="field">
            复核内容
            <textarea
              aria-label="复核内容"
              value={text}
              rows={9}
              maxLength={120000}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <div className="row attachments">
            <button className="btn subtle" onClick={() => setText(text + '\n\n任务要求\n' + entry.text)}>
              附上原任务
            </button>
            {entry.criteria && (
              <button
                className="btn subtle"
                onClick={() => setText(text + '\n\n验收条件\n' + entry.criteria)}
              >
                附上验收条件
              </button>
            )}
            {entry.tests && (
              <button
                className="btn subtle"
                onClick={() => setText(text + '\n\n本机测试\n' + entry.tests)}
              >
                附上测试
              </button>
            )}
            {entry.changes?.diff && (
              <button
                className="btn subtle"
                onClick={() => setText(text + '\n\n代码变更\n' + entry.changes!.diff)}
              >
                附上差异
              </button>
            )}
          </div>
          {text.length > 120000 && <p className="failure">超过 12 万字，请精简后再发送。</p>}
        </>
      )}
      {op === 'official' && (
        <>
          <p className="note wrap">
            {appOnly
              ? '打开 Codex 空白会话。带回时核对原目录。'
              : '仅向 Codex 传递目录路径\n' + (entry.worktree || room.project?.root)}
          </p>
          <label className="tick">
            <input
              type="checkbox"
              checked={appOnly}
              onChange={(event) => setAppOnly(event.target.checked)}
              disabled={pending}
            />
            仅打开官方应用，不传目录
          </label>
          <p className="note warning">请手动发送任务，避免同时修改同一目录。</p>
        </>
      )}
      {op === 'returnExternal' && (
        <>
          <p className="hint">请先确认官方应用已停止写入。带回后会核对变更。</p>
          <label className="field">
            外部结果
            <textarea
              rows={4}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              maxLength={120000}
              placeholder="实际修改、验证结论或未完成原因…"
            />
          </label>
        </>
      )}
      {op === 'verify' && (
        <>
          <p className="note wrap">
            <code>node --test</code>
            <br />
            {entry.worktree}
          </p>
          <p className="note warning">将执行仓库代码，可读写本机文件及访问网络。仅运行可信代码。</p>
          {entry.reportTo && <p className="hint">将回传测试统计。</p>}
        </>
      )}
      {op === 'cleanup' && (
        <p className="note warning">
          将移除独立工作区及其中的修改。
          <br />
          {entry.worktree}
        </p>
      )}
      {op === 'apply' && (
        <p className="note warning">
          写入下方目录，不提交或推送。
          <br />
          {entry.project?.root}
        </p>
      )}
      {(op === 'diff' || op === 'apply') && <Diff entry={entry} />}
      <Failure error={error} />
      <div className="action-row">
        <button className="btn secondary" disabled={pending} onClick={onClose}>
          {op === 'diff' ? '完成' : '取消'}
        </button>
        {op !== 'diff' && (
          <button
            className={op === 'cleanup' ? 'btn danger' : 'btn primary'}
            disabled={
              pending ||
              (op === 'returnExternal' && !summary.trim()) ||
              (op === 'review' && (!memberId || !text.trim() || text.length > 120000))
            }
            onClick={perform}
          >
            {
              {
                review: '发送给复核成员',
                apply: '确认应用',
                cleanup: '确认清理',
                official: '打开官方应用',
                verify: '确认运行',
                returnExternal: '确认带回',
              }[op]
            }
          </button>
        )}
      </div>
    </Dialog>
  )
}
