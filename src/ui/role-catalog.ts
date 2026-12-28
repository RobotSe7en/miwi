import { useEffect, useState } from 'react'
import { approvalProvider, staticApprovals, type Member, type ModelCatalog } from '../app/public'

// The catalog is a short-lived list for display. It never authorizes an action.
// Adapters still check the selected mode against the actual native session.
export function catalogReader(fetch: (memberId: string) => Promise<ModelCatalog>) {
  const recent = new Map<string, { version: number; expires: number; result: Promise<ModelCatalog> }>()
  return (member: Member, now = performance.now()) => {
    const version = member.persona?.version ?? 0
    const hit = recent.get(member.id)
    if (hit && hit.version === version && now < hit.expires) return hit.result
    const result = fetch(member.id)
    recent.set(member.id, { version, expires: now + 30_000, result })
    void result.catch(() => {
      if (recent.get(member.id)?.result === result) recent.delete(member.id)
    })
    return result
  }
}

const read = catalogReader(id => window.room.models!(id))

export function useRoleCatalog(member: Member, enabled = true) {
  const [catalog, setCatalog] = useState<ModelCatalog>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const provider = approvalProvider(member)
  useEffect(() => {
    if (!enabled) return
    let live = true
    // Avoid starting a process for a dismissed dialog or a Strict Mode probe.
    const timer = setTimeout(() => {
      if (!window.room.models) return setCatalog({ models: [], approvals: staticApprovals(provider) })
      read(member).then(
        data => { if (live) setCatalog(data) },
        () => { if (live) setFailed(true) },
      )
    }, 0)
    return () => { live = false; clearTimeout(timer) }
  }, [enabled, member.id, member.persona?.version, provider, attempt])
  function retry() {
    setFailed(false)
    setAttempt(n => n + 1)
  }
  return { catalog, failed, retry, loading: enabled && !catalog && !failed }
}
