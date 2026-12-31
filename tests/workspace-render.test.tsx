import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import type { Entry, Member, Room } from '../src/app/public'
import { Workspace } from '../src/ui/Workspace'
import * as composition from '../src/ui/useDrafts'
import { threadGroups } from '../src/ui/workspace-view'
import { draftKey, type Draft } from '../src/ui/drafts'
import type { Live } from '../src/ui/live'

const members = ['产品经理', '实施', '验收'].map((name): Member => ({
  id: name,
  name,
  driver: 'codex',
  description: name,
  canWrite: false,
}))
const room: Room = {
  kind: 'chat' as const,
  chatVersion: 0,
  authoritySeq: 0,
  id: 'r',
  name: '账本',
  leadId: '产品经理',
  createdAt: 1,
  project: { root: '/work/账本', branch: 'main', head: 'abc123', dirty: false },
  team: members.map((m) => ({ memberId: m.id })),
}
function turn(id: string, memberId: string, text: string, extra?: Partial<Entry>): Entry {
  return {
    sessionKey: 'test',
    depth: 0,
    authoritySeq: 0,
    readOnly: false,
    id,
    roomId: room.id,
    memberId,
    text,
    result: text + '的答复',
    error: '',
    status: 'done',
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }
}
const turns = [
  turn('1', '实施', '实施私聊首句'),
  turn('2', '验收', '验收私聊首句'),
  turn('3', '实施', '核算交付', { stepCount: 2 }),
  turn('4', '验收', '独立复核', { parentId: '3' }),
  turn('5', '验收', '验收复述'),
  turn('6', '实施', '实施复述', { parentId: '2' }),
]
const useDrafts = composition.useDrafts
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function render(
  focus?: string,
  entries = turns,
  live: Record<string, Live> = {},
  rooms = [room],
  title = '',
  mobile = false,
  lastRoom = '',
  expanded = false,
  draft?: Draft,
) {
  vi.stubGlobal('window', { room: { mobile } })
  if (title) rooms = rooms.map((r) => (r.id === 'r' ? { ...r, title } : r))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) =>
      key === 'lastRoom'
        ? lastRoom
        : key === 'expandedProjects' && expanded
          ? JSON.stringify([room.project!.root])
          : null,
  })
  vi.spyOn(composition, 'useDrafts').mockImplementation((...args) => ({
    ...useDrafts(...args),
    addresses: { r: { focus } },
    drafts: draft ? { [draftKey('r', focus ?? '')]: draft } : {},
    slots: new Set(rooms.flatMap((r) => r.coordinated ?? []).map((id) => draftKey(id, '实施'))),
  }))
  const html = renderToStaticMarkup(
    <Workspace
      snapshot={{ rooms, members, entries, revision: 1 }}
      catalog={[]}
      dispatch={async () => ''}
      live={live}
      onScan={async () => []}
      scanError=""
    />,
  )
  const ids = [...html.matchAll(/data-entry-id="([^"]+)"/g)].map((m) => m[1])
  return { html, ids, header: html.match(/<header>.*?<\/header>/s)![0] }
}

test('会话是否续接和缓存读取各自显示在姓名提示中，未回报用量不猜测命中', () => {
  const { html } = render('实施', [
    turn('first', '实施', '首次', {
      capability: 'model-one',
      usage: { scope: 'last', input: 1260, cached: 0 },
    }),
    turn('next', '实施', '追问', {
      capability: 'model-two',
      continuation: 'restored',
      usage: { scope: 'turn', input: 320, cached: 310 },
    }),
    turn('acp', '实施', '单列', {
      capability: 'model-acp',
      usage: { scope: 'turn', input: 9266, cached: 49030, totalInput: 58296 },
    }),
    turn('hit', '实施', '部分', {
      capability: 'model-hit',
      usage: { scope: 'last', input: 1000, cached: 710 },
    }),
    turn('missing', '实施', '无回报', { capability: 'model-three', continuation: 'restored' }),
  ])
  expect(html).toMatch(
    /title="model-one[^"]*最近一次请求[^"]*输入 1260[^"]*缓存读取 0[^"]*缓存读取占比 0.0%"/,
  )
  expect(html).toMatch(
    /title="model-acp[^"]*本轮[^"]*总输入 58296[^"]*缓存读取 49030[^"]*缓存读取占比 84.1%"/,
  )
  expect(html).toMatch(/title="model-hit[^"]*缓存读取占比 71.0%"/)
  expect(html).toMatch(/title="model-two[^"]*已恢复原会话[^"]*本轮[^"]*缓存读取 310"/)
  expect(html).toMatch(/title="model-three[^"]*已恢复原会话[^"]*未报告缓存用量"/)
  expect(html).not.toContain('展开执行过程')
})

