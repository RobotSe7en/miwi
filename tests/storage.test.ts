import { askUser, settleAndWake } from '../src/core/orchestration.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { testRoom } from '../fixtures/agents.ts'
import { apply } from '../src/app/commands.ts'
import { initialSnapshot } from '../src/app/ports.ts'
import type { Command, Entry, Snapshot } from '../src/app/public.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

let directory: string
let path: string
const stores: SQLiteStore[] = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'wim-'))
  path = join(directory, 'room.sqlite')
})

function open() {
  const store = new SQLiteStore(path)
  stores.push(store)
  return store
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  rmSync(directory, { recursive: true, force: true })
})

function tick(state: Snapshot): Snapshot {
  return { ...state, revision: state.revision + 1 }
}

test('重启后保留消息顺序、成员和回执，重复请求返回最新快照', () => {
  const store = open()
  expect(store.load()).toEqual(initialSnapshot())
  const entry: Entry = {sessionKey:'test',depth:0,authoritySeq:0,readOnly:false,
    id: 'a',
    roomId: 'coordinator',
    memberId: 'coder',
    text: '导出 CSV',
    status: 'queued',
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    result: '',
    error: '',
  }
  store.transact('queued', (state) => ({
    ...tick(state),
    members: testRoom().members,
    entries: [entry, { ...entry, id: 'b', parentId: 'a' }],
  }))
  const latest = store.transact('update', (state) => ({
    ...tick(state),
    rooms: state.rooms.map((room) => ({ ...room, leadId: 'coder' })),
    entries: state.entries.map((row) => (row.id === 'a' ? { ...row, status: 'running' } : row)),
  }))
  store.close()
  const restarted = open()
  const duplicate = vi.fn(tick)
  expect(restarted.transact('queued', duplicate)).toEqual(latest)
  expect(duplicate).not.toHaveBeenCalled()
})

test('会话详情只保存已确认的续接和用量，不保存原生会话编号。删除聊天同时清理',()=>{
  const store=open()
  const metrics={continuation:'restored' as const,usage:{scope:'last' as const,input:5400,cached:4200}}
  const row:Entry={sessionKey:'test',depth:0,authoritySeq:0,readOnly:false,id:'last',roomId:'home',memberId:'coder',text:'继续',result:'收到',error:'',
    status:'done',version:3,createdAt:1,updatedAt:2,...metrics}
  store.transact('write',s=>({...testRoom(),rooms:[...s.rooms,...testRoom().rooms],entries:[row],revision:s.revision+1}))
  store.close()
  const second=open()
  expect(second.load().entries[0]!).toMatchObject(metrics)
  second.transact('remove',s=>({...tick(s),rooms:s.rooms.slice(0,1),entries:[]}))
  const db=new DatabaseSync(path,{readOnly:true})
  try{expect(db.prepare('SELECT * FROM entries').all()).toEqual([])}finally{db.close()}
})

test('事务抛错后不留回执，同一请求可重新提交', () => {
  const store = open()
  expect(() =>
    store.transact('one', () => {
      throw new Error('拒绝派发')
    }),
  ).toThrow('拒绝派发')
  expect(store.transact('one', tick).revision).toBe(1)
})

test('两个实例争用同一请求时只执行一次，其他连接的缓存按版本更新', () => {
  const first = open()
  const second = open()
  const duplicate = vi.fn(tick)
  const latest = first.transact('write', (current) => {
    expect(second.load()).toEqual(current)
    expect(() => second.transact('write', duplicate)).toThrow(/locked/)
    return tick(current)
  })
  expect(second.transact('write', duplicate)).toEqual(latest)
  expect(duplicate).not.toHaveBeenCalled()
})

test('拒绝比本程序更新的数据库', () => {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA user_version = 999')
  db.close()
  expect(open).toThrow(/版本/)
})

test('删除早期项目时不重写其他项目的历史消息', () => {
  const store = open()
  const base = initialSnapshot()
  const rooms = [...base.rooms, { ...base.rooms[0]!, id: 'kept' }]
  const entries: Entry[] = rooms.map((r) => ({sessionKey:'test',depth:0,authoritySeq:0,readOnly:false,
    id: r.id,
    roomId: r.id,
    memberId: 'planner',
    status: 'done',
    version: 1,
    createdAt: 0,
    updatedAt: 0,
    text: '历史',
    result: '完成',
    error: '',
  }))
  store.transact('seed', (state) => ({
    ...tick(state),
    members: testRoom().members,
    rooms,
    entries,
  }))
  const watch = new DatabaseSync(path)
  try {
    watch.exec(`CREATE TRIGGER catch_rewrites BEFORE INSERT ON entries WHEN NEW.roomId = 'kept'
        BEGIN SELECT RAISE(ABORT,'unexpected rewrite'); END;`)
    store.transact('remove', (state) => ({
      ...tick(state),
      rooms: rooms.slice(1),
      entries: entries.slice(1),
    }))
    expect(watch.prepare('SELECT roomId FROM entries').all()).toEqual([{ roomId: 'kept' }])
  } finally {
    watch.close()
  }
})

