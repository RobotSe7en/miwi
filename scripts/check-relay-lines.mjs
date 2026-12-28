import assert from 'node:assert/strict'

// Replay short-lived stages through the normal renderer subscription without running a model.
export async function checkRelayLines({page, snapshot: read}) {
  const members = ['总协调','产品经理','开发','测试'].map(name => ({
    id:name, name, driver:'codex', description:'', canWrite:true,
  }))
  const rooms = [
    { id:'hub', name:'小维', kind:'coordinator', leadId:'总协调', coordinated:['project'], createdAt:1 },
    { id:'project', name:'云图', leadId:'产品经理', createdAt:2 },
  ]
  const entries = [], expected = [], permissions = []
  function entry(id, roomId, memberId, status = 'done') {
    const row = { id, roomId, memberId, status, text:'检查', result:status === 'done' ? '完成' : '',
      error:'', version:1, createdAt:1, updatedAt:1 }
    entries.push(row)
    return row
  }
  const root = entry('request','hub','总协调')
  function scenario(mode, phase, status, state, path, count = 1) {
    const id = 'dispatch-' + expected.length
    const leadId = '产品经理', workerId = '开发'
    const target = mode === 'lead' ? leadId : workerId
    const dispatch = entry(id,'project',target)
    dispatch.relay = { id, mode, rootId:root.id, phase:'dispatch', masterRoomId:'hub', masterLeadId:'总协调',
      scopeEpoch:0, targetLabel:'云图', targetRoomId:'project', targetMemberId:target }
    let active = dispatch
    for (let i = 0; i < count; i++) {
      const work = mode === 'member' ? dispatch : entry(id + '-work' + i,'project',workerId)
      work.cooperation = { teamEpoch:0, rootId:id, workId:work.id, leadId, workerId, phase:'work' }
      active = work
      function next(stage, member) {
        active = entry(id + stage + i,'project',member)
        active.cooperation = { ...work.cooperation, phase:stage }
      }
      if (phase === 'help') next('help', leadId)
      if (phase === 'project') next('return', leadId)
    }
    if (phase === 'hub') {
      active = entry('report-' + id,'hub','总协调')
      active.relay = { ...dispatch.relay, phase:'return' }
      active.originId = root.id
      active.reportIds = [root.id]
    }
    if (['scope','assignment'].includes(status)) dispatch.relay.held = status
    else {
      if (status === 'permission') permissions.push(active.id)
      active.status = status === 'permission' ? 'running' : status
      if (active.status !== 'done') active.result = ''
    }
    expected.push(['云图 · ' + path, state])
    return id
  }
  const lead = '产品经理 → 开发'
  const named = '点名 开发'
  for (const [mode,path] of [['lead',lead],['member',named]]) {
    for (const [stage, states] of [
      ['work', {queued:'排队中', running:'执行中', failed:'失败', stopped:'已停止', unknown:'待核对',
        scope:'已移出助理的项目范围', assignment:'分工已更改', permission:'开发 待授权'}],
      ['hub', {queued:'待汇总', running:'助理汇总中', failed:'汇总失败', stopped:'汇总已停止',
        stopping:'汇总停止中', unknown:'汇总待核对', done:'已汇总'}],
    ]) {
      for (const [status,state] of Object.entries(states))
        scenario(mode, stage, status, state, path)
    }
  }
  scenario('lead','help','done','产品经理 待回复',lead)
  scenario('lead','project','running','项目汇总中',lead)
  scenario('lead','project','failed','项目汇总失败',lead)
  scenario('lead','hub','done','已汇总',lead)
  scenario('lead','hub','done','已汇总','产品经理',0)
  scenario('lead','hub','done','已汇总','产品经理 → 开发')
  scenario('lead','hub','done','已汇总','产品经理 → 2 项任务',2)
  scenario('member','hub','done','已汇总','点名 开发')
  const failed = scenario('member','hub','failed','汇总失败','点名 开发')
  const revision=(await read()).revision+1
  await page.evaluate(({ snapshot, permissions }) => {
    window.deliver(['room:changed', snapshot])
    for (const entryId of permissions)
      window.deliver(['room:live', { type:'permission', entryId, requestId:entryId, description:'检查' }])
  }, { snapshot:{ rooms, members, entries, revision }, permissions })
  const lines = page.locator('.relay-line')
  await lines.last().waitFor()
  await page.locator('.master-link small').filter({hasText:'待授权'}).waitFor()
  const actual = await lines.evaluateAll(rows => rows.map(row => [...row.children].map(el => el.textContent)))
  await lines.last().click()
  const focused = await page.evaluate(() => document.activeElement.closest('article')?.dataset.entryId)
  assert.deepEqual({ actual, focused }, { actual:expected, focused:failed })
}
