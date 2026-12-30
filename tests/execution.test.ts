import { stepOutputLimit } from '../src/app/public.ts'
import { expect, test, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { SQLiteStore } from '../src/storage/sqlite.ts'
import { Execution } from '../src/app/execution.ts'
import { apply } from '../src/app/commands.ts'
import { stepsFor } from '../src/harnesses/shared/steps.ts'

test('列目录时只显示项目内的相对位置，保留项目根目录的含义', () => {
  const onStep = vi.fn()
  const step = stepsFor({ cwd: '/repo', onStep })
  for (const dir of ['/repo/src/ui', '/repo', '/repo/.ssh', '/other', '../private']) {
    step({ id: 'read', state: 'done', name: 'list_dir', input: { DirectoryPath: dir } })
  }
  expect(onStep.mock.calls.map(([event]) => event.files)).toEqual([
    ['src/ui'], ['.'], undefined, undefined, undefined,
  ])
})

test('只从当前测试工具的结果取数字。并行读取、普通命令和引用的命令不混入', () => {
  const onStep = vi.fn()
  const step = stepsFor({ cwd: '/repo', onStep })
  const output = 'SECRET\n# pass 4\n# fail 1'
  step({ id: 'test', state: 'running', name: 'Bash', command: 'git status --short && node --test' })
  step({ id: 'read', state: 'done', name: 'Read', output })
  step({ id: 'print', state: 'done', name: 'Bash', command: "echo 'node --test'", output })
  step({ id: 'docs', state: 'done', name: 'Bash', command: 'cat howto.md', output })
  step({ id: 'test', state: 'failed', output })
  expect(onStep.mock.calls.map(([step]) => step.summary).filter(Boolean)).toEqual([
    '4 项通过，1 项失败',
  ])
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('SECRET')
})

test('写文件后紧接的真实测试保留计数，文档中的命令、正文和未结束的文档不带出', () => {
  const onStep = vi.fn()
  const step = stepsFor({ cwd: '/repo', onStep, publicActivity: true })
  const write = "cat > stats.mjs <<'EOF'\n// FILE_BODY\nnode --test\nEOF"
  for (const command of [
    '/bin/zsh -lc "' + write + '\nnode --test stats.test.mjs\ngit status --short"',
    // Codex switches to single quotes before a JavaScript template literal.
    "/bin/zsh -lc \"cat > report.mjs <<'EOF'\nconst text = \"'`FILE_BODY`;\nEOF\nnode --test report.test.mjs'",
    write,
    write.slice(0, -3) + 'node --test stats.test.mjs',
  ])
    step({
      id: 't',
      kind: 'command',
      name: 'commandExecution',
      state: 'done',
      command,
      input: { command },
      output: 'ℹ pass 6\nℹ fail 0',
    })
  const rows = onStep.mock.calls.map(([s]) => s)
  for (const row of rows.slice(0, 2))
    expect(row).toMatchObject({ kind: 'command', counts: [{ passed: 6, failed: 0 }] })
  expect(rows.slice(2).every((s) => !s.counts)).toBe(true)
  expect(JSON.stringify(rows)).not.toContain('FILE_BODY')
})

test('同一工具重复通知只更新一行，并行工具按开始顺序展示。晚到通知不改终态', () => {
  const save = vi.fn()
  const log = new Execution(save)
  log.update({ id: 'a', kind: 'read', state: 'running', files: ['one.ts'] }, 10)
  log.update({ id: 'b', kind: 'command', state: 'running', detail: 'node --test' }, 11)
  log.update({ id: 'a', kind: 'read', state: 'running', files: ['one.ts'] }, 12)
  log.update({ id: 'b', state: 'failed', exitCode: 1 }, 14)
  log.update({ id: 'b', state: 'running' }, 16)
  log.update({ id: 'a', state: 'done' }, 19)
  expect(log.steps).toEqual([
    { index: 0, kind: 'read', files: ['one.ts'], at: 10, endedAt: 19, state: 'done' },
    {
      index: 1,
      kind: 'command',
      detail: 'node --test',
      at: 11,
      endedAt: 14,
      state: 'failed',
      exitCode: 1,
    },
  ])
  expect(save).toHaveBeenCalledTimes(4)
  expect(save.mock.calls[0]![0].state).toBe('running')
})

test('只记工作区内的文件、有限命令摘要和实际结果，工具参数、正文、密钥和机器路径不入记录', () => {
  const onStep = vi.fn()
  const step = stepsFor({ cwd: '/project', onStep })
  step({
    id: 'a',
    state: 'running',
    name: 'Read',
    input: { file_path: '/project/src/app.ts', text: 'SECRET' },
  })
  step({
    id: 'b',
    state: 'running',
    name: 'Bash',
    input: { command: "/bin/zsh -lc 'node --test'" },
  })
  step({
    id: 'c',
    state: 'running',
    kind: 'command',
    command: "curl -H 'Authorization: Bearer SECRET' https://example.com/a",
  })
  step({
    id: 'd',
    state: 'running',
    kind: 'edit',
    files: ['/private/name', '../../secret', '/project/.env', './src/b.ts'],
  })
  step({ id: 'e', state: 'done', kind: 'tool', name: 'send_to_agent', input: { text: 'SECRET' } })
  step({ id: 'f', state: 'running', name: 'Bash', input: { command: 'npm test --token=SECRET' } })
  step({
    id: 'g',
    state: 'running',
    name: 'Bash',
    input: { command: 'node -e "console.log(SECRET)"' },
  })
  const sent = onStep.mock.calls.map(([event]) => event)
  expect(sent[0]).toMatchObject({ kind: 'read', files: ['src/app.ts'] })
  expect(sent[1]).toMatchObject({ kind: 'command', detail: 'node --test' })
  expect(sent[3].files).toEqual(['src/b.ts'])
  expect(sent[4]).toMatchObject({ kind: 'delegate' })
  expect(JSON.stringify(sent)).not.toMatch(
    /SECRET|secret|private|project|Authorization|https:|\.env|console\.log/,
  )
})

test('执行明细单独增量保存，快照只含条数。重启可读，删除会话同时清除', () => {
  const directory = mkdtempSync(join(tmpdir(), 'wim-steps-'))
  const path = join(directory, 'test.db')
  let store = new SQLiteStore(path)
  try {
    store.transact('setup', (state) => ({
      ...state,
      revision: state.revision + 1,
      rooms: [...state.rooms, { id:'home',name:'独立会话',leadId:'',createdAt:0 }],
      entries: [
        {
          id: 'run',
          roomId: 'home',
          memberId: 'coder',
          text: 'test',
          createdAt: 1,
          updatedAt: 3,
          status: 'done',
          version: 3,
          result: 'ok',
          error: '',
        },
      ],
    }))
    const log = new Execution((step) => store.saveStep('run', step))
    log.update({ id: 'one', kind: 'command', detail: 'node --test', state: 'running' }, 1)
    log.update({ id: 'one', state: 'done', exitCode: 0 }, 3)
    log.update({ id: 'native', kind: 'thinking', detail: '核对实现', state: 'done' }, 4)
    expect(store.load().revision).toBe(1)
    const previous = new DatabaseSync(path, { readOnly: true })
    try {
      const row = previous.prepare('SELECT data FROM execution_steps WHERE entryId=? AND position=?').get('run', 1)
      expect(JSON.parse(String(row?.data))).toMatchObject({ kind: 'update', detail: '核对实现' })
    } finally {
      previous.close()
    }
    store.close()
    store = new SQLiteStore(path)
    expect(store.steps('run')).toEqual(log.steps)
    expect(store.load().entries[0]).toMatchObject({ version: 3, stepCount: 2 })
    expect(JSON.stringify(store.load())).not.toContain('node --test')
    store.transact('delete', (state) => ({
      ...apply(state, { type: 'deleteRoom', roomId: 'home' }, 'delete', 5),
      revision: state.revision + 1,
    }))
    expect(store.steps('run')).toEqual([])
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('开始事件有更具体的操作名，结束只含命令结果时保留文件读取语义', () => {
  const execution = new Execution(vi.fn())
  execution.update({ id: 'a', kind: 'read', state: 'running', files: ['index.ts'] })
  execution.update({ id: 'a', kind: 'command', state: 'done', exitCode: 0 })
  expect(execution.steps[0]).toMatchObject({ kind: 'read', files: ['index.ts'], state: 'done' })
})

test('耗时显示不过早进位，不产生 60 秒或空单位', async () => {
  const { duration } = await import('../src/ui/duration.ts')
  for (const [ms, expected] of [
    [0, '0 毫秒'],
    [999.9, '999 毫秒'],
    [1000, '1 秒'],
    [59999, '59 秒'],
    [60000, '1 分'],
    [61000, '1 分 1 秒'],
    [3599999, '59 分 59 秒'],
    [3600000, '1 小时'],
    [3661999, '1 小时 1 分'],
    [-1, '—'],
    [Infinity, '—'],
    [NaN, '—'],
  ] as const)
    expect(duration(ms)).toBe(expected)
})

test('保留单引号中的文件名，能识别空格，并忽略参数中的伪命令、重定向和敏感文件', () => {
  const onStep = vi.fn()
  const step = stepsFor({ cwd: '/work', onStep })
  for (const command of [
    'cat "src/some file.ts" && cat \'/work/src/名字.ts\'',
    'cat src/file.ts > private.txt',
    'cat src/file.ts | grep -i hello.txt',
    'cat "some; node --test" .env.local .npmrc .ssh/id_rsa src/foo.ts',
  ])
    step({ id: 'r', kind: 'command', command, state: 'done' })
  const rows = onStep.mock.calls.map(([s]) => s)
  expect(rows[0]).toMatchObject({ kind: 'read', files: ['src/some file.ts', 'src/名字.ts'] })
  expect(rows[1].files).toEqual(['src/file.ts'])
  expect(rows[2].files).toEqual(['src/file.ts'])
  expect(rows[3]).toMatchObject({ kind: 'read', files: ['src/foo.ts'] })
  expect(JSON.stringify(rows)).not.toMatch(/private|hello|test|ssh|npmrc|\.env/)
})

test('展示公开进度时，移除本机路径和明显凭据，避免把它们写入执行步骤', () => {
  const onStep = vi.fn()
  const step = stepsFor({ cwd: '/Users/jane/project', onStep })
  step({
    id: 'a',
    kind: 'update',
    state: 'done',
    message: '先读取 /Users/jane/project/roles.ts 再验证。',
  })
  step({ id: 'b', kind: 'update', state: 'done', message: 'Authorization: Bearer SECRET' })
  step({
    id: 'c',
    kind: 'update',
    state: 'done',
    message: '从 file:///Users/jane/private/token.txt 切换。',
  })
  expect(onStep.mock.calls[0]![0].detail).toContain('roles.ts')
  expect(JSON.stringify(onStep.mock.calls)).not.toMatch(/SECRET|jane|token.txt/)
})

test('多段命令保留后面的测试动作，文件名使用项目相对路径，其他正文与密钥不带出', () => {
  const onStep = vi.fn()
  const step = stepsFor({ cwd: '/work', onStep })
  for (const command of [
    'ls -la && (git status --short 2>/dev/null || true) && node --test',
    "/bin/zsh -lc 'cat /work/elapsed.mjs && cat elapsed.test.mjs'",
    'git --no-optional-locks status --short && git diff --check',
    "echo SECRET; curl --header='Authorization: SECRET' https://bad.example/SECRET && node --test",
    'cat .env /private/SECRET /work/src/a.ts',
    "echo 'node --test' > /private/SECRET",
  ])
    step({ id: 't', kind: 'command', state: 'done', command })
  const rows = onStep.mock.calls.map(([s]) => s)
  expect(rows[0].detail).toMatch(/ls -la.*git status --short.*node --test/)
  expect(rows[1]).toMatchObject({ kind: 'read', files: ['elapsed.mjs', 'elapsed.test.mjs'] })
  expect(rows[2].detail).toMatch(/git .*status --short.*git diff --check/)
  expect(rows[3].detail).toContain('node --test')
  expect(rows[4].files).toEqual(['src/a.ts'])
  expect(rows[5].detail).toBeUndefined()
  expect(JSON.stringify(rows)).not.toMatch(/SECRET|bad.example|\.env|\/private|\/work\//)
})

test('协作仅携带最初和最后一次实测的数字，不带工具文本或中间输出', () => {
  const log = new Execution(() => {})
  const accept = stepsFor({ cwd: '/repo', onStep: (event) => log.update(event) })
  for (const i of [0, 1, 2]) {
    accept({
      id: String(i),
      name: 'Bash',
      command: 'node --test',
      state: i === 2 ? 'done' : 'failed',
      output: 'SECRET\n# pass ' + (i + 1) + '\n# fail ' + (2 - i),
    })
  }
  accept({
    id: '2',
    state: 'done',
    name: 'Bash',
    command: 'node --test',
    output: '# pass 33\n# fail 50',
  })
  expect(log.checks).toEqual([
    { passed: 1, failed: 2 },
    { passed: 3, failed: 0 },
  ])
  expect(JSON.stringify(log.checks)).not.toContain('SECRET')
})

test('真实协作回归中，成功基线和最终成功之间的首次失败也要交给评审', () => {
  const log = new Execution(() => {})
  const accept = stepsFor({ cwd: '/repo', onStep: (event) => log.update(event) })
  for (const [id, passed, failed] of [
    ['before', 1, 0],
    ['red', 26, 35],
    ['fixing', 60, 1],
    ['green', 61, 0],
  ] as const) {
    accept({
      id,
      name: 'Bash',
      command: 'node --test',
      state: failed ? 'failed' : 'done',
      output: '# pass ' + passed + '\n# fail ' + failed,
    })
  }
  expect(log.checks).toEqual([
    { passed: 1, failed: 0 },
    { passed: 26, failed: 35 },
    { passed: 61, failed: 0 },
  ])
})

test('先跑单文件再跑全量时显示两份结果。交付保留末次计数，不能把不同轮次相加', () => {
  const log = new Execution(() => {})
  const step = stepsFor({ cwd: '/repo', onStep: (item) => log.update(item) })
  step({
    id: '1',
    name: 'Bash',
    state: 'done',
    command: 'node --test paths.test.mjs && node --test',
    output: [
      { type: 'text', text: 'SECRET\n# pass 9\n# fail 0' },
      { type: 'text', text: 'ℹ pass 16\nℹ fail 0' },
    ],
  })
  expect(log.steps[0]?.summary).toBe('9 项通过，0 项失败 → 16 项通过，0 项失败')
  expect(log.checks).toEqual([
    { passed: 9, failed: 0 },
    { passed: 16, failed: 0 },
  ])
  step({
    id: '2',
    name: 'Bash',
    state: 'done',
    command: 'node --test',
    output: '# pass 2\n# duration_ms 3\n# fail 5',
  })
  expect(log.steps[1]?.summary).toBeUndefined()
  expect(JSON.stringify(log.steps)).not.toContain('SECRET')
})
test('从常用测试命令提取已报告的计数，不把跳过的用例算成通过', () => {
  const log = new Execution(() => {})
  const step = stepsFor({ cwd: '/repo', onStep: (item) => log.update(item) })
  for (const [i, command, output] of [
    [1, 'pnpm test', ' Tests  1 failed | 11 passed | 3 skipped (15)\n Duration 1s'],
    [2, 'pnpm exec vitest run', '   Tests  14 passed (14)'],
    [3, 'python3 -m pytest -q', '2 failed, 8 passed, 3 skipped in 0.39s'],
    [4, 'pytest', '============ 2 passed in 0.07s ============'],
    [5, 'cat test.log', ' Tests  14 passed (14)'],
    [6, 'pnpm test', ' Tests  10 passed (2)'],
    [7, 'echo "pnpm test"', ' Tests  14 passed (14)'],
    [8, 'node --test', ' Tests  14 passed (14)'],
    [9, 'pytest -q', '2 passed, 1 error in 0.8s'],
  ] as const)
    step({ id: String(i), name: 'Bash', state: 'done', command, output })
  expect(log.steps.map((s) => s.summary)).toEqual([
    '11 项通过，1 项失败',
    '14 项通过，0 项失败',
    '8 项通过，2 项失败',
    '2 项通过，0 项失败',
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
  ])
})

test('并行工具增量不重传步骤，保留参数、文件和限长尾部，终态不可逆', () => {
  const saved = vi.fn()
  const delta = vi.fn()
  const log = new Execution(saved, delta)
  log.update({ id: 'a', kind: 'command', state: 'running', command: 'rg -n merge src/ui',
    files: ['a'], detail: 'rg' })
  log.update({ id: 'b', state: 'done' })
  log.update({ id: 'a', state: 'running', outputDelta: 'first', command: undefined, detail: undefined })
  expect(saved).toHaveBeenCalledTimes(2)
  expect(delta).toHaveBeenCalledWith(expect.objectContaining({ index: 0, offset: 0, delta: 'first' }))
  log.update({ id: 'a', state: 'running', outputDelta: 'a'.repeat(stepOutputLimit + 1) + 'last' })
  log.update({ id: 'a', state: 'running', files: ['b', 'a'] })
  log.update({ id: 'a', state: 'stopped', output: undefined, files: undefined })
  log.update({ id: 'a', state: 'running', outputDelta: 'late' })
  expect(log.steps[0]).toMatchObject({ index: 0, files: ['a','b'], command: 'rg -n merge src/ui',
    state: 'stopped', detail: 'rg', truncated: true, output: 'a'.repeat(stepOutputLimit - 4) + 'last' })
  expect(log.steps[0]).not.toHaveProperty('outputDelta')
})

test('可展开命令保留参数，清洗终端和敏感内容，限长在脱敏之后', () => {
  const log = new Execution(vi.fn())
  const send = stepsFor({ cwd: '/Users/dev/work', onStep: event => log.update(event) })
  const cmd = './node_modules/.bin/vitest run tests/execution.test.ts'
  send({ id:'a', name:'Bash', state:'running', command: "/bin/zsh -lc '" + cmd + "'" })
  send({ id:'a', state:'done', output: 'x'.repeat(stepOutputLimit + 200) +
    '\nold\r\x1b[32mcurrent\x1b[0m\x1b]0;HIDDEN\x07\t/Users/dev/work/foo.ts /tmp/HIDDEN\n' +
    'Authorization: Basic HIDDEN\nCookie: first=HIDDEN; other=HIDDEN\nAPI_KEY=HIDDEN --password "HIDDEN word"\n' +
    'sk-HIDDEN ghp_HIDDEN gho_HIDDEN github_pat_HIDDEN xoxb-HIDDEN AKIAHIDDEN1234567890 AIzaHIDDEN eyJHIDDEN.abc.def\n' +
    '-----BEGIN RSA PRIVATE KEY-----\nHIDDEN\n-----END RSA PRIVATE KEY-----\n Tests  5 passed (5)' })
  send({ id:'b', name:'shell', state:'done', command:'rg -n merge src/ui --token=HIDDEN https://user:HIDDEN@host .env.dev .ssh/key .aws/key .npmrc' })
  send({ id:'c', name:'bash', state:'done', command:'python <<EOF\nHIDDEN\nEOF' })
  send({ id:'d', name:'bash', state:'done', command:'rg ' + 'z'.repeat(3000) })
  expect(log.steps[0]).toMatchObject({ command:cmd, detail:cmd, truncated:true })
  expect(log.steps[0]?.output).toHaveLength(stepOutputLimit)
  expect(log.steps[0]?.output).toContain('current\tfoo.ts [本机路径]')
  expect(log.steps[1]?.detail).toContain('rg -n merge src/ui')
  expect(log.steps[3]!.command!.length).toBeLessThanOrEqual(2000)
  expect(log.steps[3]!.detail!.length).toBeLessThanOrEqual(160)
  expect(JSON.stringify(log.steps)).not.toMatch(/HIDDEN|old|Users|\.env|\.ssh|\.aws|\.npmrc|u001b/)
  expect(log.checks).toEqual([{ passed:5, failed:0 }])
})

test('跨分片凭据、私钥、协作结果、读取正文、差异与隐藏块不能进入实时事件', () => {
  const onStep = vi.fn()
  const send = stepsFor({ cwd:'/repo', onStep })
  for (const name of ['Read','Edit','send_to_agent','mcp__wim__read_delivery']) {
    send({ id:name, name, state:'running', input:{ command:'HIDDEN' } })
    send({ id:name, state:'running', outputDelta:'HIDDEN', message:'HIDDEN' })
    send({ id:name, state:'failed', output:'HIDDEN' })
  }
  send({ id:'b', name:'bash', state:'running', command:'npm test' })
  for (const outputDelta of ['API_KEY=', 'HIDDEN\n-----BEGIN PRIVATE KEY-----\n', 'HIDDEN\n', '-----END PRIVATE KEY-----\nvisible\n'])
    send({ id:'b', state:'running', outputDelta })
  send({ id:'b', state:'done', output:[{ type:'thinking', text:'HIDDEN' }] })
  expect(JSON.stringify(onStep.mock.calls)).toContain('visible')
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('HIDDEN')
})

test('连续长行越过尾部上限仍只传新字符，回车覆盖行不重复，切分的终端序列不外泄', () => {
  const stream = vi.fn()
  const log = new Execution(vi.fn(), stream)
  const send = stepsFor({cwd:'/repo', onStep: update => log.update(update)})
  send({id:'shell', state:'running', name:'bash', command:'rg -c merge src/ui'})
  const push = (outputDelta:string) => send({id:'shell',state:'running',outputDelta})
  push('x'.repeat(stepOutputLimit))
  push('1')
  push('2')
  expect(stream.mock.calls.at(-1)![0].delta).toBe('2')
  push('\nloading')
  push('\rfinished\n\x1b]title\n')
  push('HIDDEN\x07safe')
  expect(log.steps[0]?.command).toBe('rg -c merge src/ui')
  expect(log.steps[0]?.output?.endsWith('12\nfinished\nsafe')).toBe(true)
  expect(JSON.stringify(stream.mock.calls)).not.toContain('HIDDEN')
})

test('普通工具仅展示失败说明，带凭据的文件名、敏感文件读取和内联程序均不泄露', () => {
  const log = new Execution(vi.fn())
  const send = stepsFor({cwd:'/repo',onStep: update => log.update(update)})
  send({id:'remote',name:'lookup',state:'running'})
  send({id:'remote',state:'failed',output:'failed access_token=HIDDEN'})
  send({id:'a',name:'bash',state:'done',command:'cat .env.local',output:'HIDDEN'})
  send({id:'b',name:'bash',state:'done',command:'python -c "print(1); print(\'HIDDEN\')"'})
  send({id:'c',name:'bash',state:'done',command:'rg foo',output:'{"password":"HIDDEN","apiKey":"HIDDEN"}\n--cookie "session=HIDDEN; id=HIDDEN"\n'})
  send({id:'d',name:'Read',state:'done',files:['ghp_HIDDEN.txt']})
  expect(log.steps[0]?.output).toContain('failed')
  expect(JSON.stringify(log.steps)).not.toContain('HIDDEN')
})

test('分片引号、带空格本机路径、敏感文件和带认证的地址不暴露正文', () => {
  const onStep = vi.fn()
  const send = stepsFor({cwd:'/repo',onStep})
  send({ id:'test', name:'bash', state:'running', command:'rg -n data src' })
  for (const outputDelta of ['--password="first HIDDEN', ' last"\n', '"\/Users\/Some HIDDEN\/file"\n', 'https://HIDDEN:pass@host/a\n'])
    send({ id:'test', state:'running', outputDelta })
  send({id:'env',name:'bash',state:'running',command:'sed -n 1p .env.local'})
  send({id:'env',state:'done',output:'HIDDEN'})
  expect(JSON.stringify(onStep.mock.calls)).not.toContain('HIDDEN')
})

test('跨片终端标题不可吞掉同一行前文，私钥结束标记允许拆开', () => {
  const log = new Execution(vi.fn())
  const send = stepsFor({cwd:'/repo',onStep: event => log.update(event)})
  send({id:'c',state:'running',kind:'command',command:'npm test'})
  for (const outputDelta of ['start\x1b]title','HIDDEN\x07 end\n','-----BEGIN PRIVATE KEY-----\n','HIDDEN\n-----END PRI','VATE KEY-----\nOK'])
    send({id:'c',state:'running',outputDelta})
  expect(log.steps[0]?.output).toContain('start end')
  expect(log.steps[0]?.output).toContain('OK')
  expect(log.steps[0]?.output).not.toContain('HIDDEN')
})

test('同一工具重复报告启动时保留敏感标记、受控命令名和测试类型',()=>{
  const log = new Execution(()=>{})
  const event=stepsFor({cwd:'/repo',onStep:step=>log.update(step)})
  for(const [id,command] of [['restricted','rg value .env.local'],['test','node --test']] as const){
    event({id,state:'running',name:'Bash',command})
    event({id,state:'running',kind:'command',message:'正在汇总'})
    event({id,kind:'command',state:'done',output:id==='test'?'# pass 2\n# fail 1':'HIDDEN'})
  }
  expect(JSON.stringify(log.steps)).not.toContain('HIDDEN')
  expect(log.steps[1]).toMatchObject({command:'node --test',detail:'node --test',summary:'2 项通过，1 项失败'})
})

test('正常编译输出和查询 key、token 时保留上下文，显式密钥值仍隐藏',()=>{
  const log = new Execution(()=>{})
  const event=stepsFor({cwd:'/repo',onStep:step=>log.update(step)})
  event({id:'t', name:'Bash',state:'done', command:'rg key src && rg token tests',
    output:'Property key is missing\nUnexpected token export\nAPI_KEY=HIDDEN --token HIDDEN\nkey: HIDDEN'})
  expect(log.steps[0]?.command).toBe('rg key src && rg token tests')
  expect(log.steps[0]?.output).toContain('Property key is missing\nUnexpected token export')
  expect(log.steps[0]?.output).not.toContain('HIDDEN')
  event({id:'f',name:'Bash',state:'done',command:'cat Makefile',output:'HIDDEN'})
  expect(log.steps[1]).toMatchObject({kind:'read',files:['Makefile'],command:'cat Makefile'})
  expect(log.steps[1]?.output).toBeUndefined()
})

test('公开工具的补发参数、进度和最后结果保留在同一步，忽略晚到消息',()=>{
  const saved = vi.fn()
  const log = new Execution(saved)
  const send = stepsFor({cwd:'/repo',publicActivity:true,onStep:update=>log.update(update)})
  send({id:'a',state:'running',name:'list_items'})
  send({id:'b',state:'running',name:'Bash',input:{command:'node --test',timeout:500}})
  send({id:'a',state:'running',input:{limit:4,options:{color:'blue'}}})
  expect(saved.mock.calls.at(-1)?.[0].parameters).toContain('blue')
  send({id:'a',state:'running',message:'第一批'})
  send({id:'a',state:'running',message:'第一批'})
  send({id:'a',state:'running',message:'第二批'})
  send({id:'b',state:'done',output:'# pass 5\n# fail 0'})
  send({id:'a',state:'done',output:'查到四条'})
  send({id:'a',state:'running',message:'迟到'})
  expect(log.steps).toHaveLength(2)
  expect(log.steps[0]).toMatchObject({tool:'list_items',detail:'list_items',state:'done',output:'查到四条'})
  expect(log.steps[0]?.progressLog?.map(item=>item.text)).toEqual(['第一批','第二批'])
  expect(log.steps[1]?.parameters).toContain('500')
  expect(log.steps[1]?.summary).toContain('5 项通过')
})

test('群聊可读项目内的公开内容，参数、输出和进度先过滤凭据、私有块、私下交接与敏感文件',()=>{
  const onStep = vi.fn()
  const send = stepsFor({cwd:'/repo',publicActivity:true,onStep})
  send({id:'public',state:'done',name:'Read',input:{file_path:'/repo/test.txt'},output:'允许查看'})
  expect(onStep.mock.calls.at(-1)?.[0].output).toBe('允许查看')
  for (const path of ['/repo/.env','../outside','/Users/other/id_rsa','/repo/.ssh/config','/repo/keys.pem']) {
    send({id:path.split('/').length+'-private',state:'running',name:'Read',input:{path}})
    send({id:path.split('/').length+'-private',state:'done',output:'PRIVATE'})
  }
  send({id:'query',state:'done',name:'fetch',input:{url:'https://example.org/?token=PRIVATE',
    headers:{Authorization:'PRIVATE'}, nested:{access_token:'PRIVATE',text:'ok'}, _meta:'PRIVATE'},
    output:[{type:'thinking',text:'PRIVATE'},{type:'text',text:'{"sessionToken":"PRIVATE","count":4}'}]})
  send({id:'cmd',state:'done',name:'bash',input:{command:'python -c "print(\'PRIVATE\')"',env:{FOO:'PRIVATE'}}})
  send({id:'member',state:'done',name:'mention_member',input:{memberId:'dev',text:'PRIVATE'},output:'PRIVATE'})
  send({id:'body',state:'done',name:'read_project_chat',input:{chatId:'PRIVATE'},output:'PRIVATE'})
  expect(JSON.stringify(onStep.mock.calls)).not.toMatch(/PRIVATE|\/repo|\.env|\.ssh|Users/)
})


test('长工具输出在实时界面和回放使用同一个上限，最新快照可订正长日志', async()=>{
  const { merge }=await import('../src/ui/live.ts')
  let live:import('../src/ui/live.ts').Live={}
  const log=new Execution(
    step=>{live=merge(live,{entryId:'m',type:'step',step})},
    update=>{live=merge(live,{entryId:'m',...update})},
  )
  const send=stepsFor({cwd:'/repo',publicActivity:true,onStep:update=>log.update(update)})
  send({id:'try',state:'running',name:'shell',input:{command:'node check.mjs'}})
  const part='line 1\n'.repeat(6000)
  send({id:'try',state:'running',outputDelta:part})
  expect(live.steps?.[0]?.output).toBe(part)
  send({id:'try',state:'running',outputDelta:part})
  expect(live.steps?.[0]?.output).toHaveLength(65536)
  expect(live.steps?.[0]?.output).toEqual(log.steps[0]?.output)
  send({id:'try',state:'done',output:'finished'})
  expect(live.steps?.[0]?.output).toBe('finished')
  expect(live.steps?.[0]?.truncated).toBeFalsy()
})

test('成员工具只展示经校验的公开参数和回执，不显示交接正文',()=>{
  const log=new Execution(()=>{})
  const send=stepsFor({publicActivity:true,onStep:s=>log.update(s),group:{
    roster:'dev',memberIds:['dev'],describeCall:()=> '邀请群成员回复 → 开发',mention:vi.fn(),
  }})
  send({id:'handoff',state:'running',name:'mention_member',input:{memberId:'dev',text:'PRIVATE'}})
  send({id:'handoff',state:'done',output:'已发送给开发，对方会直接在群里回答。请结束本轮。'})
  expect(log.steps[0]?.parameters).toContain('开发')
  expect(log.steps[0]?.output).toContain('已发送给开发')
  expect(JSON.stringify(log.steps)).not.toContain('PRIVATE')
})

test('已确认的参数不会被空结束帧覆盖，结构化数据可以独立查阅',()=>{
  const log=new Execution(()=>{})
  const send=stepsFor({publicActivity:true,onStep:s=>log.update(s)})
  send({id:'find',name:'find_it',state:'running',input:{query:'test'}})
  send({id:'find',state:'done',input:{},output:{nested:{count:1},_meta:{unknown:'PRIVATE'}}})
  expect(log.steps[0]?.parameters).toContain('test')
  expect(log.steps[0]?.output).toContain('count')
  expect(JSON.stringify(log.steps)).not.toContain('PRIVATE')
})


test('工具的结构化结果脱敏后依然可复制为有效的 JSON', () => {
  const log = new Execution(() => {})
  const send = stepsFor({publicActivity:true, onStep: s => log.update(s)})
  send({id:'lookup',name:'lookup',state:'done',structured:{token:'PRIVATE',items:[1,2]}})
  const json = log.steps[0]?.output ?? ''
  expect(json).not.toContain('PRIVATE')
  expect(JSON.parse(json)).toMatchObject({items:[1,2]})
})
