import { constants } from 'node:fs'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { join, delimiter } from 'node:path'
import type { CollaborationTools, ProjectChats, GroupResources } from '../app/ports.ts'
import { isChatRead } from '../app/public.ts'
import { leadActions } from '../harnesses/shared/lead-tools.ts'

async function nodePath() {
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    if (!dir.startsWith('/')) continue
    const path = join(dir, 'node')
    try {
      await access(path, constants.X_OK)
      return path
    } catch {
      continue
    }
  }
}

async function response(line: string, actions?: ReturnType<typeof leadActions>) {
  let frame
  try {
    frame = JSON.parse(line)
  } catch {
    return JSON.stringify({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    })
  }
  if (frame?.id == null) return ''
  const { id, method, params } = frame
  const result = (value: unknown) => JSON.stringify({ jsonrpc: '2.0', id, result: value })
  const error = (code: number, message: string) =>
    JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })
  if (method === 'initialize')
    return result({
      protocolVersion: params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'wim', version: '0.3.0' },
    })
  if (method === 'ping') return result({})
  if (method === 'tools/list')
    return result({
      tools: (actions ?? []).map(({ name, description, input }) => ({
        name,
        description,
        inputSchema: input.toJSONSchema(),
        ...((isChatRead(name) ||
          [
            'read_peer_messages',
            'read_task',
            'read_delivery',
            'read_message',
            'read_board',
            'read_plan',
            'read_session',
            'read_execution',
            'search_discussion',
          ].includes(name)) && {
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        }),
      })),
    })
  if (method !== 'tools/call') return error(-32601, 'Method not found')
  if (!actions) return result({ isError: true, content: [{ type: 'text', text: '本轮已结束' }] })
  const tool = actions.find((action) => action.name === params?.name)
  if (!tool) return error(-32602, 'Unknown tool')
  try {
    const text = await tool.run(params.arguments ?? {})
    return result({ content: [{ type: 'text', text }] })
  } catch (cause) {
    return result({
      isError: true,
      content: [
        {
          type: 'text',
          text: tool.failure(cause),
        },
      ],
    })
  }
}

// Native clients can cache the list of tools including their input enums.
// Keep only the definition and discard every handler while the client is idle.
function definition(tools?: CollaborationTools, resources?: GroupResources) {
  if (resources?.chair) return { kind: 'host', roster: '', ids: [] }
  if (!tools) return { kind: 'none', roster: '', ids: [] }
  if ('delegate' in tools)
    return {
      kind: tools.sendProject ? 'assistant' : 'lead',
      roster: tools.roster,
      ids: tools.projectIds ?? [],
    }
  if ('mention' in tools && !tools.followupFrom && !tools.explore)
    return { kind: 'group', roster: tools.roster, ids: tools.memberIds }
}

// At the end of a turn seal the listener and remove the bootstrap file.
// Only an already authenticated stdio client may survive to the next turn.
export async function toolBridge(
  root: string,
  tools?: CollaborationTools,
  chats?: ProjectChats,
  resources?: GroupResources,
) {
  const command = await nodePath()
  if (!command) return
  let actions: ReturnType<typeof leadActions> | undefined = leadActions(tools, chats, resources)
  const stable = definition(tools, resources)
  const scope = chats?.scope
  const groupScope = resources?.scope
  const dir = await mkdtemp(join(root, 'tools-')).catch(() => undefined)
  if (!dir) return
  const key = randomUUID()
  const clients = new Set<Socket>()
  let connected: Socket | undefined
  let busy = 0
  let sealed: Promise<void> | undefined
  const server = createServer({ allowHalfOpen: true }, (client) => {
    if (sealed) return client.destroy()
    clients.add(client)
    client.once('close', () => {
      clients.delete(client)
      if (connected === client) connected = undefined
    })
    void serve(client).catch(() => client.destroy())
  })
  async function serve(client: Socket) {
    let authorized = false
    for await (const line of createInterface({ input: client, crlfDelay: Infinity })) {
      if (!authorized) {
        if (line !== key) return client.destroy()
        authorized = true
        connected = client
        continue
      }
      if (client.destroyed) return
      busy++
      try {
        const answer = await response(line, actions)
        if (answer) client.write(answer + '\n')
      } finally {
        busy--
      }
    }
    client.end()
  }
  function seal() {
    if (sealed) return sealed
    server.close()
    return (sealed = rm(dir!, { recursive: true, force: true }))
  }
  const ready = () => clients.size === 1 && !busy && !!connected?.readable && connected.writable
  const suspend = () => {
    if (!actions || !stable || !ready()) return false
    actions = undefined
    connected!.unref()
    void seal().catch(() => connected?.destroy())
    return true
  }
  const attach = (next?: CollaborationTools, history?: ProjectChats, records?: GroupResources) => {
    const fresh = definition(next, records)
    if (
      !sealed ||
      actions ||
      !ready() ||
      !stable ||
      !fresh ||
      scope !== history?.scope ||
      groupScope !== records?.scope ||
      stable.kind !== fresh.kind ||
      stable.roster !== fresh.roster ||
      stable.ids.length !== fresh.ids.length ||
      stable.ids.some((id, i) => id !== fresh.ids[i])
    )
      return false
    actions = leadActions(next, history, records)
    connected!.ref()
    return true
  }
  const close = async () => {
    actions = undefined
    for (const client of clients) client.destroy()
    await seal()
  }
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('无法建立本机工具连接')
    await writeFile(join(dir, 'endpoint'), address.port + '\n' + key, { mode: 0o600 })
    return {
      config: { command, args: [join(__dirname, 'tools.cjs'), dir] },
      suspend,
      attach,
      close,
    }
  } catch {
    await close()
    return
  }
}

export type ToolBridge = NonNullable<Awaited<ReturnType<typeof toolBridge>>>
