import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { createServer as secureServer } from 'node:https'
import { randomBytes, randomInt, X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import QRCode from 'qrcode'
import { parseRequest, parseUserInputReply } from '../app/requests.ts'
import {
  projectKey,
  withoutPaths,
  type Command,
  type UserInputReply,
  type LiveEvent,
  type ExecutionStep,
  type PhoneAction,
  type PhoneState,
  type RoomUpdate,
  type Snapshot,
  type HostAction,
} from '../app/public.ts'

export function address(value: string) {
  const u = new URL(value)
  const hostname = u.hostname.replace(/^\[|\]$/g, '')
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(hostname)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback))
    throw Error('公网连接必须使用 HTTPS')
  if (u.pathname !== '/' || u.username || u.password || u.search || u.hash)
    throw Error('请只填写协议、公网 IP 和端口')
  const port = Number(u.port || value.trim().match(/:(\d+)\/?$/)?.[1] || 41782)
  if (port < 1024) throw Error('请选择 1024 到 65535 的端口')
  u.port = String(port)
  const host = loopback
    ? hostname === '::1'
      ? '::1'
      : '127.0.0.1'
    : isIP(hostname) === 6
      ? '::'
      : '0.0.0.0'
  return { origin: u.origin, port, hostname, host, secure: u.protocol === 'https:' }
}

export function phoneCommand(
  command: Command,
  roomId: string,
  shared?: Pick<ReadonlySet<string>, 'has'>,
) {
  if ('paired' in command && command.paired) return false
  if (command.type === 'chat') {
    if (command.newChatId) return false
    if (command.allowWrite) return false
    if (command.quote && shared && !shared.has(command.quote.entryId)) return false
  }
  if ('entryId' in command && shared && !shared.has(command.entryId)) return false
  return (
    'roomId' in command &&
    command.roomId === roomId &&
    !(command.type === 'chat' && command.approvals) &&
    !(command.type === 'retry' && command.confirmAccess) &&
    ['chat', 'skipEntry', 'stop', 'retry', 'resolve'].includes(command.type)
  )
}

function sharedRooms(rooms: Snapshot['rooms'], id: string, includeContacts: boolean) {
  const main = rooms.find((r) => r.id === id)
  if (!main || main.kind === 'assistant') return []
  return rooms.filter(
    (r) =>
      r.id === id || (includeContacts && r.kind === 'dm' && projectKey(r) === projectKey(main)),
  )
}
export function redact(
  state: RoomUpdate,
  roomId: string,
  includeContacts = false,
  known = state.rooms,
): RoomUpdate {
  const root = '电脑上的项目'
  const allowed = sharedRooms(known, roomId, includeContacts)
  const shared = new Set(allowed.map((r) => r.id))
  if (state.delta && !known.length) shared.add(roomId)
  const rooms = state.rooms
    .filter((r) => shared.has(r.id))
    .map(({ coordinated, projectKey, ...r }) => {
      const clean = (value: string) => withoutPaths(value, r.project?.root, 'phone')
      return {
        ...r,
        name: clean(r.name),
        title: r.title && clean(r.title),
        projectKey: roomId,
        project: r.project && {
          ...r.project,
          root,
          displayName: r.project.displayName && clean(r.project.displayName),
        },
        note: r.note && { ...r.note, locked: clean(r.note.locked), body: clean(r.note.body) },
      }
    })
  const entries = state.entries
    .filter((e) => shared.has(e.roomId))
    .map(({ approvals, ...e }) => {
      const base = e.project?.root ?? allowed.find((r) => r.id === e.roomId)?.project?.root
      const clean = (value: string) => withoutPaths(value, base, 'phone')
      const text = clean(e.text)
      return {
        ...e,
        text,
        result: clean(e.result),
        inputs: e.inputs?.map(({ question, answer }) => ({
          question: clean(question), answer: clean(answer),
        })),
        error: clean(e.error),
        mentions: text === e.text ? e.mentions : undefined,
        quote: e.quote && { ...e.quote, text: clean(e.quote.text) },
        recovery: e.recovery && clean(e.recovery),
        project: e.project && { ...e.project, root },
      }
    })
  const result = { revision: state.revision, rooms, entries, delta: state.delta }
  if (!('members' in state)) return result
  const members = state.members.map(
    ({ id, name, description, canWrite, model, driver, archived, persona }) => ({
      id,
      name,
      description,
      canWrite,
      model,
      driver,
      archived,
      ...(persona && {
        persona: { originalName: persona.originalName, version: persona.version, instructions: '' },
      }),
    }),
  )
  return { ...result, members, readOnlyDrivers: state.readOnlyDrivers }
}

