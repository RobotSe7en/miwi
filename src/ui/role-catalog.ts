import { useEffect, useState } from 'react'
import { approvalProvider, sameConnection, staticApprovals, type Member, type ModelCatalog } from '../app/public'

type Scope = 'role' | 'connection'
type CatalogRead = {
  member: Member
  expires: number
  result: Promise<ModelCatalog>
  catalog?: ModelCatalog
}

function sameRole(a: Member, b: Member) {
  return a.id === b.id && a.persona?.version === b.persona?.version && sameConnection(a, b)
}

// The catalog is a short-lived list for display. It never authorizes an action.
// Adapters still check the selected mode against the actual native session.
export function catalogReader(fetch: (memberId: string) => Promise<ModelCatalog>) {
  let recent: CatalogRead[] = []
  function find(member: Member, now: number, scope: Scope) {
    const matches = scope === 'connection' ? sameConnection : sameRole
    return recent.findLast(item => now < item.expires && matches(item.member, member))
  }
  function read(member: Member, now = performance.now(), scope: Scope = 'role') {
    const hit = find(member, now, scope)
    if (hit) return hit.result
    const item: CatalogRead = { member, expires: now + 30_000, result: fetch(member.id) }
    recent = recent.filter(r => now < r.expires && r.member.id !== member.id)
    recent.push(item)
    void item.result.then(
      data => { item.catalog = data },
      () => { recent = recent.filter(r => r !== item) },
    )
    return item.result
  }
  read.peek = (member: Member, now: number, scope: Scope) => find(member, now, scope)?.catalog
  return read
}

const read = catalogReader(id => window.room.models!(id))

export function useRoleCatalog(member: Member, enabled = true, scope: Scope = 'role') {
  const [result, setResult] = useState<{ member: Member; catalog?: ModelCatalog }>()
  const current = result && sameRole(result.member, member) ? result : undefined
  const catalog = current ? current.catalog : enabled ? read.peek(member, performance.now(), scope) : undefined
  const failed = !!current && !current.catalog
  const [attempt, setAttempt] = useState(0)
  const provider = approvalProvider(member)
  useEffect(() => {
    if (!enabled) return
    let live = true
    // Avoid starting a process for a dismissed dialog or a Strict Mode probe.
    const timer = setTimeout(() => {
      if (!window.room.models)
        return setResult({ member, catalog: { models: [], approvals: staticApprovals(provider) } })
      read(member, performance.now(), scope).then(
        catalog => { if (live) setResult({ member, catalog }) },
        () => { if (live) setResult({ member }) },
      )
    }, 0)
    return () => { live = false; clearTimeout(timer) }
  }, [enabled, member.id, member.persona?.version, provider, scope, attempt])
  function retry() {
    setResult(undefined)
    setAttempt(n => n + 1)
  }
  return { catalog, failed, retry, loading: enabled && !catalog && !failed }
}