test('群聊的收件人由负责人设置唯一确定，输入框不再提供第二个收件人选择', () => {
  const group: Room = {
    ...room,
    kind: 'group',
    participants: members.map((m) => m.id),
    chatVersion: 1,
  }
  const { html } = render(undefined, [], {}, [group])
  expect(html).toContain('群负责人 产品经理')
  expect(html).not.toContain('aria-label="收件人 ')
  expect(html).not.toMatch(/群聊上下文|接着聊|另起话题|单次独立/)
})

test('群聊输入框固定显示项目负责人，私聊仍可选择收件人', () => {
  const group: Room = {
    ...room,
    kind: 'group',
    participants: members.map((m) => m.id),
    chatVersion: 2,
  }
  const footer = (focus?: string) => render(focus, [], {}, [group]).html.split('<footer').at(-1)!
  expect(footer()).toContain(
    'class="group-lead">群负责人</span><span class="truncate">产品经理</span>',
  )
  expect(footer()).not.toMatch(/<button[^>]*aria-label="群负责人|选择群负责人/)
  expect(footer()).not.toContain('aria-label="收件人 ')
  expect(footer('实施')).not.toContain('class="group-lead"')
  expect(footer('实施')).toContain('aria-label="收件人 实施"')
})

test('项目全貌保留六条记录与项目负责人、重命名入口', () => {
  const { ids, header } = render(undefined, turns, {}, [room], '账本')
  expect(ids).toEqual(['1', '2', '3', '4', '5', '6'])
  expect(header).toContain('>账本</h1>')
  expect(header).toContain('>项目负责人</span>')
  expect(header).toContain('aria-label="项目负责人"')
  expect(header).toContain('重命名聊天')
})
test('项目负责人无交流时自然空白，项目仍能以第一条公开消息命名', () => {
  const dm: Room = { ...room, kind: 'dm', dmMemberId: room.leadId }
  const { ids, header } = render(undefined, [], {}, [dm])
  expect(ids).toEqual([])
  expect(header).toContain('>产品经理</h1>')
  expect(
    threadGroups(
      [room],
      [...turns.map((e) => ({ ...e, roomId: 'dm' })), turn('7', room.leadId, '公开讨论', {})],
    )[0]?.threads[0]?.title,
  ).toBe('公开讨论')
})

test('展开项目时聊天行不显示助理协调的链接图标，保留项目的协调说明', () => {
  const project = { ...room, title: '需求讨论', chatVersion: 1 }
  const master: Room = {
    chatVersion: 0,
    authoritySeq: 0,
    id: 'master',
    name: '小维',
    leadId: room.leadId,
    createdAt: 0,
    kind: 'assistant',
    coordinated: [room.id],
  }
  const { html } = render(undefined, [], {}, [master, project], '', false, room.id, true)
  expect(html).toContain('class="thread"')
  expect(html).toContain('aria-description="由小维协调"')
  expect(html).not.toContain('class="linked"')
})

test('项目菜单提供设置，普通聊天、群聊和已有单聊提供置顶、重命名、删除菜单', () => {
  const group: Room = {
    ...room,
    title: '发布排期',
    kind: 'group',
    participants: members.map((m) => m.id),
    chatVersion: 2,
  }
  const single: Room = {
    ...room,
    id: 's',
    title: '预算',
    kind: 'dm',
    dmMemberId: '实施',
    chatVersion: 1,
  }
  const entry = turn('solo', '实施', '私下确认', { roomId: 's' })
  const { html } = render(
    undefined,
    [entry],
    {},
    [group, single, { ...room, id: 'third', title: '本周' }],
    '',
    false,
    room.id,
    true,
  )
  const menu = html.match(/role="menu" aria-label="账本的项目菜单".*?<\/div>/s)?.[0]
  expect(menu).toMatch(/置顶.*设置.*删除/)
  for (const name of ['发布排期的群聊菜单', '本周的聊天菜单', '预算的单聊菜单']) {
    const actions = html.split('role="menu" aria-label="' + name + '"')[1]?.split('</div>')[0]
    expect(actions).toMatch(/置顶.*重命名.*删除/)
  }
  expect(html).not.toContain('验收的单聊菜单')
  expect(html).not.toContain('remove-chat')
})

test('同名目录侧栏保留差异词和完整叶目录，完整路径标签仍可访问', () => {
  const paths = [
    ['wim-test-h6c5v/一人项目', 'wim/一人项目'],
    ['工作 小组/一人项目', '工作/一人项目'],
    ...['04', '14', '24'].map((n) => [
      '研发公共基础平台 Sprint' + n + ' 工程/client',
      n + '/client',
    ]),
    ...['09', '19'].map((n) => ['Web Release ' + n + '/server', n + '/server']),
  ]
  const rooms = paths.map(([path], i): Room => ({
    ...room,
    id: String(i),
    name: path!.split('/').at(-1)!,
    project: { kind: 'folder', root: '/work/' + path },
  }))
  const master: Room = {
    chatVersion: 0,
    authoritySeq: 0,
    id: 'master',
    name: '小维',
    leadId: room.leadId,
    createdAt: 0,
    kind: 'assistant',
    coordinated: rooms.map((r) => r.id),
  }
  const { html } = render(undefined, [], {}, [master, ...rooms])
  expect(html.match(/class="draft-dot"/g)).toHaveLength(paths.length)
  expect(html.match(/aria-description="由小维协调"/g)).toHaveLength(paths.length)
  expect(html).not.toContain('class="linked"')
  expect(html.match(/class="icon project-settings"/g)).toHaveLength(paths.length)
  for (const [path, short] of paths) {
    expect(html.includes('title="' + path + '"')).toBe(true)
    expect.soft(html.includes('>' + short + '</span>'), path).toBe(true)
  }
})

test('手机直聊在连接状态旁显示项目名，不能用已脱敏的路径作项目名', () => {
  const phone: Room = {
    ...room,
    kind: 'dm',
    dmMemberId: '验收',
    project: { ...room.project!, root: '电脑上的项目' },
  }
  const { header, ids } = render(
    undefined,
    turns.map((e) => (['2', '5'].includes(e.id) ? e : { ...e, roomId: 'other' })),
    {},
    [phone],
    '',
    true,
  )
  expect(ids).toEqual(['2', '5'])
  expect(header).toContain('>验收</h1>')
  expect(header).toContain('账本 · main')
  expect(header).not.toContain('电脑上的项目')
})

test('跨项目入口、设置和同名项目跟随已保存称呼', () => {
  const master: Room = {
    chatVersion: 0,
    authoritySeq: 0,
    id: 'master',
    kind: 'assistant',
    name: '阿乔',
    leadId: '',
    createdAt: 0,
    coordinated: ['r'],
  }
  const { html, header } = render(undefined, [], {}, [
    master,
    { ...room, name: master.name, project: undefined },
  ])
  for (const label of [
    'aria-label="阿乔"',
    'title="跨项目"',
    'aria-label="项目 阿乔"',
    '由阿乔协调',
    '为阿乔选择角色',
  ])
    expect(html.includes(label), label).toBe(true)
  expect(header).toContain('阿乔设置')
  expect(header).toContain('>阿乔</h1>')
})

function namedButton(html: string, className: string, label: string, name: string) {
  const button = [...html.matchAll(/<button [^>]*>.*?<\/button>/gs)]
    .map((match) => match[0])
    .find(
      (b) => b.includes('class="' + className + '"') && b.includes('aria-label="' + label + '"'),
    )
  expect(button, className).toBeDefined()
  expect(button).toContain('title="' + label + '"')
  expect(button).toContain('class="truncate">' + name + '</span>')
  return button!.replace(/<[^>]+>/g, '')
}

const longNames = ['W'.repeat(32), '维'.repeat(32)]
test.each(longNames)('未选项目与成员时侧栏、页头和选择角色按钮保留长称呼与动作 %s', (name) => {
  const master: Room = {
    chatVersion: 0,
    authoritySeq: 0,
    id: 'master',
    kind: 'assistant',
    name,
    leadId: '',
    createdAt: 0,
  }
  const { html, header } = render(undefined, [], {}, [master])
  const link = html.match(/<button class="master-link".*?<\/button>/s)![0]
  expect(link).toContain('title="跨项目"')
  expect(link).toContain('aria-label="' + name + '"')
  expect(link).toContain('class="truncate" title="' + name + '">' + name + '</span>')
  expect(header).toContain('aria-label="' + name + '设置"')
  expect(header).toContain('>助理设置</span>')
  expect(namedButton(html, 'btn primary', '为' + name + '选择角色', name)).toBe(
    '为' + name + '选择角色',
  )
})

const userInput = {
  type: 'userInput' as const,
  entryId: 'x',
  requestId: 'request',
  prompt: {
    message: '请确认排期',
    canSteer: true,
    questions: [
      {
        id: 'when',
        question: '何时发布？',
        options: [
          { label: '周一', description: '工作日发布' },
          { label: '周六' },
        ],
      },
      {
        id: 'target',
        question: '选哪些平台？',
        multiple: true,
        allowText: true,
        required: false,
        options: [{ label: '手机' }, { label: '电脑' }],
      },
    ],
  },
}

test.each([false, true])('运行中的提问可点选、补充或用原输入框直接回复，手机 %s', (mobile) => {
  const row = turn('x', '产品经理', '执行', {
    status: 'running',
    result: '',
    actor: { name: '产品经理', version: 0, approval: 'auto_review' },
  })
  const { html } = render(undefined, [row], { x: { userInput } }, [room], '', mobile)
  expect(html).toContain('aria-label="回复产品经理"')
  expect(html).toContain('请确认排期')
  expect(html).toContain('工作日发布')
  expect(html.match(/type="radio"/g)).toHaveLength(2)
  expect(html.match(/type="checkbox"/g)).toHaveLength(2)
  expect(html).toContain('可多选')
  expect(html).toContain('选填')
  expect(html).toContain('aria-label="答复 2"')
  expect(html).not.toContain('aria-label="答复 1"')
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>答复并继续/)
  expect(html).toContain('等待回复')
  expect(html).toContain('placeholder="直接回复产品经理"')
  if (!mobile) expect(html).toContain('待回复')
})

