import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { apply } from '../src/app/commands.ts'
import { RoomEngine } from '../src/app/engine.ts'
import { standalone } from '../fixtures/agents.ts'
import { type Harness } from '../src/app/ports.ts'
import { commandSchema } from '../src/app/requests.ts'
import type { Command } from '../src/app/public.ts'
import { phoneCommand, redact } from '../src/desktop/phone.ts'
import { GitWorkspaces } from '../src/git/workspaces.ts'
import { Runtime } from '../src/host/coordination.ts'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { mentionAt } from '../src/ui/mentions.ts'

const source = {
  type: 'addMember',
  driver: 'codex',
  name: 'Codex',
  description: 'Codex',
  executable: '/bin/codex',
  home: '/tmp/test-config',
  model: 'project-model',
  canWrite: true,
} as const
const developer = {
  type: 'savePersona', version: 0,
  mode: 'edit',
  memberId: 'installed-codex',
  name: '开发',
  instructions: '开发职责，仅实现接口',
} as const
const reviewer = {
  ...developer,
  mode: 'create',
  name: '评审',
  instructions: '评审职责，核对边界',
} as const
const seed = apply(standalone(), source, 'installed-codex', 0)
const groupSeed = apply(
  seed,
  { type: 'setLead', roomId: 'home', memberId: developer.memberId },
  'lead',
  1,
)
const chat = {
  type: 'chat',
  roomId: 'home',
  memberId: 'installed-codex',
  text: '第一轮',
} as const

test('模型和强度属于身份，各角色互不改写，取消配置就恢复程序默认', () => {
  const a = apply(
    seed,
    commandSchema.parse({ ...developer, model: 'astra', effort: 'high' }),
    'dev',
    1,
  )
  const b = apply(a, commandSchema.parse({ ...reviewer, version: 1, model: 'sol', effort: 'low' }), 'review', 2)
  expect(b.members.map((m) => [m.model, m.persona?.effort])).toEqual([
    ['astra', 'high'],
    ['sol', 'low'],
  ])
  const reset = apply(b, commandSchema.parse({ ...developer, version: 1, model: '', effort: '' }), 'clear', 3)
  expect(reset.members[0]?.model).toBeUndefined()
  expect(reset.members[0]?.persona?.effort).toBeUndefined()
  expect(reset.members[1]).toEqual(b.members[1])
  expect(commandSchema.safeParse({ ...developer, effort: 'high\n--option' }).success).toBe(false)
})

test('从已发现的同一程序建立两种身份，复用连接但不继承职责、项目分工与私有数据', () => {
  const custom = apply(seed, commandSchema.parse(developer), 'edit', 1)
  const team = apply(custom, commandSchema.parse({...reviewer,version:1}), 'check', 2)
  const same = apply(
    team,
    { type: 'createRoom', name: '第二个项目', leadId: 'installed-codex' },
    'room',
    3,
  )
  expect(team.members.map((m) => m.name)).toEqual(['开发', '评审'])
  expect(team.members[1]).toMatchObject({
    id: 'check',
    executable: source.executable,
    driver: source.driver,
    home: source.home,
    canWrite: true,
    model: source.model,
    description: 'Codex',
    persona: { instructions: reviewer.instructions },
  })
  for (const room of same.rooms) {
    expect(room.team).toBeUndefined()
    expect(mentionAt('请 @评审',5,room,same.members)?.matches[0]?.member.id).toBe('check')
  }
  expect(phoneCommand(reviewer, 'home')).toBe(false)
  const mobile = JSON.stringify(redact(same, 'home'))
  expect(mobile).toContain('评审')
  expect(mobile).not.toMatch(/评审职责|开发职责|test-config/)
})

test('身份名称不能冒用已有成员，职责编辑不能改变排队中的多方投递', () => {
  for (const name of ['', '  ', 'a\nb', '@Codex']) {
    expect(commandSchema.safeParse({ ...developer, name }).success).toBe(false)
  }
  const team = apply(groupSeed, reviewer, 'check', 1)
  expect(() => apply(team, { ...reviewer, name: 'codex' }, 'repeat', 2)).toThrow(/同名/)
  const waiting = apply(team, { ...chat, mentions:[{memberId:chat.memberId,version:0},{memberId:'check',version:1}] }, 'work', 2)
  expect(() => apply(waiting, developer, 'rename', 3)).toThrow(/执行|消息/)
  expect(() => apply(waiting, { ...developer, version: 1, memberId: 'check' }, 'rename', 3)).toThrow(
    /执行|消息/,
  )
  expect(() => apply(waiting, { ...reviewer, name: '产品' }, 'new', 4)).not.toThrow()
})