function phoneStep(step: ExecutionStep) {
  if (!step.sources && step.matches === undefined) return step
  const { sources, matches, ...visible } = step
  return visible
}

export function phoneLive(event: LiveEvent, root?: string): LiveEvent {
  const clean = (value: string) => withoutPaths(value, root, 'phone')
  if (event.type === 'text') return { ...event, delta: clean(event.delta) }
  if (event.type === 'userInput') {
    const { prompt } = event
    return { ...event, prompt: {
      ...prompt,
      message: prompt.message && clean(prompt.message),
      questions: prompt.questions.map((q, index) => ({
        ...q, id: String(index), question: clean(q.question), header: q.header && clean(q.header),
        options: q.options?.map(({ label, description }, i) => ({
          label: label === clean(label) ? label : (i + 1) + '. ' + clean(label),
          description: description && clean(description),
        })),
      })),
    } }
  }
  if (event.type === 'permission') return { ...event, description: clean(event.description) }
  if (event.type === 'activity') return { ...event, label: clean(event.label) }
  if (event.type === 'step') return { ...event, step: phoneStep(event.step) }
  if (event.type === 'resume')
    return {
      ...event,
      text: clean(event.text),
      activity: event.activity && clean(event.activity),
      steps: event.steps.map(phoneStep),
    }
  return event
}

type InputEvent = Extract<LiveEvent, { type: 'userInput' }>
type PhoneEntry = {
  roomId: string
  paired?: 'main' | 'all'
  input?: { original: InputEvent; visible: InputEvent }
}

export function phoneReply({ original, visible }: NonNullable<PhoneEntry['input']>, reply: UserInputReply): UserInputReply {
  if (reply.kind !== 'answers') return reply
  const answers = Object.entries(reply.answers).map(([id, values]) => {
    const index = visible.prompt.questions.findIndex(q => q.id === id)
    const question = original.prompt.questions[index]
    if (!question) throw Error('问题已更新，请重新答复')
    const options = visible.prompt.questions[index]!.options
    return [question.id, values.map(value => {
      const i = options?.findIndex(o => o.label === value)
      return i == null || i < 0 ? value : question.options![i]!.label
    })]
  })
  return { kind: 'answers', answers: Object.fromEntries(answers) }
}

type Api = (action: HostAction) => Promise<unknown>
const token = () => randomBytes(32).toString('hex')
const types: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
}

async function input(req: IncomingMessage) {
  let data = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    data += part
    if (data.length > 500000) throw Error('请求太长')
  }
  return JSON.parse(data)
}

// A single desktop-approved device. The QR contains an expiring invitation, not a session.
export class PhoneServer {
  private server?: Server
  private info: PhoneState = { active: false }
  private invitation = ''
  private cookie = ''
  private events?: ServerResponse
  private heartbeat?: NodeJS.Timeout
  private rooms: Snapshot['rooms'] = []
  private entries = new Map<string, PhoneEntry>()
  private opening?: AbortController
  private readonly dir: string
  private readonly invoke: Api
  private readonly changed: (state: PhoneState) => void

  constructor(dir: string, invoke: Api, changed: (state: PhoneState) => void) {
    this.dir = dir
    this.invoke = invoke
    this.changed = changed
  }