test('只向当前收件人的运行中提问直接回复，换人或结束时恢复普通输入', () => {
  const row = turn('x', '实施', '执行', { status: 'running', result: '' })
  const live = { x: { userInput } }
  expect(render(undefined, [row], live).html).not.toContain('直接回复实施')
  const { html } = render(undefined, [{ ...row, status: 'done' }], live)
  expect(html).not.toContain('请确认排期')
  expect(html).not.toContain('待回复')
})

test('重载后沿用提问时的临时权限，有引用时不静默排队', () => {
  const row = turn('x', '产品经理', '执行', {
    status: 'running',
    result: '',
    actor: { name: '产品经理', version: 0, approval: 'user' },
  })
  const footer = (draft: Draft) =>
    render(undefined, [row], { x: { userInput } }, [room], '', false, '', false, draft)
      .html.split('<footer').at(-1)!
  const text = '周二'
  const plain = footer({ text })
  expect(plain).toContain('aria-label="执行权限 产品经理 请求批准"')
  expect(plain).toContain('aria-description="直接回复产品经理"')
  expect(plain).not.toContain('排队发送')
  const quoted = footer({ text, quote: { entryId: 'x', version: 1, part: 'text', text: '执行' } })
  expect(quoted).toContain('请先移除引用')
  expect(quoted).toMatch(/<button[^>]*aria-label="发送"[^>]*disabled/)
  expect(quoted).not.toContain('排队发送')
})