test('同程序的开发和评审独立续接，跨身份引用只转发选段。切换项目或修改职责时不用旧上下文，重开保留历史身份', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wim-roles-'))
  const db = join(root, 'rooms.sqlite')
  let store = new SQLiteStore(db)
  const run = vi.fn<Harness['run']>(async (job) => {
    job.onSession?.('session-' + job.id)
    return job.id === 'work' ? '交付文件 summary.mjs' : '已收件'
  })
  const adapter = () => ({ run })
  function boot() {
    const runtime = new Runtime(root, store, new GitWorkspaces(), adapter, vi.fn(), vi.fn())
    const engine = new RoomEngine(store, vi.fn(), runtime)
    engine.start()
    return (requestId: string, command: Command) => engine.dispatch({ requestId, command })
  }
  async function completed(id: string) {
    await vi.waitFor(() =>
      expect(store.load().entries.find((e) => e.id === id)?.status).toBe('done'),
    )
  }
  const job = (id: string) => run.mock.calls.find(([j]) => j.id === id)![0]
  try {
    let send = boot()
    send('home',{type:'createRoom',name:'独立会话'})
    send('installed-codex', source)
    send('edit', { ...developer, approval: 'user' })
    send('check', { ...reviewer,version:1, approval: 'full_access' })
    send('review-private', { ...chat, memberId: 'check', text: '评审自己的会话' })
    await completed('review-private')
    send('work', { ...chat, text: '只对开发可见的细节' })
    await completed('work')
    send('report-work',{...chat,memberId:'check',text:'请看成果',
      quote:{entryId:'work',version:3,part:'result',text:'交付文件 summary.mjs'}})
    await completed('report-work')
    expect(job('work').text).toContain(developer.instructions)
    expect(job('report-work').text).toContain('交付文件 summary.mjs')
    expect(job('report-work').text).toContain(reviewer.instructions)
    expect(job('report-work').text).not.toMatch(/只对开发可见|开发职责|评审自己的会话/)
    expect(job('report-work').sessionId).toBe('session-review-private')
    expect(store.load().entries.find((e) => e.id === 'work')!.text).toBe('只对开发可见的细节')
    store.close()
    store = new SQLiteStore(db)
    send = boot()
    expect(store.load().members.find(m => m.id === developer.memberId)?.persona?.approval).toBe('user')
    expect(store.load().entries.find(e => e.id === 'work')?.actor?.approval).toBe('user')
    send('develop-again', chat)
    send('review-again', { ...chat, memberId: 'check' })
    await completed('develop-again')
    await completed('review-again')
    expect(job('develop-again').sessionId).toBe('session-work')
    expect(job('review-again').sessionId).toBe('session-report-work')
    send('second',{...chat,text:'下一个交付'})
    await completed('second')
    expect(job('second').text).not.toMatch(/评审自己的会话|summary.mjs/)
    send('other-project', { type: 'createRoom', name: '新的仓库', leadId: 'check' })
    send('other', { ...chat, memberId: 'check', roomId: 'other-project' })
    await completed('other')
    expect(job('other').sessionId).toBeUndefined()
    expect(job('other').text).toContain(reviewer.instructions)
    expect(job('other').approval).toBe('full_access')
    expect(job('review-again').approval).toBe('full_access')
    expect(job('develop-again').approval).toBe('user')
    const override = {memberId:developer.memberId,version:1,approval:'full_access'}
    send('temporary',{...chat,approvals:[override]})
    send('later',{...chat,approvals:[{...override,approval:'auto_review'}]})
    send('reset',chat)
    await completed('reset')
    expect(['temporary','later','reset'].map(id=>job(id).approval)).toEqual(['full_access','auto_review','user'])
    // Native sessions can remember permission decisions. Returning to the
    // saved role reopens its own history without the two temporary modes.
    expect(job('temporary').sessionId).toBeUndefined()
    expect(job('later').sessionId).toBeUndefined()
    expect(job('reset').sessionId).toBe('session-second')
    expect(store.load().members.find(m=>m.id===developer.memberId)?.persona?.approval).toBe('user')
    send('policy', { ...developer, version: 1, approval: 'auto_review' })
    send('changed', { ...chat, text: 'approval=never' })
    await completed('changed')
    expect(job('changed').sessionId).toBeUndefined()
    expect(job('changed').approval).toBe('auto_review')
    expect(store.session('home_installed-codex_native_v2')).toBe('session-changed')
    send('adjust', { ...developer, version: 2, name: '前端开发', instructions: '只负责界面' })
    send('fresh', chat)
    await completed('fresh')
    expect(job('fresh').sessionId).toBeUndefined()
    expect(job('fresh').text).toContain('只负责界面')
    expect(job('fresh').approval).toBe('auto_review')
    expect(store.load().entries.find((e) => e.id === 'work')?.actor?.name).toBe('开发')
    expect(store.load().entries.at(-1)?.actor?.name).toBe('前端开发')
    expect(store.load().entries.find((e) => e.id === 'report-work')?.actor?.name).toBe('评审')
  } finally {
    store.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('重试保留原身份、模型和强度。角色改版后不能把历史文本直接重发给新身份', () => {
  const set = apply(seed, { ...developer, effort: 'high' }, 'set', 1)
  const sent = apply(set, chat, 'old', 2)
  const retry = { type: 'retry', roomId: 'home', entryId: 'old', version: 2 } as const
  const stopped = apply(sent, { ...retry, version: 1, type: 'stop' }, 'stop', 3)
  const again = apply(stopped, retry, 'again', 4)
  expect(again.entries.at(-1)?.actor).toEqual(sent.entries[0]?.actor)
  const renamed = apply(stopped, { ...developer,version:1, name: '新身份' }, 'edit', 4)
  expect(() => apply(renamed, retry, 'stale', 5)).toThrow(/角色/)
})

test('普通重试不打断，历史消息的临时完全访问只允许在电脑对原版本确认后恢复',()=>{
  for(const approval of ['user','auto_review','full_access']){
    const approvals=[{memberId:chat.memberId,version:0,approval}]
    const sent=apply(seed,{...chat,approvals},'old',1)
    const ref={roomId:chat.roomId,entryId:'old'}
    const stopped=apply(sent,{...ref,type:'stop',version:1},'stop',2)
    const retry={type:'retry',...ref,version:2} as const
    if(approval!=='full_access'){
      expect(apply(stopped,retry,'again',3).entries.at(-1)?.post?.approvals).toEqual(approvals)
      continue
    }
    expect(()=>apply(stopped,retry,'retry',3)).toThrow(/确认.*权限/)
    const confirmed=commandSchema.parse({...retry,confirmAccess:true})
    expect(phoneCommand(confirmed,chat.roomId)).toBe(false)
    expect(()=>apply(stopped,{...retry,version:1,confirmAccess:true},'stale',4)).toThrow(/已更新/)
    const again=apply(stopped,confirmed,'again',5)
    expect(again.entries.at(-1)?.post?.approvals).toEqual(approvals)
    expect(again.members).toBe(seed.members)
  }
})

test.each(['小维@开发','前端|设计','前端\r设计','前端\n设计','前端\t设计','开发\t','\n开发','',' ','字'.repeat(57)])('接入和角色修改拒绝非法名称 %j', name => {
  for (const command of [{...source,name},{...developer,name}]) {
    expect.soft(commandSchema.safeParse(command).success).toBe(false)
    expect.soft(()=>apply(seed, command, 'bad',1)).toThrow(/名/)
  }
})

test('折叠视觉空格仅用于查重', () => {
  const state = apply(seed,{...reviewer,name:'前端  设计'},'design',1)
  expect(state.members[1]?.name).toBe('前端  设计')
  for (const command of [source,developer,reviewer])
    expect.soft(()=>apply(state,{...command,name:'前端 设计'},'bad',2)).toThrow(/已有同名成员/)
})

test('公开名称规则与命令一致，排除自己和归档角色', async () => {
  const {normalizeMemberName,memberNameProblem} = await import('../src/app/public.ts')
  expect(normalizeMemberName('  Front  END  ')).toBe('front end')
  expect(memberNameProblem(seed.members,'codex')).toBe('已有同名成员，请使用不同的显示名')
  expect(memberNameProblem(seed.members,'codex',developer.memberId)).toBeUndefined()
  expect(memberNameProblem([{...seed.members[0]!,archived:true}],'codex')).toBeUndefined()
  expect(memberNameProblem([], '字'.repeat(56))).toBeUndefined()
  expect(memberNameProblem([], '字'.repeat(57))).toContain('56')
  expect(memberNameProblem([], '小维@开发')).toBe('名称不能包含 @、竖线或换行')
})

test('发送前角色版本变更时拒绝旧版收件人和点名对象', () => {
  const team = apply(apply(groupSeed, developer, 'dev', 1), { ...reviewer, version: 1 }, 'check', 2)
  const confirmed = {...chat, recipientVersion:1, mentions:[{memberId:'check',version:1}]}
  for (const old of [{...confirmed,recipientVersion:0},{...confirmed,mentions:[{memberId:'check',version:0}]}]) {
    expect.soft(() => apply(team,old,'message',3)).toThrow(/角色已更新/)
  }
  expect(apply(team,commandSchema.parse(confirmed),'message',3).entries).toHaveLength(1)
})

test('投递事务核对双方确认的版本，失败不记回执，重新确认后可投递', () => {
  const db = new SQLiteStore(':memory:')
  try {
    const team = apply(
      apply(groupSeed, developer, 'dev', 1),
      { ...reviewer, version: 1 },
      'check',
      2,
    )
    db.transact('seed',s=>({...team,revision:s.revision+1}))
    const confirmed = {...chat, recipientVersion:1, mentions:[{memberId:'check',version:1}]}
    for (const key of ['recipient','mention']) {
      const change = (version:unknown) => key==='recipient' ? {...confirmed,recipientVersion:version}
        : {...confirmed,mentions:[{memberId:'check',version}]}
      for (const invalid of [-1,0.5,'1'])
        expect(commandSchema.safeParse(change(invalid)).success).toBe(false)
      const stale = commandSchema.parse(change(0))
      expect(() => db.transact('send',s=>({...apply(s,stale,'send',3),revision:s.revision+1}),stale))
        .toThrow('角色已更新')
      expect(db.received('send',stale)).toBe(false)
      expect(db.load().entries).toHaveLength(0)
    }
    const command = commandSchema.parse(confirmed)
    db.transact('send',s=>({...apply(s,command,'send',4),revision:s.revision+1}),command)
    expect(db.load().entries[0]).toMatchObject({memberId:developer.memberId,role:'arrange',post:{group:true,panel:{invited:[{memberId:'check'}]}}})
  } finally { db.close() }
})

test('新身份不继承审批，编辑省略保留，清空使旧草稿和重试失效', () => {
  const command = { ...developer, approval: 'user' }
  const set = apply(seed, commandSchema.parse(command), 'set', 1)
  expect(apply(set, { ...developer, version: 1 }, 'same', 2)).toBe(set)
  const team = apply(set, { ...reviewer, version: 1 }, 'review', 3)
  expect(team.members.map(m => m.persona?.approval)).toEqual(['user', undefined])
  expect(phoneCommand(command, 'home')).toBe(false)
  expect(commandSchema.safeParse({ ...chat, approval: 'full_access' }).success).toBe(false)
  const sent = apply(team, chat, 'old', 4)
  const ref = { roomId: 'home', entryId: 'old' }
  const stopped = apply(sent, { ...ref, version: 1, type: 'stop' }, 'stop', 5)
  const cleared = apply(stopped, { ...developer, version: 1, approval: '' }, 'clear', 6)
  expect(cleared.members[0]?.persona?.version).toBe(2)
  expect(cleared.members[0]?.persona?.approval).toBeUndefined()
  expect(cleared.members[1]).toBe(team.members[1])
  expect(cleared.entries[0]?.actor?.approval).toBe('user')
  expect(() => apply(cleared, { ...ref, type: 'retry', version: 2 }, 'again', 7)).toThrow(/角色/)
  expect(() => apply(cleared, { ...chat, recipientVersion: 1 }, 'draft', 8)).toThrow(/角色已更新/)
})

test('仅变更审批也保护执行中消息，冻结待转交和跨项目待回传', () => {
  const sent = apply(apply(seed, developer, 'dev', 1), chat, 'work', 2)
  const change = { ...developer, version: 1, approval: 'full_access' }
  const row = sent.entries[0]!
  for (const status of ['queued', 'running', 'stopping', 'unknown'] as const)
    expect(() => apply({ ...sent, entries: [{ ...row, status }] }, change, 'edit', 3)).toThrow(/执行/)
  const relay = {
    scopeEpoch: 0, id: row.id, rootId: 'root', masterRoomId: 'master', masterLeadId: 'lead',
    targetRoomId: row.roomId, targetMemberId: row.memberId, targetLabel: '项目', mode: 'lead',
  } as const
  const held = apply({ ...sent, entries: [
    { ...row, status: 'done', relay: { ...relay, phase: 'dispatch' } },
    { ...row, id: 'report', roomId: 'master', memberId: 'lead', status: 'failed',
      relay: { ...relay, phase: 'return' } },
    { ...row, id: 'help', status: 'done', cooperation: { teamEpoch: 0, rootId: 'other',
      workId: 'ask', leadId: row.memberId, workerId: 'worker', phase: 'help' } },
  ] }, change, 'edit', 3)
  expect(held.entries[0]?.relay?.held).toBe('assignment')
  expect(held.entries[1]?.relay?.held).toBe('assignment')
  expect(held.entries[2]?.cooperation?.held).toBe('assignment')
})

test('输入框权限只发给实际收件人，重复、越界、过时和手机越权设置不能被接受',()=>{
  const group = apply(
    apply(groupSeed, developer, 'edit', 1),
    { ...reviewer, version: 1 },
    'check',
    2,
  )
  const choice={memberId:'check',version:1,approval:'auto_review'}
  const command = {...chat,mentions:[{memberId:'check',version:1}],approvals:[choice]}
  const parsed=commandSchema.parse(command)
  expect(phoneCommand(parsed,'home')).toBe(false)
  expect(phoneCommand(chat,'home')).toBe(true)
  const state=apply(group,parsed,'ok',4)
  expect(state.entries[0]?.post?.approvals).toEqual([choice])
  expect(state.members).toBe(group.members)
  expect(state.entries[0]?.memberId).toBe(developer.memberId)
  expect(state.entries[0]?.post?.panel?.invited).toEqual([{memberId:'check',version:1}])
  expect(state.entries[0]?.text).not.toContain('auto_review')
  for(const approvals of [[choice,choice],[{...choice,memberId:"unrelated"}],
      [{...choice,version:0}],[{...choice,approval:'turbo'}]]){
    expect(()=>apply(group,{...command,approvals},'bad',5)).toThrow()
  }
  expect(commandSchema.safeParse({...command,approvals:[]}).success).toBe(false)
  expect(commandSchema.safeParse({...command,approvals:[{...choice,approval:'--unsafe'}]}).success).toBe(false)
})

test('审批与所属程序匹配，新建和编辑都校验。Antigravity 有独立预设', () => {
  for (const driver of ['codex', 'claude', 'acp', 'local', 'pi', 'copilot'] as const) {
    const state = apply(standalone(), driver==='local'
      ? {type:'addMember',driver,name:'本机模型',description:'本机模型',model:'local',canWrite:false}
      : { ...source, driver }, developer.memberId, 0)
    const allowed = driver === 'codex' ? ['user','auto_review','full_access']
      : driver === 'claude' ? ['default', 'acceptEdits','plan', 'auto', 'dontAsk','bypassPermissions']
      : driver === 'copilot' ? ['manual','assisted','allow-all']
      : driver === 'acp' ? ['plan','accept-edits','bypassPermissions','team.v2_A'] : []
    for (const approval of allowed)
      expect(apply(state, { ...developer, approval }, 'ok', 1).members[0]?.persona?.approval).toBe(approval)
    const invalid = driver === 'acp' ? ['-unsafe','two words','a\nb','a'.repeat(33)] : ['turbo','constructor','never']
    for (const approval of invalid)
      for (const profile of [developer, reviewer])
        expect(() => apply(state, { ...profile, approval }, 'bad', 2))
          .toThrow(allowed.length ? /审批/ : /此程序未提供审批方式/)
  }
  const agy = apply(standalone(),{ ...source,driver:'acp',executable:'/bin/agy',args:['acp'] },developer.memberId,0)
  for (const approval of ['default','auto','turbo'])
    expect(apply(agy,{...developer,approval},'edit',1).members[0]?.persona?.approval).toBe(approval)
  for(const approval of ['plan','accept-edits','bypassPermissions'])
    expect(()=>apply(agy,{...developer,approval},'edit',1)).toThrow(/审批/)
  for (const approval of ['-unsafe', 'two words','a\nb','a'.repeat(33)])
    expect(commandSchema.safeParse({ ...developer, approval }).success).toBe(false)
})