test('小维范围交接正文只存一次，重启前后按原命令和原文去重，非法交接回滚', () => {
  let store = open()
  const roomId = 'coordinator'
  function send(id: string, command: Command) {
    return store.transact(id, state => tick(apply(state, command, id, 1)), command)
  }
  for (const name of ['one', 'two'])
    send(name, { type: 'addMember', name, driver: 'local', model: 'offline', canWrite: false })
  send('project', { type: 'createRoom', name: '项目' })
  const setup = { type: 'setScope' as const, roomId, leadId: 'one', projects: ['project'] }
  send('plain', setup)
  const handoverText = '交接正文'.repeat(1000)
  const change = { ...setup, leadId: 'two', name: '小北' }
  const handover = { ...change, handoverText }
  const invalid = { ...handover, projects: ['missing'] }
  expect(() => send('handover', invalid)).toThrow('请选择有效项目')
  expect(store.received('handover', invalid)).toBe(false)
  const saved = send('handover', handover)
  function verify() {
    expect(store.load().rooms[0]?.name).toBe(change.name)
    expect(store.received('handover', handover)).toBe(true)
    expect(send('handover', handover).revision).toBe(saved.revision)
    expect(store.load().entries.map(e => e.text)).toEqual([handoverText])
    for (const other of [change,{...handover,handoverText:'其他正文'},
      { ...handover, projects: [] }, { ...handover, leadId: 'one' }]) {
      expect(() => store.received('handover', other)).toThrow('此请求编号对应的内容不同')
      expect(() => send('handover', other)).toThrow('此请求编号对应的内容不同')
    }
    expect(() => send('plain', { ...setup, handoverText })).toThrow('此请求编号对应的内容不同')
  }
  verify()
  store.close()
  store = open()
  verify()
  const disk = new DatabaseSync(path, { readOnly: true })
  try {
    const receipt = disk.prepare("SELECT operation FROM receipts WHERE id='handover'").get()!
    expect(String(receipt.operation)).not.toContain('交接正文')
    expect(JSON.parse(String(receipt.operation))).toEqual({ ...change, handover: true })
    expect(disk.prepare('SELECT text FROM entries').all()).toEqual([{ text: handoverText }])
  } finally { disk.close() }
})

test('无版本标记但已有用户表时拒绝打开，保留原数据和结构', () => {
  const db = new DatabaseSync(path)
  try {
    db.exec("CREATE TABLE notes(body TEXT); INSERT INTO notes VALUES('原文')")
    expect(open).toThrow(/格式/)
    expect(db.prepare('SELECT body FROM notes').get()?.body).toBe('原文')
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([{name:'notes'}])
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(0)
  } finally { db.close() }
})

test('只更改跨项目称呼并重新打开数据库，不写入空的范围或权限记录', () => {
  let store = open()
  const rename: Command = {type:'setScope',roomId:'coordinator',projects:[],name:'清风'}
  store.transact('rename',state=>tick(apply(state,rename,'rename',1)),rename)
  store.close()
  store = open()
  expect(store.load().rooms).toEqual([{...initialSnapshot().rooms[0],name:rename.name}])
})

test('两个助理共用角色与项目，重启和移除一个助理不会重置另一个会话', () => {
  let store = open()
  function send(id: string, command: Command) {
    return store.transact(id, state => tick(apply(state, command, id, 1)), command)
  }
  send('author', { type: 'addMember', name: '架构师', driver: 'local', model: 'offline', canWrite: false })
  send('app', { type: 'createRoom', name: '同一项目' })
  const shared = {leadId:'author', projects:['app']}
  send('first', {type:'setScope', roomId:'coordinator',...shared})
  const create:Command={type:'createCoordinator',name:'小北',...shared}
  send('second',create)
  send('public',{type:'chat',roomId:'coordinator',memberId:'author',text:'hi'});store.transact('finish',s=>({...tick(s),entries:s.entries.map(e=>({...e,status:'done'}))}));store.remember(store.load().entries[0]!.sessionKey,'one')
  store.remember('second_author_public','two')
  store.close()
  store = open()
  expect(send('second',create).rooms.map(r=>r.name)).toEqual(['小维','同一项目','小北'])
  expect(store.load().rooms.filter(r=>r.kind==='assistant').map(r=>r.coordinated)).toEqual([['app'],['app']])
  send('delete',{type:'deleteCoordinator',roomId:'coordinator',name:'小维'})
  store.close()
  store = open()
  expect(store.load().rooms.map(r=>r.name)).toEqual(['同一项目','小北'])
  expect(store.load().rooms[1]).toMatchObject({kind:'assistant',coordinated:['app'],leadId:'author'})
  expect(store.session('coordinator_author_public')).toBeUndefined()
  expect(store.session('second_author_public')).toBe('two')
})