  private send(type: string, data: unknown) {
    this.events?.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n')
  }
  update(state: RoomUpdate) {
    if (
      this.info.active &&
      (state.removedRooms?.includes(this.info.roomId!) ||
        (!state.delta && 'members' in state && !state.rooms.some((r) => r.id === this.info.roomId)))
    ) {
      this.stop()
      return
    }
    if (!this.info.connected || !this.events) return
    const before = this.rooms
    const rows = state.delta
      ? [
          ...before.filter(
            (r) => !state.removedRooms?.includes(r.id) && !state.rooms.some((n) => n.id === r.id),
          ),
          ...state.rooms,
        ]
      : state.rooms
    this.rooms = sharedRooms(rows, this.info.roomId!, !!this.info.includeContacts)
    const view = redact(state, this.info.roomId!, this.info.includeContacts, this.rooms)
    const removed = before.filter((r) => !this.rooms.some((n) => n.id === r.id))
    if (removed.length) {
      view.removedRooms = removed.map((r) => r.id)
      for (const [id, target] of this.entries)
        if (view.removedRooms.includes(target.roomId)) this.entries.delete(id)
    }
    if (!state.delta) this.entries.clear()
    const deleted = state.removedEntries?.filter((id) => this.entries.delete(id))
    if (deleted?.length) view.removedEntries = deleted
    for (const row of view.entries) this.entries.set(row.id, {
      roomId: row.roomId, paired: row.paired,
      input: row.status === 'running' ? this.entries.get(row.id)?.input : undefined,
    })
    if (
      view.rooms.length ||
      view.entries.length ||
      view.removedEntries ||
      view.removedRooms ||
      'members' in view
    )
      this.send('room', view)
  }
  live(event: LiveEvent) {
    const row = this.entries.get(event.entryId)
    if (!row) return
    if (event.type === 'userInput' && row.paired !== (this.info.includeContacts ? 'all' : 'main')) return
    const visible = phoneLive(event, this.rooms.find((r) => r.id === row.roomId)?.project?.root)
    if (event.type === 'userInput' && visible.type === 'userInput') row.input = { original: event, visible }
    if (event.type === 'inputClosed' && row.input?.original.requestId === event.requestId) row.input = undefined
    this.send('live', visible)
  }
  stop() {
    this.opening?.abort()
    clearInterval(this.heartbeat)
    this.send('closed', {})
    this.events?.end()
    this.events = undefined
    this.server?.close()
    this.server?.closeAllConnections()
    this.server = undefined
    this.cookie = this.invitation = ''
    this.entries.clear()
    this.rooms = []
    this.info = { active: false }
    this.changed(this.info)
  }
  async control(action: PhoneAction) {
    if (action.type === 'stop' || action.type === 'deny') this.stop()
    if (action.type === 'allow' && this.info.pending) {
      if (Date.now() > this.info.expiresAt!) {
        this.stop()
        throw Error('邀请已过期，请重新开启')
      }
      this.info = {
        active: true,
        roomId: this.info.roomId,
        connected: true,
        includeContacts: action.includeContacts === true,
      }
      this.changed(this.info)
    }
    if (action.type === 'start') {
      if (this.server || this.opening) throw Error('请先关闭已有连接')
      this.opening = new AbortController()
      try {
        await this.start(action, this.opening.signal)
      } finally {
        this.opening = undefined
      }
    }
    return this.info
  }