test('群内委派的提问只接收明确发给提问者的答复，不拦截群负责人或多人消息', () => {
  const group: Room = { ...room, kind: 'group', participants: members.map(m => m.id) }
  const row = turn('x', '实施', '执行', {
    status: 'running',
    result: '',
    actor: { name: '实施', version: 0, approval: 'auto_review' },
    sender: { memberId: '产品经理', name: '产品经理', entryId: 'lead' },
  })
  const footer = (draft: Draft) =>
    render(undefined, [row], { x: { userInput } }, [group], '', false, '', false, draft)
      .html.split('<footer').at(-1)!
  const one = { memberId: '实施', start: 0, end: 3, version: 0 }
  const two = { memberId: '验收', start: 4, end: 7, version: 0 }
  expect(footer({ text: '周二' })).not.toContain('直接回复')
  expect(footer({ text: '@实施 周二', mentions: [one] })).toContain('直接回复实施')
  expect(footer({ text: '@实施 @验收 周二', mentions: [one, two] })).not.toContain('直接回复')
})

test('已答复的问答保留在同一条消息中，位于最终输出上方', () => {
  const row = turn('x', '实施', '执行', {
    inputs: [{ question: '何时发布？', answer: '周二上午' }],
    result: '已安排',
  })
  const { html, ids } = render(undefined, [row])
  expect(ids).toEqual(['x'])
  expect(html).toMatch(/何时发布？.*?我的答复.*?周二上午.*?已安排/s)
  expect(html).not.toContain('答复并继续')
})

