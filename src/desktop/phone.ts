import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { createServer as secureServer } from 'node:https'
import { randomBytes, randomInt, X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import QRCode from 'qrcode'
import { parseRequest } from '../app/requests.ts'
import {
  contactMemberId,
  withoutPaths,
  type Command,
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

export function phoneCommand(command: Command, roomId: string, includeContacts = false, shared?: ReadonlySet<string>) {
  if (command.type === 'chat') {
    if (command.newChatId) return false
    if (command.contact && !includeContacts) return false
    if (command.quote && shared && !shared.has(command.quote.entryId)) return false
  }
  if ('entryId' in command && shared && !shared.has(command.entryId)) return false
  return (
    'roomId' in command &&
    command.roomId === roomId &&
    !(command.type === 'chat' && command.approvals) &&
    !(command.type === 'retry' && command.confirmAccess) &&
    ['chat', 'skipOpinion', 'stop', 'retry', 'resolve', 'answerHelp','answerTask'].includes(command.type)
  )
}

export function redact(state: RoomUpdate, roomId: string, includeContacts = false): RoomUpdate {
  // A pairing contains one room. Its opaque worktree ID must survive entry-only updates.
  const root = '电脑上的项目'
  const projectRoot = state.rooms.find(r => r.id === roomId)?.project?.root
  const assistant = state.rooms.some(r=>r.id===roomId && r.kind==='coordinator')
  const rooms = state.rooms
    .filter(r => r.id === roomId && !r.kind)
    .map(({ coordinated, contactTitles, ...r }) => {
      const clean=(value:string)=>withoutPaths(value,r.project?.root,'phone')
      return {...r,project:r.project && {...r.project,root},
        ...(includeContacts && contactTitles && {contactTitles:Object.fromEntries(
          Object.entries(contactTitles).map(([id,title])=>[id,clean(title)]))}),
        board:r.chat?.participants && r.board ? {...r.board,goal:clean(r.board.goal),items:r.board.items.map(i=>({...i,text:clean(i.text)}))}:undefined,
        publication:r.chat?.participants && r.publication ? {...r.publication,title:clean(r.publication.title),body:clean(r.publication.body)}:undefined,
      }
    })
  const entries = state.entries
    .filter(e => !assistant && e.roomId === roomId && (includeContacts || !contactMemberId(e)))
    .map(({ relay, ...e }) => {
      const base = e.project?.root ?? relay?.targetRoot ?? projectRoot
      const clean = (value: string) => withoutPaths(value, base, 'phone')
      const c = e.cooperation
      const text = clean(e.text)
      return {
        ...e,
        text, result: clean(e.result), error: clean(e.error),
        plan: undefined,
        task:e.task && {...e.task,
          waitingPeer:e.task.waitingPeer && {...e.task.waitingPeer,title:clean(e.task.waitingPeer.title)},
          replyFor:e.task.replyFor && {...e.task.replyFor,title:clean(e.task.replyFor.title)},
          peerAnswer:e.task.peerAnswer && {...e.task.peerAnswer,text:e.task.peerAnswer.text && clean(e.task.peerAnswer.text)},
          title:clean(e.task.title),instruction:clean(e.task.instruction),
          progress:e.task.progress && clean(e.task.progress),help:e.task.help && clean(e.task.help),answer:e.task.answer && clean(e.task.answer),
          workspace:e.task.workspace && {...e.task.workspace,description:e.task.workspace.description && clean(e.task.workspace.description)},
          delivery:e.task.delivery && {...e.task.delivery,summary:clean(e.task.delivery.summary),notes:e.task.delivery.notes && clean(e.task.delivery.notes)}},

        post: e.post && {
          ...e.post,
          approvals: undefined,
          mentions: text === e.text ? e.post.mentions : undefined,
          quote: e.post.quote && { ...e.post.quote, text:clean(e.post.quote.text) },
        },
        recovery: e.recovery && clean(e.recovery),
        cooperation: c && {
          ...c, progress: c.progress && clean(c.progress),
          answer: c.answer && clean(c.answer), question: c.question && clean(c.question)
        },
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

export function phoneLive(event: LiveEvent): LiveEvent {
  if (event.type === 'step') return { ...event, step: phoneStep(event.step) }
  if (event.type === 'resume') return { ...event, steps: event.steps.map(phoneStep) }
  return event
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
  private entries = new Set<string>()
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
    const view = redact(state, this.info.roomId!, this.info.includeContacts)
    const deleted = state.removedEntries?.filter(id => this.entries.delete(id))
    if (deleted?.length) view.removedEntries = deleted
    for (const row of view.entries) this.entries.add(row.id)
    if (view.rooms.length || view.entries.length || view.removedEntries || 'members' in view) this.send('room', view)
  }
  live(event: LiveEvent) {
    if (!this.entries.has(event.entryId)) return
    this.send('live', phoneLive(event))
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
      this.info = { active: true, roomId: this.info.roomId, connected: true, includeContacts: action.includeContacts === true }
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
    if (state.rooms.some(r => r.id === action.roomId && r.kind === 'coordinator')) throw Error('手机暂不支持跨项目助理，请先选择一个项目聊天')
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
    const roomId = this.info.roomId!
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
      return reply({ pending: this.info.pending, connected: this.info.connected, includeContacts: this.info.includeContacts })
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
      if (!paired() || !phoneCommand(request.command, roomId, this.info.includeContacts, this.entries)) return reject()
      if (request.command.type === 'chat' || request.command.type === 'retry') request.command.paired = true
      await this.invoke({ type: 'dispatch', request })
      return reply({ ok: true })
    }
    if (route === '/api/steps') {
      const { entryId } = await input(req)
      if (!paired() || !this.entries.has(entryId)) return reject()
      const steps = await this.invoke({ type: 'steps', entryId }) as ExecutionStep[]
      return reply(steps.map(phoneStep))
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
