import type { LiveSession } from '../app/ports.ts'
import type { ToolBridge } from './bridge.ts'

type Binding = { scope?: string; bridge?: ToolBridge; projectIds?: Map<string, string> }

// A busy connection is never in this collection. Expiry or eviction only
// closes an idle transport, leaving the provider's saved conversation intact.
export class LiveSessions {
  private idle = new Map<
    string,
    Binding & {
      session: LiveSession
      timer: ReturnType<typeof setTimeout>
      source: string
      expires: number
      scope: string
    }
  >()

  constructor(
    private limit = 6,
    private idleMs = 330_000,
  ) {}

  park(
    key: string,
    source: string,
    session: LiveSession,
    { scope = key, bridge, projectIds }: Binding = {},
  ) {
    this.drop(key)
    if (!session.available || this.limit < 1 || (bridge && !bridge.suspend())) {
      session.close()
      return false
    }
    while (this.idle.size >= this.limit) this.drop(this.idle.keys().next().value!)
    const timer = setTimeout(() => this.drop(key), this.idleMs)
    timer.unref()
    this.idle.set(key, {
      session,
      bridge,
      projectIds,
      source,
      timer,
      scope,
      expires: Date.now() + this.idleMs,
    })
    return true
  }

  ready(key: string) {
    const item = this.idle.get(key)
    return !!item && Date.now() < item.expires && item.session.available
  }

  take(key: string, scope = key) {
    const item = this.idle.get(key)
    if (!item) return
    if (item.scope !== scope || !this.ready(key)) {
      this.drop(key)
      return
    }
    this.idle.delete(key)
    clearTimeout(item.timer)
    return { session: item.session, bridge: item.bridge, projectIds: item.projectIds }
  }

  retain(needed: (source: string) => boolean) {
    for (const [key, item] of this.idle)
      if (!this.ready(key) || !needed(item.source)) this.drop(key)
  }

  drop(key: string) {
    const item = this.idle.get(key)
    if (!item) return
    clearTimeout(item.timer)
    this.idle.delete(key)
    item.session.close()
    void item.bridge?.close().catch(() => {})
  }
}
