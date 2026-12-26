import { constants } from 'node:fs'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { join, delimiter } from 'node:path'
import type { LeadTools } from '../app/ports.ts'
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

async function response(line: string, actions: ReturnType<typeof leadActions>) {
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
      serverInfo: { name: 'miwi', version: '0.3.0' },
    })
  if (method === 'ping') return result({})
  if (method === 'tools/list')
    return result({
      tools: actions.map(({ name, description, input }) => ({
        name,
        description,
        inputSchema: input.toJSONSchema(),
      })),
    })
  if (method !== 'tools/call') return error(-32601, 'Method not found')
  const tool = actions.find((action) => action.name === params?.name)
  if (!tool) return error(-32602, 'Unknown tool')
  try {
    const text = await tool.run(params.arguments ?? {})
    return result({ content: [{ type: 'text', text }] })
  } catch {
    return result({
      isError: true,
      content: [
        {
          type: 'text',
          text: '请求未完成，请检查输入、当前项目成员和授权范围，或请用户手动交接。',
        },
      ],
    })
  }
}

// Native MCP clients launch a separate stdio process. A turn owns a single
// loopback listener. Only its private bootstrap file contains the connection key.
export async function toolBridge(root: string, tools: LeadTools) {
  const command = await nodePath()
  if (!command) return
  const actions = leadActions(tools)
  const dir = await mkdtemp(join(root, 'tools-')).catch(() => undefined)
  if (!dir) return
  const key = randomUUID()
  const clients = new Set<Socket>()
  const server = createServer({ allowHalfOpen: true }, (client) => {
    clients.add(client)
    client.once('close', () => clients.delete(client))
    void serve(client).catch(() => client.destroy())
  })
  async function serve(client: Socket) {
    let authorized = false
    for await (const line of createInterface({ input: client, crlfDelay: Infinity })) {
      if (!authorized) {
        if (line !== key) return client.destroy()
        authorized = true
        continue
      }
      if (client.destroyed) return
      const answer = await response(line, actions)
      if (answer) client.write(answer + '\n')
    }
    client.end()
  }
  const close = async () => {
    server.close()
    for (const client of clients) client.destroy()
    await rm(dir, { recursive: true, force: true })
  }
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('无法建立本机工具连接')
    await writeFile(join(dir, 'endpoint'), address.port + '\n' + key, { mode: 0o600 })
    return { config: { command, args: [join(__dirname, 'tools.cjs'), dir] }, close }
  } catch {
    await close()
    return
  }
}
