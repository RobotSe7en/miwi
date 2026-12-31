import { approvalProvider, roleApproval, type ApprovalOption, type ApprovalProvider, type Member } from '../app/public'

// Kept in the current window only. Drafts, quotes, other conversations
// and other versions of an identity never carry these preferences.
export type PermissionMemory = ReadonlyMap<string,{version:number;option:ApprovalOption}>
export type PermissionRow = { key:string; member:Member; override?:ApprovalOption; provider:ApprovalProvider }

export function permissionRows(scope:string, recipients:Member[], owner:Member|undefined, choices:PermissionMemory):PermissionRow[] {
  const people = owner ? [owner,...recipients.filter(m=>m.id!==owner.id)] : recipients
  return people.flatMap(member=>{
    const provider=approvalProvider(member)
    if(!roleApproval(member)) return []
    const key=scope+'\0'+member.id
    const current=choices.get(key)
    const override=current?.version===(member.persona?.version??0) ? current.option : undefined
    return [{key,member,provider,override}]
  })
}

export function rememberPermission(current:PermissionMemory,row:PermissionRow,option:ApprovalOption): PermissionMemory {
  const next=new Map(current)
  // Explicitly returning to the default can still change the mode of a
  // pending reply. A reloaded window has no explicit selection at all.
  next.set(row.key,{version:row.member.persona?.version??0,option})
  return next
}

export function explicitApprovals(rows:PermissionRow[]) {
  const items=rows.flatMap(({member,override})=>override && override.id !== roleApproval(member)
    ? [{memberId:member.id,version:member.persona?.version??0,approval:override.id}] : [])
  return items.length ? items : undefined
}