test('公开思考摘要在当前成员的执行过程里显示，不成为单独的群消息', () => {
  const row = turn('x', '实施', '执行', { status: 'running', result: '' })
  const { html, ids } = render(undefined, [row], {
    x: {
      steps: [
        {
          kind: 'summary',
          index: 0,
          at: 1,
          state: 'running',
          detail: '核对前面的决定。',
        },
      ],
    },
  })
  expect(ids).toEqual(['x'])
  expect(html).toContain('aria-label="思考摘要"')
  expect(html.match(/核对前面的决定。/g)).toHaveLength(1)
})

test.each(['running', 'stopping', 'failed', 'done'] as const)(
  '执行区域默认可见性和静默完成态 %s',
  (status) => {
    const row = turn('x', '实施', '执行', { status, stepCount: 1 })
    const { html } = render('实施', [row], {
      x: { steps: [{ kind: 'command', index: 0, at: 1, state: 'done', detail: 'rg test' }] },
    })
    expect(html).not.toMatch(/step-count|1 步|aria-label="完成"/)
    if (status === 'done') expect(html).not.toContain('aria-label="执行步骤"')
    else {
      expect(html).toContain('aria-label="收起执行过程"')
      expect(html).toContain('aria-label="执行步骤"')
      expect(html).toContain('rg test')
    }
  },
)

test('主动取消初始助理的身份后，空白页提供选择角色的入口，不展示无法投递的输入框', () => {
  const master: Room = {
    chatVersion: 0,
    authoritySeq: 0,
    kind: 'assistant',
    id: 'r',
    name: '小禾',
    createdAt: 0,
    leadId: '',
  }
  const { html } = render(undefined, [], {}, [master])
  expect.soft(html).toContain('为小禾选择角色')
  expect.soft(html).not.toContain('aria-label="发送"')
})

