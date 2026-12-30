import { useState } from 'react'
import { Check, ChevronDown, Plus, Search, UserRoundPlus } from './icons'
import type { Assignment, Member } from '../app/public'
import { useMemberName, Avatar, SettingsPane, memberLabel } from './controls'
import { effortLabel } from './workspace-view'
import { connectionLabel, providerGroups } from './providers'

export type TeamDraft = { leadId: string; team: Assignment[] }

// This edits only the local draft. Saving still validates all assignments.
export function removeUnavailable(
  draft: TeamDraft,
  saved: TeamDraft,
  available: ReadonlySet<string>,
): TeamDraft {
  const team = draft.team.filter((row) => available.has(row.memberId))
  const leadId =
    draft.leadId && !available.has(draft.leadId)
      ? team.some((row) => row.memberId === saved.leadId)
        ? saved.leadId
        : ''
      : draft.leadId
  return { team, leadId }
}

export function MemberLibrary({
  members,
  team,
  selected,
  select,
  add,
  create,
  connect,
  close,
}: {
  members: Member[]
  team: Assignment[]
  selected: string[]
  select: (ids: string[]) => void
  add: () => void
  create: (member: Member) => void
  connect: () => void
  close: () => void
}) {
  const short = useMemberName(true)
  const [query, setQuery] = useState('')
  const joined = new Set(team.map((row) => row.memberId))
  const filtered = members.filter((m) =>
    memberLabel(m).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const available = filtered.filter((m) => !joined.has(m.id))
  function toggle(id: string) {
    select(selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id])
  }
  return (
    <SettingsPane title="添加项目成员" changed={!!selected.length} onClose={close}>
      <label className="library-search">
        <Search size={16} />
        <input
          type="search"
          aria-label="搜索角色或模型"
          placeholder="搜索角色或模型"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Enter')
              return
            event.preventDefault()
            if (available.length === 1) toggle(available[0]!.id)
          }}
        />
      </label>
      <div className="member-library">
        {[...available, ...filtered.filter((m) => joined.has(m.id))].map((m) => {
          const member = joined.has(m.id),
            checked = selected.includes(m.id)
          const effort = m.persona?.effort
          const detail = [
            m.description !== m.name && m.description,
            m.model || '默认模型',
            effort && effortLabel(effort),
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <button
              type="button"
              className="library-item"
              key={m.id}
              disabled={member}
              aria-label={(member ? '已加入 ' : '加入 ') + m.name}
              aria-pressed={member || checked}
              onClick={() => toggle(m.id)}
            >
              <Avatar member={m} />
              <span className="library-identity" title={m.name + ' · ' + detail}>
                <span className="truncate">{short(m)}</span>
                <span className="truncate roster-detail">{detail}</span>
              </span>
              {member ? (
                <span className="already-joined">已加入</span>
              ) : (
                <span className="library-check">
                  {checked && <Check size={13} strokeWidth={2.6} />}
                </span>
              )}
            </button>
          )
        })}
        {!filtered.length && <p className="search-empty">没有匹配的角色</p>}
      </div>
      <div className="action-row library-footer">
        <CreateRole members={members} create={create} />
        <button type="button" className="btn subtle connect-tool" onClick={connect}>
          接入供应商
        </button>
        <button type="button" className="btn subtle" onClick={close}>
          取消
        </button>
        <button type="button" className="btn primary" disabled={!selected.length} onClick={add}>
          {selected.length ? '加入 ' + selected.length + ' 人' : '加入'}
        </button>
      </div>
    </SettingsPane>
  )
}