  private async start(action: Extract<PhoneAction, { type: 'start' }>, signal: AbortSignal) {
    const target = address(action.origin)
    const { origin, port, host, hostname, secure } = target
    const state = (await this.invoke({ type: 'snapshot' })) as Snapshot
    signal.throwIfAborted()
    if (state.rooms.some((r) => r.id === action.roomId && r.kind === 'assistant'))
      throw Error('手机暂不支持跨项目助理，请先选择一个项目聊天')
    if (!state.rooms.some((r) => r.id === action.roomId)) throw Error('项目不存在')
    const handler = (req: IncomingMessage, res: ServerResponse) => {
      this.handle(req, res, origin, secure).catch((e) => {
        if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: e instanceof Error ? e.message : '请求失败' }))
      })
    }
    let server: Server
    if (secure) {
      if (!action.certFile || !action.keyFile) throw Error('请选择对应公网地址的证书链和私钥文件')
      const cert = await readFile(action.certFile)
      const x509 = new X509Certificate(cert)
      if (!(isIP(hostname) ? x509.checkIP(hostname) : x509.checkHost(hostname)))
        throw Error('证书与当前地址不匹配')
      if (Date.parse(x509.validTo) < Date.now() || Date.parse(x509.validFrom) > Date.now())
        throw Error('证书不在有效期内')
      server = secureServer(
        { cert, key: await readFile(action.keyFile), minVersion: 'TLSv1.2' },
        handler,
      )
    } else server = createServer(handler)
    const invite = token()
    const url = origin + '/#' + invite
    const qr = await QRCode.toDataURL(url, { width: 260, margin: 2 })
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    if (signal.aborted) {
      server.close()
      return
    }
    this.server = server
    this.invitation = invite
    this.info = { active: true, roomId: action.roomId, url, qr, expiresAt: Date.now() + 300000 }
    this.heartbeat = setInterval(() => {
      if (!this.info.connected && Date.now() > this.info.expiresAt!) this.stop()
      else this.events?.write(': keepalive\n\n')
    }, 15000)
    this.changed(this.info)
  }

  private async handle(req: IncomingMessage, res: ServerResponse, origin: string, secure: boolean) {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    )
    const route = req.url!
    const reject = () => {
      res.writeHead(403)
      res.end()
    }
    if (req.headers.host !== new URL(origin).host) return reject()
    if (req.method === 'GET' && !route.startsWith('/api/')) {
      const asset = route === '/' ? 'mobile.html' : route.slice(1)
      if (
        !/^(?:assets\/[-.\w]+\.(?:css|js)|mobile\.html|app\.webmanifest|icon-(?:192|512)\.png|sw\.js)$/.test(
          asset,
        )
      ) {
        res.writeHead(404)
        res.end()
        return
      }
      const body = await readFile(join(this.dir, asset))
      res.setHeader('Content-Type', types[extname(asset)]!)
      res.end(body)
      return
    }
    if (
      req.method === 'POST' &&
      (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
    )
      return reject()
    const reply = (value: unknown) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(value))
    }
    if (req.method === 'POST' && route === '/api/pair') {
      const { invite } = await input(req)
      if (!this.invitation || invite !== this.invitation || Date.now() > this.info.expiresAt!)
        return reject()
      this.invitation = ''
      this.cookie = token()
      this.info = {
        ...this.info,
        pending: String(randomInt(100000, 1000000)),
        url: undefined,
        qr: undefined,
      }
      this.changed(this.info)
      res.setHeader(
        'Set-Cookie',
        'wim=' + this.cookie + '; Path=/; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : ''),
      )
      return reply({ pending: this.info.pending })
    }
    const cookie = this.cookie
    if (!cookie || !req.headers.cookie?.split(/; */).includes('wim=' + cookie)) return reject()
    if (req.method === 'GET' && route === '/api/status')
      return reply({
        pending: this.info.pending,
        connected: this.info.connected,
        includeContacts: this.info.includeContacts,
      })
    if (!this.info.connected) return reject()
    if (req.method === 'GET' && route === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
      res.flushHeaders()
      this.send('replaced', {})
      this.events?.end()
      this.events = res
      res.on('close', () => {
        if (this.events === res) this.events = undefined
      })
      const snapshot = (await this.invoke({ type: 'snapshot' })) as Snapshot
      if (this.events !== res) return
      this.update(snapshot)
      await this.invoke({ type: 'replay' })
      return
    }
    if (req.method !== 'POST') return reject()
    if (route === '/api/disconnect') {
      reply({ ok: true })
      this.stop()
      return
    }
    const paired = () => this.info.connected && this.cookie === cookie
    if (route === '/api/dispatch') {
      const request = parseRequest(await input(req))
      const cmd = request.command
      if (!paired() || !('roomId' in cmd) || !this.rooms.some((r) => r.id === cmd.roomId))
        return reject()
      if (!phoneCommand(cmd, cmd.roomId, this.entries)) return reject()
      if ('entryId' in cmd && this.entries.get(cmd.entryId)?.roomId !== cmd.roomId) return reject()
      if (request.command.type === 'chat' || request.command.type === 'retry')
        request.command.paired = this.info.includeContacts ? 'all' : 'main'
      await this.invoke({ type: 'dispatch', request })
      return reply({ ok: true })
    }
    if (route === '/api/steps') {
      const { entryId } = await input(req)
      if (!paired() || !this.entries.has(entryId)) return reject()
      const steps = (await this.invoke({ type: 'steps', entryId })) as ExecutionStep[]
      return reply(steps.map(phoneStep))
    }
    if (route === '/api/respond') {
      const { entryId, reply: raw, requestId } = await input(req)
      const current = this.entries.get(entryId)?.input
      if (!paired() || !current || current.original.requestId !== requestId) return reject()
      await this.invoke({
        type: 'respond', entryId, requestId, reply: phoneReply(current, parseUserInputReply(raw)),
        paired: this.info.includeContacts ? 'all' : 'main',
      })
      return reply({ ok: true })
    }
    if (route === '/api/answer') {
      const { entryId, allow, requestId } = await input(req)
      if (!paired() || !this.entries.has(entryId) || typeof allow !== 'boolean') return reject()
      await this.invoke({ type: 'answer', entryId, allow, requestId })
      return reply({ ok: true })
    }
    reject()
  }
}