test('多聊天项目明确标示项目负责人，未委托的内置助理也能查阅项目', () => {
  const sibling: Room = { ...room, id: 'sibling', kind: 'dm', dmMemberId: '实施', chatVersion: 1 }
  const { header } = render(undefined, [], {}, [room, sibling])
  expect(header).toContain('aria-label="项目负责人"')
  expect(header).toContain('更换项目负责人')
  const master: Room = {
    chatVersion: 0,
    authoritySeq: 0,
    id: 'coordinator',
    kind: 'assistant',
    name: '小维',
    leadId: '验收',
    createdAt: 0,
  }
  const assistant = render(undefined, [], {}, [master, room])
  expect(assistant.header).toContain('可查阅全部项目')
  expect(assistant.header).not.toContain('未选项目')
})

test('新聊天入口跟着每个项目，独立聊天下方选择对象且项目负责人不变', () => {
  const own: Room = { ...room, id: 'own', kind: 'dm', dmMemberId: '实施', chatVersion: 1 }
  const { html } = render(undefined, [], {}, [room, own], '', false, 'own')
  expect(html).toContain('aria-label="在账本中新建聊天"')
  expect(html).toContain('aria-label="收件人 实施"')
  expect(html).toContain('aria-label="发起群聊"')
  expect(html).not.toContain('aria-label="为项目添加成员"')
  expect(html).not.toMatch(/仅本次|仅发本次|恢复发给|完成后交给谁复核|选择复核人/)
})

test('输入框下的角色和审批方式保留图标与菜单入口，文字右侧不再显示箭头', () => {
  const { html } = render()
  const recipient = html.match(/<button[^>]*class="recipient"[^>]*>.*?<\/button>/s)?.[0]
  const permission = html.match(/<button[^>]*class="permission-picker"[^>]*>.*?<\/button>/s)?.[0]
  expect(recipient).toContain('aria-haspopup="listbox"')
  expect(recipient).toContain('class="avatar')
  expect(permission).toContain('aria-haspopup="menu"')
  expect(permission).toContain('<svg')
  for (const button of [recipient, permission])
    expect(button).toMatch(/<span class="truncate">[^<]+<\/span><\/button>$/)
})

test('输入框直接显示当前成员的权限，桌面可以切换，未提供工具审批的程序不增加入口', () => {
  const lead = members[0]!
  const { driver, persona } = lead
  try {
    lead.persona = { instructions: '', version: 1, originalName: lead.name, approval: 'user' }
    expect(render().html).toContain('aria-label="执行权限 产品经理 请求批准"')
    lead.persona = undefined
    expect(render().html).toContain('aria-label="执行权限 产品经理 帮我批准"')
    expect(render(undefined, turns, {}, [room], '', true).html).not.toContain(
      'class="permission-picker"',
    )
    lead.driver = 'local'
    expect(render().html).not.toContain('aria-label="执行权限')
  } finally {
    lead.driver = driver
    lead.persona = persona
  }
})

test('普通群消息与答复是两次发言，交错时不把成员回复挪到用户提问的下面', () => {
  const group: Room = {
    ...room,
    kind: 'group',
    participants: members.map((m) => m.id),
    chatVersion: 1,
  }
  const entries = [
    turn('first', '产品经理', '当前进度？', { createdAt: 10, updatedAt: 40, result: '开发已完成' }),
    turn('next', '产品经理', '顺便看一下测试', {
      createdAt: 20,
      updatedAt: 50,
      result: '测试通过',
    }),
  ]
  const { html } = render(undefined, entries, {}, [group])
  expect(html).toMatch(/当前进度？[\s\S]*顺便看一下测试[\s\S]*开发已完成[\s\S]*测试通过/)
  expect(html.match(/data-quote-part="text"/g)).toHaveLength(2)
  expect(html.match(/data-quote-part="result"/g)).toHaveLength(2)
})
