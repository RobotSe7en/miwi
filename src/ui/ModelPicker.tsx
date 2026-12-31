import { useState } from 'react'
import { Select } from './controls'
import { useRoleCatalog } from './role-catalog'
import { RefreshCw } from './icons'
import { approvalLabel, approvalProvider, defaultApproval, staticApprovals, validApproval, type ApprovalProvider, type Member, type ModelCatalog } from '../app/public'
import { effortLabel } from './workspace-view'

export function approvalField(
  driver: ApprovalProvider,
  value: string,
  catalog: ModelCatalog | undefined,
  loading: boolean,
  onChange: (value: string) => void,
) {
  const options = (catalog ? catalog.approvals : staticApprovals(driver)) ?? []
  const selected = value || defaultApproval(driver) || catalog?.approvalCurrent || ''
  const missing = !!selected && !options.some(o => o.id === selected)
  // A failed probe says nothing about a previously saved ACP mode. The
  // adapter still needs a fresh confirmation before it can send any prompt.
  const invalid = !loading && (missing && (!!catalog || !validApproval(driver,selected)) || !!options.length && !selected)
  const controls = (options.length || selected) ? (
    <label className="field">
      审批方式
      <Select
        aria-label="审批方式"
        disabled={loading}
        aria-invalid={invalid}
        value={selected}
        onChange={e => onChange(e.target.value)}
      >
        {!selected && <option disabled value="">选择审批方式</option>}
        {missing && (
          <option value={selected} disabled>
            {approvalLabel(driver, selected)}{invalid ? ' · 不可用' : ''}
          </option>
        )}
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </Select>
    </label>
  ) : null
  return { controls, invalid, selected }
}

export function useModelPicker(member: Member, mode: 'create' | 'edit') {
  const provider = approvalProvider(member)
  const initialApproval = (mode === 'edit' && member.persona?.approval) || defaultApproval(provider) || ''
  const [approval, setApproval] = useState(initialApproval)
  const [model, setModel] = useState(member.model || '')
  const [effort, setEffort] = useState(member.persona?.effort || '')
  const { catalog, failed, retry, loading } = useRoleCatalog(member, true, 'connection')
  const choices = catalog?.models ?? []
  const current = choices.find((m) => m.id === catalog?.current)
  const optionFor = (value: string) => (value ? choices.find((m) => m.id === value) : current)
  const levelsFor = (value: string) => optionFor(value)?.efforts ?? catalog?.efforts ?? []
  const item = optionFor(model)
  const levels = levelsFor(model)
  const pendingEffort = loading && member.driver !== 'pi' && member.driver !== 'local'
  const missing = !!model && !!choices.length && !item
  const invalid = !!effort && !!catalog && !levels.includes(effort)
  const changed = model !== (member.model || '') || effort !== (member.persona?.effort || '') ||
    approval !== initialApproval
  const field = approvalField(provider, approval, catalog, loading, setApproval)
  const ready = (!member.model || !!model.trim()) && !loading && !missing && !invalid && !field.invalid && (member.driver !== 'local' || !!model.trim())
  const change = (value: string) => {
    setModel(value)
    if (effort && !levelsFor(value).includes(effort)) setEffort('')
  }
  const controls = (
    <div className="preferences model-picker">
      <label className="field">
        模型
        {loading ? (
          <Select aria-label="模型" aria-busy="true" disabled>
            <option value={model}>{model || '读取中…'}</option>
          </Select>
        ) : choices.length ? (
          <Select
            aria-label="模型"
            value={model}
            onChange={(e) => change(e.target.value)}
            aria-invalid={missing}
          >
            <option value="" disabled={!!member.model}>{current ? '默认 · ' + current.label : '默认模型'}</option>
            {missing && (
              <option value={model} disabled>
                {model} · 不可用
              </option>
            )}
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        ) : (
          <span className="row">
            <input
              aria-label="模型"
              spellCheck={false}
              maxLength={160}
              placeholder={member.driver === 'local' ? '本机模型名' : '默认模型'}
              value={model}
              onChange={(e) => change(e.target.value)}
            />
            {failed && (
              <button
                type="button"
                className="icon"
                title="重新读取模型"
                aria-label="重新读取模型"
                onClick={retry}
              >
                <RefreshCw size={15} />
              </button>
            )}
          </span>
        )}
      </label>
      {(pendingEffort || !!levels.length || !!effort) && (
        <label className="field">
          思考强度
          <Select
            aria-label="思考强度"
            aria-busy={loading}
            disabled={loading}
            value={effort}
            onChange={(e) => setEffort(e.target.value)}
            aria-invalid={invalid}
          >
            <option value="">{item?.preferred ? '默认 · ' + effortLabel(item.preferred) : '默认强度'}</option>
            {effort && !levels.includes(effort) && (
              <option value={effort} disabled>
                {effortLabel(effort)}
                {invalid ? ' · 不可用' : ''}
              </option>
            )}
            {levels.map((v) => (
              <option key={v} value={v}>
                {effortLabel(v)}
              </option>
            ))}
          </Select>
        </label>
      )}
      {field.controls}
    </div>
  )
  return { model: model.trim(), effort, approval: field.selected, changed, ready, controls }
}
