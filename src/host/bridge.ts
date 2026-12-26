import { constants, watch } from 'node:fs'
import { access, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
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
    return JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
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
        { type: 'text', text: '请求未完成，请检查输入、当前项目成员和授权范围，或请用户手动交接。' },
      ],
    })
  }
}

// One private directory per turn. No listener on a network port and no polling.
export async function toolBridge(root: string, tools: LeadTools) {
  const command = await nodePath()
  if (!command) return
  const actions = leadActions(tools)
  const dir = await mkdtemp(join(root, 'tools-')).catch(() => undefined)
  if (!dir) return
  let closed = false
  async function receive(path: string) {
    // Atomically claim the request so duplicate filesystem events are harmless.
    await rename(path + '.request', path)
    const line = await readFile(path, 'utf8')
    await unlink(path)
    if (closed) return
    const answer = await response(line, actions)
    if (closed) return
    await writeFile(path, answer)
    await rename(path, path + '.reply')
  }
  try {
    const changes = watch(dir, (_, name) => {
      if (name && /^[a-f0-9-]+\.request$/.test(name))
        void receive(join(dir, name.slice(0, -8))).catch(() => {})
    })
    const close = async () => {
      closed = true
      changes.close()
      await rm(dir, { recursive: true, force: true })
    }
    changes.on('error', () => void close())
    return { config: { command, args: [join(__dirname, 'tools.cjs'), dir] }, close }
  } catch {
    await rm(dir, { recursive: true, force: true })
    return
  }
}
