import { useRoleCatalog } from './role-catalog'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { approvalLabel, expandedAccess, roleApproval, staticApprovals, type ApprovalOption } from '../app/public'
import { ArrowLeft, Check, ChevronDown, ChevronRight, LoaderCircle, ShieldAlert, ShieldCheck } from './icons'
import { Avatar } from './controls'
import type { PermissionRow } from './permissions'

export type PickPermission = (row:PermissionRow,option:ApprovalOption)=>void

function display(row: PermissionRow) {
  return row.override?.label ?? approvalLabel(row.provider,row.member.persona?.approval)
}
function elevated(row:PermissionRow) {
  return expandedAccess(row.provider,row.override?.id ?? row.member.persona?.approval)
}

// One lazy read for the inspected role. Opening a group never launches
// every member's program. Leave ordinary typing and role switching local.
function ModeMenu({row,back,pick}:{
  row:PermissionRow;back?:()=>void;pick:(option:ApprovalOption)=>void
}) {
  const {member,provider,override}=row
  const preset = roleApproval(member)
  const native = provider==='acp' || provider==='agy' || provider==='codex'
  const {catalog,failed,retry,loading:busy}=useRoleCatalog(member,native)
  const [confirm,setConfirm]=useState<ApprovalOption>()
  const options = catalog ? catalog.approvals ?? [] : staticApprovals(provider) ?? []
  const selection=override?.id ?? preset ?? catalog?.approvalCurrent
  const allowed = !failed && !busy
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(()=>{
    if (busy || confirm) return
    const active = list.current
    if (!active || active.closest(':popover-open')?.contains(document.activeElement)) return
    const selected = active.querySelector<HTMLButtonElement>('button[aria-checked=true]:enabled')
    ;(selected ?? active.querySelector<HTMLButtonElement>('button:enabled'))?.focus({preventScroll:true})
  }, [busy, confirm])
  function select(option:ApprovalOption) {
    if (expandedAccess(provider,option.id) && selection!==option.id) setConfirm(option)
    else pick(option)
  }
  if (confirm) return <div className="mode-confirm" role="alertdialog" aria-label={'开启'+confirm.label}>
    <strong>为 {member.name} 开启{confirm.label}？</strong>
    <p>仅限当前聊天。{member.name} 可能无需逐次批准就能运行命令或修改项目外的文件。</p>
    <div className="action-row">
      <button type="button" autoFocus className="btn subtle" onClick={()=>setConfirm(undefined)}>取消</button>
      <button type="button" className="btn primary" onClick={()=>pick(confirm)}>开启 {confirm.label}</button>
    </div>
  </div>
  return <>
    <div className="mode-heading">
      {back && <button type="button" className="icon" aria-label="返回成员" onClick={back}><ArrowLeft size={15}/></button>}
      <Avatar member={member}/><strong className="truncate">{member.name}</strong>
      {busy && <LoaderCircle className="spin" aria-label="正在读取权限" size={15}/>}
    </div>
    <div role="menu" ref={list} aria-label={member.name+' 执行权限'} aria-busy={busy}>
      {options.map(option=><button type="button" role="menuitemradio"
        key={option.id} aria-checked={selection===option.id}
        disabled={!allowed} onClick={()=>select(option)}>
        <span className="truncate">{option.label}</span>
        {expandedAccess(provider,option.id)&&<ShieldAlert size={14} className="mode-alert"/>}
        {selection===option.id && <Check size={15}/>}
      </button>)}
      {failed && <button type="button" role="menuitem" onClick={retry}>重新读取权限</button>}
      {allowed && !options.length && <p role="status">此工具不支持切换审批方式</p>}
    </div>
  </>
}

export function PermissionPicker({rows,recipientId,disabled,onOpen,onPick}:{
  rows:PermissionRow[]; recipientId?:string; disabled:boolean; onOpen:()=>void; onPick:PickPermission
}) {
  const id=useId()
  const menu=useRef<HTMLDivElement>(null)
  const [opened,setOpened]=useState(false)
  const [inspecting,setInspecting]=useState<string>()
  const multiple=rows.length>1
  const row=multiple ? rows.find(item=>item.key===inspecting) : rows[0]
  const label=multiple?'分别设置':display(rows[0]!)
  const title=multiple?rows.map(item=>item.member.name+' · '+display(item)).join('\n')
    : rows[0]!.member.name+' · '+label
  const elevatedMode=rows.some(elevated)
  useLayoutEffect(()=>{
    if(opened && !row) menu.current?.querySelector<HTMLButtonElement>('button[role=menuitem]:enabled')?.focus({preventScroll:true})
  },[opened,inspecting])
  function pick(option:ApprovalOption){
    if(!row) return
    menu.current?.hidePopover()
    onPick(row,option)
  }
  return <>
    <button type="button" className="permission-picker" disabled={disabled}
      title={title} aria-label={multiple?'执行权限 分别设置':'执行权限 '+rows[0]!.member.name+' '+label}
      aria-haspopup="menu" aria-expanded={opened} data-elevated={elevatedMode||undefined}
      popoverTarget={id} onClick={onOpen}>
      {!multiple && row && row.member.id !== recipientId ? <Avatar member={row.member}/>
        : elevatedMode?<ShieldAlert size={16}/>:<ShieldCheck size={16}/>}
      <span className="truncate">{label}</span><ChevronDown size={13}/>
    </button>
    <div popover="auto" className="permission-menu" ref={menu} id={id}
      onToggle={e=>{
        const show=e.currentTarget.matches(':popover-open')
        setOpened(show)
        if(!show)setInspecting(undefined)
      }}
      onKeyDown={e=>{
        if(e.key==='Escape') {e.stopPropagation();return}
        if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return
        const items=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role]:enabled'))
        if(!items.length)return
        e.preventDefault()
        const current=items.findIndex(b=>b===document.activeElement)
        const index=e.key==='Home'?0:e.key==='End'?items.length-1:
          (current+(e.key==='ArrowDown'?1:-1)+items.length)%items.length
        items[index]?.focus()
      }}>
      {opened && (row ? <ModeMenu row={row} key={row.key+'-'+row.member.persona?.version}
        back={multiple?()=>setInspecting(undefined):undefined} pick={pick}/>
        : <div role="menu" aria-label="成员执行权限">
          {rows.map(item=><button key={item.key} type="button" role="menuitem"
            onClick={()=>setInspecting(item.key)} aria-label={item.member.name+' '+display(item)}>
            <Avatar member={item.member}/><strong className="truncate">{item.member.name}</strong>
            <span className="mode-origin truncate">{display(item)}</span><ChevronRight size={14}/>
          </button>)}
        </div>)}
    </div>
  </>
}
