import { afterEach, expect, test } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initialSnapshot } from '../src/app/ports.ts'
import { apply } from '../src/app/commands.ts'
import { registerAgents } from '../src/app/agents.ts'
import { discoverAgents } from '../src/harnesses/shared/discovery.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'

const dirs: string[] = []
function directory() {
  const path = mkdtempSync(join(tmpdir(), 'wim-discovery-'))
  dirs.push(path)
  return path
}
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

test('未发现本机程序时保持空工作区', () => {
  const store = new SQLiteStore(':memory:')
  try {
    const state = store.load()
    expect(state.members).toEqual([])
    expect(state.rooms[0]?.leadId).toBe('')
    expect(registerAgents(state, [])).toBe(state)
  } finally {
    store.close()
  }
})

test('只发现已知的可执行文件，支持符号链接、精简的 Finder 环境，扫描不执行程序', async () => {
  const home = directory()
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  const marker = join(home, 'unexpected')
  const install = (path: string, mode = 0o755) =>
    writeFileSync(path, '#!/bin/sh\ntouch ' + marker + '\n', { mode })
  install(join(home, 'real-codex'))
  symlinkSync(join(home, 'real-codex'), join(bin, 'codex'))
  install(join(bin, 'claude'), 0o644)
  mkdirSync(join(bin, 'pi'))
  symlinkSync(join(bin, 'missing'), join(bin, 'copilot'))
  install(join(bin, 'opencode'))
  install(join(bin, 'dsh'))
  install(join(bin, 'other'))
  const agents = await discoverAgents({ home, path: ':.:relative', platform: 'linux' })
  const found = agents.filter((a) => a.executable?.startsWith(home))
  expect(found.map((a) => a.key)).toEqual(['codex', 'opencode', 'dsh'])
  expect(found.find(p=>p.key==='dsh')).toMatchObject({driver:'acp',name:'DeepSeek Harness',args:['--profile','acp']})
  expect(found[0]?.executable).toBe(join(bin, 'codex'))
  expect(found[1]).toMatchObject({ driver: 'acp', args: ['acp'] })
  expect(existsSync(marker)).toBe(false)
})

test('发现多个程序时优先 Codex，并保留不同 ACP 的参数与用户明确选择', async () => {
  const bin = directory()
  for (const name of ['opencode', 'agy', 'grok', 'codex', 'claude', 'pi', 'copilot'])
    writeFileSync(join(bin, name), '', { mode: 0o755 })
  const agents = await discoverAgents({ search: bin + ':' + bin })
  const current = registerAgents(initialSnapshot(), agents)
  expect(current.members).toHaveLength(7)
  const lead = current.members.find((m) => m.id === current.rooms[0]!.leadId)
  expect(lead).toMatchObject({ driver: 'codex', executable: join(bin, 'codex'), canWrite: true })
  expect(current.members.find((m) => m.name === 'Antigravity')?.args).toContain(
    '--process-per-session',
  )
  expect(registerAgents(current, agents)).toBe(current)
  const roomId = current.rooms[0]!.id
  const own = apply(current, { type: 'setLead', roomId, memberId: '' }, 'change', 1)
  const retired = apply(own, { type: 'archive', version: 0, memberId: lead!.id }, 'archive', 2)
  expect(registerAgents(retired, agents)).toBe(retired)
  expect(retired.rooms[0]?.leadId).toBe('')
})

test('重新扫描保留既有项目、历史和同路径下的自定义配置', () => {
  const preset = { key: 'codex', name: 'Codex', driver: 'codex' as const, executable: '/bin/codex' }
  const state = initialSnapshot()
  const manual = apply(
    state,
    {
      type: 'addMember',
      driver: 'codex',
      name: '个人',
      home: '/custom',
      executable: '/bin/codex',
      canWrite: false,
    },
    'manual',
    1,
  )
  const project = apply(manual, { type: 'createRoom', name: '已有项目', leadId: 'manual' }, 'p', 2)
  const history = apply(
    project,
    { type: 'chat', text: '历史', memberId: 'manual', roomId: 'p' },
    'e',
    3,
  )
  const kept = registerAgents(history, [preset])
  expect(kept).toBe(history)
  expect(kept.members.at(-1)).toMatchObject({ home: '/custom', canWrite: false })
  expect(kept.rooms[1]?.leadId).toBe('manual')
})

test('先打开空项目再安装首个程序，重新扫描后无需逐个设置主成员', async () => {
  const { initialSnapshot } = await import('../src/app/ports.ts')
  const { apply } = await import('../src/app/commands.ts')
  const state = apply(initialSnapshot(), { type: 'createRoom', name: 'code' }, 'code', 2, {
    root: '/code',
    branch: 'main',
    head: 'abc',
    dirty: false,
  })
  const found = registerAgents(state, [
    { key: 'codex', driver: 'codex', name: 'Codex', executable: '/bin/codex' },
  ])
  expect(found.rooms.map((r) => r.leadId)).toEqual(['installed-codex', 'installed-codex'])
})

test.each(['codex', 'Codex'])('不同路径的 %s 与改名角色保留原身份，冷启动按安装去重', name => {
  let state = initialSnapshot()
  const manual = {type:'addMember',driver:'acp',executable:'/manual',args:['--custom'],
    home:'/profile', model:'custom',canWrite:false,name} as const
  state = apply(state,{...manual,args:[...manual.args]},'own',1)
  for (const other of ['ANTIGRAVITY','codex  #2'])
    state = apply(state,{type:'savePersona', version: 0,mode:'create',memberId:'own',name:other,instructions:'职责'},other,2)
  state = apply(state,{type:'createRoom',name:'我的界面方案',leadId:'own'},'work',3)
  state = apply(state,{type:'setScope',roomId:'coordinator',projects:['work']},'scope',4)
  state = apply(state,{type:'chat',roomId:'work',memberId:'own',text:'已有消息'},'old',5)
  const before = structuredClone(state)
  const catalog = [
    {key:'codex',name:'Codex',driver:'codex' as const,executable:'/new/codex'},
    {key:'agy',name:'Antigravity',driver:'acp' as const,executable:'/new/agy',args:['acp']},
    {key:'pi',name:'Pi',driver:'pi' as const,executable:'/manual'},
  ]
  const next = registerAgents(state,catalog)
  expect({...next,members:next.members.slice(0,3)}).toEqual(before)
  expect(next.members.slice(3)).toMatchObject([
    {id:'installed-codex',name:'Codex #3',description:'Codex',executable:'/new/codex'},
    {id:'installed-agy',name:'Antigravity #2',description:'Antigravity',executable:'/new/agy'},
  ])
  expect(registerAgents(next,catalog)).toBe(next)
  const archived = apply(next,{type:'archive', version: 0,memberId:'installed-agy'},'archive',6)
  expect(registerAgents(archived,catalog.map(p=>({...p,executable:p.key==='agy'?'/moved':p.executable})))).toBe(archived)
})
