import { useState } from 'react'
import { FolderOpen, GitBranch, MessagesSquare, ShieldCheck } from 'lucide-react'
import type { Member, ProjectInfo, Room } from '../app/public'
import { Dialog, type Dispatch, Failure, MemberSelect, useAction } from './controls'

type Props = { dispatch: Dispatch; members: Member[]; onClose: () => void }

export function Baseline({ project, inPlace }: { project: ProjectInfo; inPlace?: boolean }) {
  return (
    <div className="note baseline">
      <div className="row">
        <GitBranch size={15} />
        <strong>{project.branch || '独立提交'}</strong>
        <code title={project.head}>{project.head.slice(0, 8)}</code>
        <span className={inPlace ? 'warning' : undefined}>{inPlace ? '直接写入' : '独立工作区'}</span>
      </div>
      {!window.room.mobile && <div>{project.root}</div>}
      {project.dirty && (
        <div className="warning">{inPlace ? '包含未提交的改动' : '未提交的改动不会带入'}</div>
      )}
    </div>
  )
}

export function NewProject({
  members,
  currentLead,
  dispatch,
  onCreated,
  onClose,
}: Props & {
  currentLead?: string
  onCreated: (id: string) => void
}) {
  const [name, setName] = useState('')
  const [leadId, setLead] = useState(() => {
    if (currentLead === '' || (currentLead && members.some((m) => m.id === currentLead && m.driver)))
      return currentLead
    return members.find((m) => m.driver)?.id ?? currentLead ?? members[0]?.id ?? ''
  })
  const [project, setProject] = useState<ProjectInfo>()
  const { run, error, pending } = useAction()
  function choose() {
    void run(async () => {
      const path = await window.room.chooseDirectory()
      if (!path) return
      const repo = await window.room.inspect(path)
      const base = (value?: string) => value?.split(/[\\/]/).at(-1) ?? ''
      if (!name || name === base(project?.root)) setName(base(repo.root).slice(0, 56))
      setProject(repo)
    })
  }
  return (
    <Dialog title="新建项目" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void run(async () => {
            const id = await dispatch({
              type: 'createRoom',
              name: name.trim(),
              path: project?.root,
              leadId,
            })
            onCreated(id)
            onClose()
          })
        }}
      >
        <div className="row">
          <button className="btn secondary" type="button" disabled={pending} onClick={choose}>
            <FolderOpen size={16} />
            {project ? '更换目录' : '选择目录'}
          </button>
          {project ? (
            <button className="btn subtle" type="button" onClick={() => setProject(undefined)}>
              移除
            </button>
          ) : (
            <span className="hint">不选仓库时仅供讨论。</span>
          )}
        </div>
        {project && <Baseline project={project} />}
        <label className="field">
          项目名称
          <input
            aria-label="项目名称"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如，报表工具"
            maxLength={56}
          />
        </label>
        <MemberSelect
          title="主控成员"
          members={members}
          value={leadId}
          onChange={setLead}
          empty="自行点名"
        />
        <Failure error={error} />
        <div className="action-row">
          <button type="button" className="btn subtle" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={!name.trim() || pending}>
            创建项目
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function ProjectSettings({
  room,
  members,
  dispatch,
  onClose,
  canDelete,
  onDeleted,
}: Props & { room: Room; canDelete: boolean; onDeleted: () => void }) {
  const { run, pending, error } = useAction()
  const [deleting, setDeleting] = useState(false)
  const [leadId, setLead] = useState(room.leadId)
  const [designerId, setDesigner] = useState(room.designerId ?? '')
  const [executorId, setExecutor] = useState(room.executorId ?? '')
  const [reviewerId, setReviewer] = useState(room.reviewerId ?? '')
  if (deleting)
    return (
      <Dialog title="删除项目" onClose={() => setDeleting(false)}>
        <p className="note warning">永久删除「{room.name}」的本地对话、任务与会话关联。</p>
        <p className="hint">保留仓库、工作区、备份及外部程序历史。</p>
        <Failure error={error} />
        <div className="action-row">
          <button className="btn secondary" onClick={() => setDeleting(false)}>
            取消
          </button>
          <button
            className="btn danger"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                await dispatch({ type: 'deleteRoom', roomId: room.id })
                onDeleted()
              })
            }
          >
            确认删除
          </button>
        </div>
      </Dialog>
    )
  return (
    <Dialog title="项目设置" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void run(async () => {
            await dispatch({
              type: 'roles',
              roomId: room.id,
              leadId,
              designerId: designerId || undefined,
              executorId: executorId || undefined,
              reviewerId: reviewerId || undefined,
            })
            onClose()
          })
        }}
      >
        <div className="identity">
          <span className="symbol">
            {room.project ? <FolderOpen size={21} /> : <MessagesSquare size={21} />}
          </span>
          <div>
            <strong>{room.name}</strong>
            <span>{room.project?.root || '讨论项目'}</span>
          </div>
        </div>
        <div className="preferences">
          <MemberSelect
            title="主控成员"
            members={members}
            value={leadId}
            onChange={setLead}
            empty="自行点名"
          />
          <MemberSelect
            title="方案设计"
            members={members}
            value={designerId}
            onChange={setDesigner}
            empty={leadId ? '主控兼任' : '手动选择'}
          />
          <MemberSelect
            title="执行成员"
            members={members.filter((m) => m.canWrite && (room.project || !m.driver))}
            value={executorId}
            onChange={setExecutor}
            empty="建卡时选择"
          />
          <MemberSelect
            title="复核成员"
            members={members}
            value={reviewerId}
            onChange={setReviewer}
            empty={leadId ? '主控兼任' : '手动选择'}
          />
        </div>
        {leadId && leadId !== room.leadId && (
          <p className="note">保存后直接切换。如需交接摘要，请从对话顶部切换。</p>
        )}
        <details>
          <summary>
            <ShieldCheck size={16} />
            数据与隐私
          </summary>
          <p className="hint">
            本机数据库未加密。程序可按自身配置联网，模型提供方可能收到所发内容。配对手机可查看此项目的全部消息与差异。
          </p>
          <button
            type="button"
            className="btn danger"
            disabled={!canDelete || pending}
            onClick={() => setDeleting(true)}
          >
            删除项目
          </button>
          {!canDelete && <p className="hint">请先停止共享，并保留至少一个其他项目。</p>}
        </details>
        <Failure error={error} />
        <div className="action-row">
          <button type="button" className="btn subtle" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn primary" disabled={pending}>
            保存设置
          </button>
        </div>
      </form>
    </Dialog>
  )
}
