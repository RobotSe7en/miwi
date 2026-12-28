import { expect, test } from 'vitest'
import { acpModels, codexModels, modelProtocol } from '../src/harnesses/native/models.ts'
import type { Frame } from '../src/harnesses/native/stdio.ts'

test('只提供程序列出的模型与强度，隐藏项和账号资料不出适配器', () => {
  const list = codexModels([
    {
      id: 'test',
      model: 'main',
      displayName: '主模型',
      isDefault: true,
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
      account: 'PRIVATE',
    },
    { id: 'another', model: 'small', displayName: '小模型', supportedReasoningEfforts: [] },
    { id: 'hidden', model: 'internal', hidden: true },
  ])
  expect(list.current).toBe('main')
  expect(list.models).toEqual([
    { id: 'main', label: '主模型', efforts: ['low', 'high'], preferred: 'low' },
    { id: 'small', label: '小模型', efforts: [] },
  ])
  expect(JSON.stringify(list)).not.toContain('PRIVATE')
})

test('Antigravity 使用独立的模型和强度开关，切换模型不能沿用前一模型独有的档位', () => {
  const catalog = acpModels({
    models: {
      currentModelId: 'neon-high',
      availableModels: [
        { modelId: 'neon-high' },
        { modelId: 'neon-low' },
        { modelId: 'carbon-low' },
        { modelId: 'router' },
      ],
    },
    configOptions: [
      {
        category: 'model',
        id: 'model',
        currentValue: 'neon',
        options: ['neon', 'carbon', 'router'].map((value) => ({ value, name: value })),
      },
      {
        category: 'thought_level',
        id: 'thought_level',
        currentValue: 'high',
        options: [
          { value: 'high', name: 'High' },
          { value: 'low', name: 'Low' },
        ],
      },
    ],
  })
  expect(catalog.current).toBe('neon')
  expect(catalog.models.map((m) => m.efforts)).toEqual([['high', 'low'], ['low'], []])
})

test('模型选择器只查询目录并关闭可关闭的临时 ACP 会话，不能发起推理或加载项目', () => {
  const sent: Frame[] = []
  const protocol = modelProtocol('acp', () => {})
  const peer = protocol(
    {
      cwd: '/isolated',
      send: (m) => sent.push(m),
      ready() {},
      finish() {},
      fail(reason) {
        throw Error(reason)
      },
    },
    { id: 'x', name: 'peer', driver: 'acp', description: 'peer', canWrite: true },
  )
  peer.receive({
    id: 1,
    result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: true } } },
  })
  peer.receive({ id: 2, result: { sessionId: 's', configOptions: [] } })
  expect(sent.map((e) => e.method)).toEqual(['initialize', 'session/new', 'session/close'])
  expect(sent[1]?.params).toEqual({ cwd: '/isolated', mcpServers: [] })
})

test('Codex 只提供三档桌面预设，目录按当前程序公布的策略收窄', () => {
  const menu = [
    { id:'user',label:'请求批准' },
    { id:'auto_review',label:'帮我批准' },
    { id:'full_access',label:'完全访问' },
  ]
  expect(codexModels([]).approvals).toEqual(menu)
  const messages:Frame[]=[]
  let catalog:Frame|undefined
  const p=modelProtocol('codex',data=>{catalog=data})({
    cwd:'/isolated',send:m=>messages.push(m),ready(){},finish(){},fail(reason){throw Error(reason)}
  },{id:'c',driver:'codex',canWrite:true,name:'c',description:'Codex'})
  const reply=(method:string,result:Frame)=>{
    const request=messages.at(-1)!
    expect(request.method).toBe(method)
    p.receive({id:request.id,result})
  }
  reply('initialize',{})
  reply('model/list',{data:[{model:'listed'}]})
  reply('configRequirements/read',{requirements:{allowedApprovalPolicies:['on-request','never']}})
  reply('permissionProfile/list',{data:[{id:':workspace',allowed:true}],nextCursor:'more'})
  reply('permissionProfile/list',{data:[{id:':danger-full-access',allowed:false},{id:'private',allowed:true}]})
  expect(catalog?.approvals).toEqual(menu.slice(0,2))
  expect(catalog?.models).toHaveLength(1)
  expect(JSON.stringify(catalog)).not.toContain('private')
  expect(messages.every(e=>!e.method.startsWith('thread/')&&!e.method.startsWith('turn/'))).toBe(true)
})

test('Antigravity 的审批菜单使用 App 预设，计划和编辑不进入菜单。其他程序不套用此规则',()=>{
  const configOptions=[{category:'mode',id:'mode',currentValue:'default',options:[
    {value:'default',name:'Default'},{value:'accept-edits',name:'Accept edits'},
    {value:'auto',name:'Auto'},{value:'plan',name:'Plan'}]}]
  const catalog=acpModels({configOptions},'agy')
  expect(catalog.approvals).toEqual([
    {id:'default',label:'Request Review'},{id:'auto',label:'Auto'},{id:'turbo',label:'Turbo'}
  ])
  expect(catalog.approvalCurrent).toBe('default')
  const restricted=acpModels({configOptions:[{...configOptions[0],currentValue:'plan',options:[{value:'default'},{value:'plan'}]}]},'agy')
  expect(restricted.approvals?.map(o=>o.id)).toEqual(['default','turbo'])
  expect(restricted.approvalCurrent).toBeUndefined()
  expect(acpModels({configOptions}).approvals).toBeUndefined()
})

test('ACP 的编程角色和工作模式不进入执行权限，独立的审批字段优先', () => {
  const agent={category:'mode',id:'mode',name:'Agent',currentValue:'build',
    options:[{value:'build',name:'Build'},{value:'plan',name:'Plan'}]}
  expect(acpModels({configOptions:[agent]}).approvals).toBeUndefined()
  const permissions = {id:'permission_mode',name:'Approval',currentValue:'manual',
    options:[{value:'manual',name:'Ask'},{value:'auto',name:'Auto'}]}
  expect(acpModels({configOptions:[agent,permissions]})).toMatchObject({
    approvalCurrent:'manual', approvals:[{id:'manual',label:'Ask'},{id:'auto',label:'Auto'}]})
})

test('自定义 ACP 只用程序声明的模式，不套用其他程序的名称或策略', () => {
  const options = ['auto', 'team', 'bypassPermissions', '-flag'].map(value => ({ value, name: '团队 '+value }))
  for (const field of [{ id: 'mode', description:'Controls how the agent requests permission' },
    { category: 'mode', id: 'approval' },{ id:'permissionMode' }])
    expect(acpModels({ configOptions: [{ ...field, currentValue: 'auto', options }] }))
      .toMatchObject({ approvalCurrent: 'auto', approvals: [
        { id: 'auto', label: '团队 auto' }, { id: 'team', label: '团队 team' },
        { id: 'bypassPermissions', label: '团队 bypassPermissions' },
      ] })
  expect(acpModels({ configOptions: [] })).not.toHaveProperty('approvals')
})

test('Grok 的权限由进程参数提供，不依赖 ACP 模型列表内的工作模式',()=>{
  const catalog=acpModels({configOptions:[{id:'mode',currentValue:'agent',options:[{value:'agent'}]}]},'grok')
  expect(catalog.approvals?.map(o=>o.label)).toEqual(['Ask','Auto','Always-approve'])
})
