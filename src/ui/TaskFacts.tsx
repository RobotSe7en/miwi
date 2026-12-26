import { ChevronDown, ClipboardCheck, CodeXml, PencilRuler, Send, ShieldCheck } from 'lucide-react'
import type { Entry, Member } from '../app/public'
import { Baseline } from './ProjectDialog'

const roles = {
  execute: { title: '实施', icon: CodeXml },
  design: { title: '设计', icon: PencilRuler },
  review: { title: '复核', icon: ClipboardCheck },
}

type Assignment = { entry: Entry; member: Member }

export function TaskHeading({ entry, member }: Assignment) {
  const { title, icon: Icon } = roles[entry.role || 'execute']
  return (
    <details className="task-info">
      <summary title="查看任务信息">
        <span className="task-icon">
          <Icon size={17} />
        </span>
        <strong>
          {title} · {member.name}
        </strong>
        <ChevronDown size={14} />
      </summary>
      <div className="task-meta wrap">
        {member.driver && (
          <div>
            {[member.description, member.model || '默认模型', !window.room.mobile && member.home]
              .filter(Boolean)
              .join(' · ')}
          </div>
        )}
        {entry.capability && <div>{entry.capability}</div>}
        <time>{new Date(entry.createdAt).toLocaleString()}</time>
        <div>任务编号　{entry.id}</div>
      </div>
    </details>
  )
}

export function TaskFacts({ entry, member, notify }: Assignment & { notify?: Member }) {
  const readOnly = !!entry.role && entry.role !== 'execute'
  const scope = !member.driver
    ? '本机模拟'
    : readOnly
      ? '请求只读处理所附材料'
      : member.driver === 'codex'
        ? '可读取目录并修改代码'
        : '根据所附材料生成补丁'
  return (
    <>
      <div className="body-text task-brief">{entry.text}</div>
      {entry.criteria && (
        <div className="task-field">
          <strong>验收条件</strong>
          <span className="wrap">{entry.criteria}</span>
        </div>
      )}
      {entry.status === 'draft' && (
        <>
          {entry.project && !readOnly && <Baseline project={entry.project} inPlace={entry.inPlace} />}
          <div className="task-scope">
            <ShieldCheck size={15} />
            <span>
              {scope}
              {member.driver === 'acp' && ' · 工具权限由外部程序控制'}
            </span>
          </div>
        </>
      )}
      {entry.inPlace && entry.status !== 'draft' && (
        <div className="task-scope warning">直接在当前仓库执行，修改即时生效。</div>
      )}
      {notify && (
        <div className={'task-scope' + (entry.returnResult ? ' warning' : '')}>
          <Send size={14} />
          <span>
            {entry.status === 'draft' ? '批准后向' : '已授权向'} {notify.name} 汇报状态与统计
            {entry.returnResult ? '，含结果正文' : ''}
          </span>
        </div>
      )}
      {entry.tests && (
        <div className="task-field">
          <strong>测试结果</strong>
          <span className="wrap">{entry.tests}</span>
        </div>
      )}
      {entry.recovery && <div className="note wrap">{entry.recovery}</div>}
    </>
  )
}