export function TeamEditor({
  draft,
  threadOnly,
  fixedOwnerId,
  members,
  update,
  add,
  editing,
  edit,
}: {
  draft: TeamDraft
  threadOnly: boolean
  fixedOwnerId?: string
  members: Member[]
  update: (draft: TeamDraft) => void
  add: () => void
  editing?: string
  edit: (memberId?: string) => void
}) {
  const short = useMemberName()
  const { team } = draft
  const leadId = fixedOwnerId ?? draft.leadId
  const leadTitle = threadOnly && fixedOwnerId === undefined ? '聊天负责人' : '项目负责人'
  const byId = new Map(members.map((m) => [m.id, m]))
  function modify(id: string, patch: Partial<Assignment>) {
    update({
      ...draft,
      team: team.map((row) => (row.memberId === id ? { ...row, ...patch } : row)),
    })
  }
  function remove(id: string) {
    update({
      leadId: draft.leadId === id ? '' : draft.leadId,
      team: team.filter((row) => row.memberId !== id),
    })
    edit()
  }
  return (
    <section className="roster">
      <div className="roster-heading">
        <span>项目成员</span>
        <button type="button" aria-label="添加项目成员" onClick={add} disabled={!members.length}>
          <Plus size={15} />
          添加
        </button>
      </div>
      {fixedOwnerId !== undefined && (
        <p className="hint wrap">
          群负责人由项目统一指定。要更换负责人，请在分工范围选择「整个项目」。
        </p>
      )}
      <ul aria-label="项目成员">
        {team
          .toSorted((a, b) => Number(b.memberId === leadId) - Number(a.memberId === leadId))
          .map((row) => {
            const { memberId: id, duty } = row
            const member = byId.get(id)
            if (!member) return null
            const isLead = leadId === id
            const expanded = editing === id
            return (
              <li key={id}>
                <button
                  type="button"
                  className="roster-row"
                  title={memberLabel(member)}
                  aria-label={'配置 ' + member.name}
                  aria-expanded={expanded}
                  onClick={() => edit(expanded ? undefined : id)}
                >
                  <Avatar member={member} />
                  <strong className="truncate">{short(member)}</strong>
                  {duty && <span className="roster-detail truncate">{duty}</span>}
                  <span className="roster-route">{isLead && <span>{leadTitle}</span>}</span>
                  <ChevronDown size={15} />
                </button>
                {expanded && (
                  <div className="roster-options">
                    <div className="preferences">
                      <label className="field">
                        项目分工
                        <input
                          aria-label="项目分工"
                          value={duty ?? ''}
                          maxLength={56}
                          placeholder="未指定"
                          onChange={(e) => modify(id, { duty: e.target.value })}
                        />
                      </label>
                    </div>
                    <div className="roster-actions">
                      {fixedOwnerId === undefined && (
                        <button
                          type="button"
                          onClick={() => update({ ...draft, leadId: isLead ? '' : id })}
                        >
                          {(isLead ? '取消' : '设为') + leadTitle}
                        </button>
                      )}
                      {fixedOwnerId !== id && (
                        <button type="button" onClick={() => remove(id)}>
                          {threadOnly ? '从此聊天移除' : '从项目移除'}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        {!team.length && <li className="no-members">暂未添加成员</li>}
      </ul>
    </section>
  )
}

export function CreateRole({
  members,
  create,
}: {
  members: Member[]
  create: (member: Member) => void
}) {
  const sources = providerGroups(members, []).flatMap(({ preset, connections }) =>
    connections.map(([m]) => ({
      member: m!,
      label: connections.length > 1 ? preset.name + ' · ' + connectionLabel(m!) : preset.name,
    })),
  )
  return (
    <label className="library-create">
      <UserRoundPlus size={16} />
      新建角色
      <ChevronDown size={13} />
      <select
        aria-label="选择新角色的供应商"
        value=""
        onChange={(e) => {
          const member = members.find((m) => m.id === e.target.value)
          if (member) create(member)
        }}
      >
        <option value="" disabled>
          选择供应商
        </option>
        {sources.map(({ member, label }) => (
          <option key={member.id} value={member.id} title={label}>
            {label}
          </option>
        ))}
      </select>
    </label>
  )
}
