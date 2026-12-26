import { useState } from 'react'
import { Paperclip } from 'lucide-react'
import type { Entry, Member, Room } from '../app/public'
import { Dialog, type Dispatch, Failure, MemberSelect, useAction } from './controls'

type Role = NonNullable<Entry['role']>
const titles = { execute: '执行成员', design: '设计成员', review: '复核成员' }

export function TaskDialog({
  room,
  members,
  initial,
  preferred,
  previous,
  dispatch,
  onClose,
}: {
  room: Room
  members: Member[]
  initial: { text: string; entry?: Entry }
  preferred?: string
  previous?: Entry
  dispatch: Dispatch
  onClose: (saved?: boolean) => void
}) {
  const { entry } = initial
  const executors = members.filter((m) => m.canWrite && (room.project || !m.driver))
  const [role, setRole] = useState<Role>(entry?.role || 'execute')
  const isWrite = role === 'execute'
  const candidates = isWrite ? executors : members
  const suggested = (role: Role) => {
    if (role === 'execute')
      return (
        [preferred, room.executorId].find((id) => executors.some((m) => m.id === id)) ??
        executors.find((m) => m.driver)?.id ??
        executors[0]?.id
      )
    return (role === 'design' ? room.designerId : room.reviewerId) || room.leadId || preferred
  }
  const [memberId, setMemberId] = useState(() => entry?.memberId ?? suggested(role) ?? '')
  const [text, setText] = useState(initial.text)
  const [criteria, setCriteria] = useState(entry?.criteria || '')
  const [report, setReport] = useState(entry?.reportTo === room.leadId && !!room.leadId)
  const [returnResult, setReturnResult] = useState(report && !!entry?.returnResult)
  const [inPlace, setInPlace] = useState(!!entry?.inPlace)
  const { pending, run, error } = useAction()
  const to = candidates.find((m) => m.id === memberId)
  const lead = members.find((m) => m.id === room.leadId)
  const canChooseDirectory = !window.room.mobile && isWrite && to?.driver === 'codex' && !!room.project
  const tooLong = text.length > 120000
  function choose(id: string) {
    setMemberId(id)
    setInPlace(false)
    setReport(false)
    setReturnResult(false)
  }
  function append(value: string) {
    if (value) setText((old) => [old, value].filter(Boolean).join('\n\n'))
  }
  return (
    <Dialog title={entry ? '编辑任务' : '新建任务'} onClose={() => onClose()}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!to || tooLong || !text.trim()) return
          void run(async () => {
            const fields = {
              roomId: room.id,
              memberId,
              role,
              text: text.trim(),
              criteria: criteria.trim() || undefined,
              reportTo: report && lead ? lead.id : undefined,
              returnResult: report && lead && returnResult ? true : undefined,
              inPlace: canChooseDirectory && inPlace ? true : undefined,
            }
            await dispatch(
              entry
                ? { ...fields, type: 'edit', entryId: entry.id, version: entry.version }
                : { ...fields, type: 'draft' },
            )
            onClose(true)
          })
        }}
      >
        <div className="row task-target">
          <label className="field">
            任务类型
            <select
              aria-label="任务类型"
              value={role}
              onChange={(e) => {
                const next = e.target.value as Role
                setRole(next)
                choose(suggested(next) || '')
              }}
            >
              <option value="execute">实施</option>
              <option value="design">设计 · 只读</option>
              <option value="review">复核 · 只读</option>
            </select>
          </label>
          <MemberSelect
            title={titles[role]}
            value={to?.id || ''}
            members={candidates}
            onChange={choose}
            empty={!to ? '选择成员' : undefined}
          />
        </div>
        {!to ? (
          <p className="hint">暂无可用成员</p>
        ) : !to.driver ? (
          <p className="hint">本机模拟 · 不修改项目</p>
        ) : !isWrite ? (
          <p className="hint">仅发送所附材料。{to.driver === 'acp' && '工具权限由外部程序控制。'}</p>
        ) : (
          <p className={inPlace ? 'note warning' : 'note'}>
            {inPlace ? '直接写入当前仓库，可能影响未提交的改动。' : '独立工作区 · 不含未提交的改动。'}
            {to.driver === 'codex' ? 'Codex 可读取目录文件。' : '按所附代码生成补丁。'}
          </p>
        )}
        {canChooseDirectory && (
          <label className="tick">
            <input
              type="checkbox"
              aria-label="直接修改当前仓库，跳过单独应用步骤"
              checked={inPlace}
              onChange={(e) => setInPlace(e.target.checked)}
            />
            直接修改当前仓库
          </label>
        )}
        <label className="field">
          任务内容
          <textarea
            aria-label="任务内容"
            rows={5}
            placeholder="描述目标与约束…"
            value={text}
            maxLength={120000}
            onChange={(e) => setText(e.target.value)}
            readOnly={pending}
          />
        </label>
        <div className="row attachments">
          {!window.room.mobile && room.project && (
            <button
              className="btn subtle"
              type="button"
              disabled={pending}
              onClick={() => void run(async () => append(await window.room.pickContext(room.id)))}
            >
              <Paperclip size={14} />
              添加文件内容
            </button>
          )}
          {previous?.result && (
            <button
              className="btn subtle"
              type="button"
              onClick={() => append('上一轮结果\n' + previous.result)}
            >
              附上上一轮结果
            </button>
          )}
          {previous?.tests && (
            <button
              className="btn subtle"
              type="button"
              onClick={() => append('上一轮测试\n' + previous.tests)}
            >
              附上测试
            </button>
          )}
          {previous?.changes?.diff && (
            <button
              className="btn subtle"
              type="button"
              onClick={() => append('上一轮差异\n' + previous.changes!.diff)}
            >
              附上差异
            </button>
          )}
        </div>
        <label className="field">
          验收条件
          <textarea
            aria-label="验收条件"
            rows={2}
            className="compact"
            placeholder="选填"
            value={criteria}
            maxLength={12000}
            onChange={(e) => setCriteria(e.target.value)}
          />
        </label>
        {entry?.reportTo && entry.reportTo !== room.leadId && (
          <p className="note warning">主控已变更，保存后取消旧授权。</p>
        )}
        {lead && to && (
          <label className="tick">
            <input
              type="checkbox"
              aria-label="自动汇报"
              checked={report}
              onChange={(e) => {
                setReport(e.target.checked)
                setReturnResult(false)
              }}
            />
            向 {lead.name} 自动汇报状态与统计
          </label>
        )}
        {report && lead && (
          <label className="tick warning">
            <input
              type="checkbox"
              aria-label="回传结果正文"
              checked={returnResult}
              onChange={(e) => setReturnResult(e.target.checked)}
            />
            回传结果正文（可能含代码和文件名）
          </label>
        )}
        <Failure error={error || (tooLong ? '内容超过 12 万字，请精简后保存。' : '')} />
        <div className="action-row">
          <button type="button" className="btn subtle" onClick={() => onClose()}>
            取消
          </button>
          <button className="btn primary" disabled={!to || !text.trim() || tooLong || pending}>
            {entry ? '保存修改' : '保存草稿'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