test('删除唯一助理后重启保持空工作区，可从设置新建首个助理', () => {
  let store = open()
  function send(id: string, command: Command) {
    return store.transact(id, state => tick(apply(state, command, id, 1)), command)
  }
  send('remove',{type:'deleteCoordinator',roomId:'coordinator',name:'小维'})
  store.close()
  store = open()
  expect(store.load().rooms).toHaveLength(0)
  send('dev',{type:'addMember',name:'开发',driver:'local',model:'offline',canWrite:false})
  send('new',{type:'createCoordinator',name:'小维',leadId:'dev',projects:[]})
  expect(store.load().rooms).toHaveLength(1)
  expect(store.load().rooms[0]).toMatchObject({id:'new',name:'小维',kind:'assistant',leadId:'dev'})
})

test('答复重启后保留唯一续接，重复请求不能静默丢掉修改过的答案', () => {
  let store = open()
  const roomId = 'home'
  const chat = { type: 'chat' as const, roomId, memberId: 'planner', text: '等待我的决定' }
  const setup = apply(testRoom(), chat, 'client', 1)
  const caller = { ...setup.entries[0]!, status: 'running' as const }
  const pending = askUser({ ...setup, entries: [caller] }, caller, '采用哪份方案？', 2)
  const done = { ...pending.entries[0]!, status: 'done' as const }
  const question = pending.entries[1]!
  const state = settleAndWake({ ...pending, entries: [done, question] }, done, 3)
  store.transact('init', (s) => ({ ...state, revision: s.revision + 1 }))
  const answer = {
    type: 'answerQuestion' as const,
    roomId,
    entryId: question.id,
    version: question.version,
    text: '采用甲',
  }
  const saved = store.transact('reply', (s) => tick(apply(s, answer, 'reply', 4)), answer)
  store.close()
  store = open()
  expect(
    store.transact(
      'reply',
      () => {
        throw Error('重复执行')
      },
      answer,
    ).revision,
  ).toBe(saved.revision)
  expect(store.load().entries.filter((e) => e.resumesEntryId === caller.id)).toHaveLength(1)
  expect(() => store.received('reply', { ...answer, text: '改为乙' })).toThrow(/内容不同/)
  expect(store.load().entries[1]?.result).toBe(answer.text)
})
test('v9 只有九张表，置顶与引用正文不进回执，状态变化不写长字段', () => {
  const store = open()
  store.transact('init', (s) => ({ ...testRoom(), revision: s.revision + 1 }))
  const roomId = 'home'
  const send = (id: string, cmd: Command) =>
    store.transact(id, (s) => tick(apply(s, cmd, id, 2)), cmd)
  const chat = { type: 'chat' as const, roomId, memberId: 'planner', text: '引用原文'.repeat(800) }
  send('source', chat)
  send('quote', {
    ...chat,
    text: '消息正文'.repeat(10000),
    quote: { entryId: 'source', version: 1, part: 'text', text: chat.text },
  })
  send('note', { type: 'updateNote', roomId, locked: '用户红线', body: '置顶正文', baseVersion: 0 })
  const db = new DatabaseSync(path)
  try {
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(9)
    expect(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all()
        .map((row) => row.name),
    ).toEqual([
      'attempts',
      'entries',
      'execution_steps',
      'identities',
      'members',
      'receipts',
      'rooms',
      'sessions',
      'state',
    ])
    expect(
      db
        .prepare('SELECT operation FROM receipts')
        .all()
        .map((r) => r.operation)
        .join(''),
    ).not.toMatch(/引用原文|消息正文|用户红线|置顶正文/)
    db.exec(
      "CREATE TRIGGER unchanged BEFORE UPDATE OF text,quote ON entries BEGIN SELECT RAISE(ABORT,'重写正文'); END",
    )
    store.transact('start', (s) => ({
      ...tick(s),
      entries: s.entries.map((e) => (e.id === 'quote' ? { ...e, status: 'running' } : e)),
    }))
    expect(db.prepare("SELECT status FROM entries WHERE id='quote'").get()?.status).toBe('running')
  } finally {
    db.close()
  }
})
