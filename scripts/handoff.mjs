import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'

const temp = await mkdtemp(join(tmpdir(), 'miwi-handoff-'))
const repo = join(temp, '报表工具')
const source = join(repo, 'export.mjs')
const gate = join(temp, 'release-worker')
const git = (...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim()
const worktrees = () =>
  git('worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
const errors = []
const binary = process.env.MIWI_APP
const fixture = [resolve('fixtures/native/csv.mjs'), gate]
if (binary)
  fixture.push(
    resolve(
      dirname(binary),
      process.platform === 'darwin' ? '../Resources' : 'resources',
      'app/dist/host/tools.cjs',
    ),
  )
let app, page
try {
  await mkdir(repo)
  await writeFile(
    source,
    [
      'export function csv(rows, selected) {',
      "  const body = rows.map(row => row.join(','))",
      "  return ['姓名,城市', ...body].join('\\n')",
      '}',
      '',
    ].join('\n'),
  )
  git('init', '-qb', 'main')
  git('add', 'export.mjs')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=miwi@example.test',
    'commit',
    '--no-gpg-sign',
    '-qm',
    'Initial CSV exporter',
  )
  const head = git('rev-parse', 'HEAD')

  app = await _electron.launch({
    executablePath: binary || electron,
    args: [
      ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
      '--disable-background-networking',
      '--user-data-dir=' + join(temp, 'profile'),
      ...(binary ? [] : ['.']),
    ],
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByLabel('消息', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1240, height: 900 })
  // Only OS pickers are replaced. File validation, IPC and Git use the application paths.
  await app.evaluate(
    ({ dialog }, { repo, source }) => {
      dialog.showOpenDialog = async ({ properties }) => ({
        canceled: false,
        filePaths: [properties.includes('openDirectory') ? repo : source],
      })
    },
    { repo, source },
  )

  const field = (name) => page.getByLabel(name, { exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const task = (status) => page.locator('[data-kind="task"][data-status="' + status + '"]')
  const capture = (name) =>
    process.env.MIWI_SHOTS
      ? page.screenshot({ path: join(process.env.MIWI_SHOTS, name + '.png') })
      : undefined

  for (const [name, model] of [
    ['方案设计', 'csv-lead'],
    ['开发执行', 'csv-worker'],
  ]) {
    await click('添加成员')
    await field('接入方式').selectOption('acp')
    await field('成员名称').fill(name)
    await field('模型').fill(model)
    await field('可执行文件').fill(process.execPath)
    await field('启动参数').fill(fixture.join('\n'))
    if (model === 'csv-worker') await field('允许接收实施任务').check()
    await click('保存成员')
    await button('@' + name).waitFor()
  }
  await click('方案设计 成员信息')
  await click('检测连接')
  await page.getByText(/ACP v1.*支持续接/).waitFor()
  await click('检测能力')
  await page.getByRole('status').filter({ hasText: '外部程序' }).waitFor()
  await click('关闭')
  await click('新建项目')
  assert.equal(
    await field('主控成员').locator('option:checked').textContent(),
    '方案设计 · 自定义 ACP · csv-lead',
  )
  await click('选择目录')
  await button('更换目录').waitFor()
  await field('主控成员').selectOption({ label: '方案设计 · 自定义 ACP · csv-lead' })
  await click('创建项目')
  await page.getByRole('heading', { name: '报表工具' }).waitFor()
  await click('项目设置')
  await field('执行成员').selectOption({ label: '开发执行 · 自定义 ACP · csv-worker' })
  await click('保存设置')
  await click('更多指令')
  await click('试试 CSV 导出示例')
  await field('消息').press('Enter')
  await task('draft')
    .getByText(/修复 CSV 导出/)
    .waitFor()
  assert.equal(await page.locator('[data-kind="task"]').count(), 1)
  const entryId = await task('draft').getAttribute('data-entry-id')
  await click('编辑')
  const proposed = await field('任务内容').inputValue()
  assert.match(proposed, /修复 CSV 导出/)
  assert.equal(await field('自动汇报').isChecked(), false)
  await field('验收条件').fill('三个用例均通过。')
  await field('任务内容').fill(proposed + '补充三项回归测试。')
  await page.getByRole('dialog').getByRole('button', { name: '添加文件内容' }).click()
  await page.waitForFunction(() =>
    document.querySelector('dialog textarea')?.value.includes('文件 export.mjs'),
  )
  await field('自动汇报').check()
  assert.equal(await field('回传结果正文').isChecked(), false)
  await click('保存修改')
  await task('draft')
    .getByText(/三个用例均通过/)
    .waitFor()
  await task('draft')
    .getByText(/补充三项回归测试/)
    .waitFor()

  // A second view approving the original revision cannot start the edited task.
  await assert.rejects(
    page.evaluate(
      (entryId) =>
        window.room.dispatch({
          type: 'approve',
          entryId,
          roomId: localStorage.getItem('lastRoom'),
          version: 1,
        }),
      entryId,
    ),
    /记录已更新/,
  )
  assert.equal(worktrees().length, 1)
  await click('批准并执行')
  await task('running').waitFor()
  await field('消息').fill('数据量很大时，后续怎么改成流式导出？')
  await field('消息').press('Enter')
  await page.getByText(/本次任务保持原范围/).waitFor()
  await task('running').waitFor()
  await capture('git-parallel')
  await writeFile(gate, 'ready')
  await task('review').waitFor()
  await page.getByText('两个文件待验收，尚未收到测试结果。').waitFor()
  assert.equal(worktrees().length, 2)
  const worktree = await button('打开工作区').getAttribute('title')
  assert.ok(existsSync(join(worktree, 'export.test.mjs')))
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(await button('应用变更').count(), 0)

  await page.emulateMedia({ colorScheme: 'dark' })
  await click('查看差异')
  const diff = await page.locator('pre.diff').textContent()
  assert.match(diff, /\+  const body = rows\.filter\(selected\)/)
  assert.match(diff, /diff --git a\/export\.test\.mjs/)
  await capture('git-ui')
  await click('跳到 export.test.mjs')
  assert.ok(await page.locator('pre.diff').evaluate((el) => el.scrollTop > 0))
  assert.equal(await page.locator('pre.diff').textContent(), diff)
  await click('完成')
  await page.emulateMedia({ colorScheme: 'light' })
  await click('发送复核')
  await click('附上原任务')
  await click('附上差异')
  assert.ok((await field('复核内容').inputValue()).includes(diff.trimEnd()))
  await click('发送给复核成员')
  await page.getByText(/复核完成。/).waitFor()
  await click('运行测试')
  await page
    .getByRole('dialog')
    .getByText(/node --test/)
    .waitFor()
  await click('确认运行')
  await task('review')
    .getByText(/测试结果/)
    .waitFor()
  const testReport = page
    .locator('[data-kind="chat"]')
    .filter({ hasText: '两个文件待验收，已收到核实的测试结果。' })
  await testReport.waitFor()
  await testReport.getByRole('button', { name: '关联任务 #' + entryId.slice(0, 6) }).click()
  await click('接受')
  await task('accepted').waitFor()
  assert.equal(git('status', '--porcelain'), '')
  await click('应用变更')
  assert.equal(await page.locator('pre.diff').textContent(), diff)
  await click('确认应用')
  await button('清理工作区').waitFor()

  // Verify the applied files in the target repository, independently of any reported status.
  const result = execFileSync(
    process.execPath,
    ['--test', '--test-reporter=tap', 'export.test.mjs'],
    {
      cwd: repo,
      encoding: 'utf8',
    },
  )
  for (const title of ['筛选', '中文表头', '空结果']) assert.ok(result.includes(' - ' + title))
  assert.match(result, /# pass 3\b/)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('diff', '--cached'), '')
  assert.equal(git('diff', '--name-only'), 'export.mjs')
  await click('清理工作区')
  await click('确认清理')
  await button('清理工作区').waitFor({ state: 'detached' })
  assert.equal(worktrees().length, 1)
  assert.ok(!existsSync(worktree))

  // A revised draft can reuse selected evidence, without inheriting report authorization.
  await click('重新起草')
  await task('draft').getByRole('button', { name: '编辑' }).click()
  assert.equal(await field('自动汇报').isChecked(), false)
  await click('附上测试')
  await click('附上差异')
  assert.match(await field('任务内容').inputValue(), /上一轮测试[\s\S]+上一轮差异/)
  await click('取消')
  await click('放弃草稿')
  await task('stopped').waitFor()

  // A model name shared by multiple members requires an explicit recipient.
  await page.evaluate(
    (executable) =>
      window.room.dispatch({
        type: 'addMember',
        name: '候选成员',
        driver: 'acp',
        executable,
        model: 'csv-lead',
        canWrite: false,
      }),
    process.execPath,
  )
  await button('@候选成员').waitFor()
  await field('消息').fill('@未绑定成员 请核对')
  await field('消息').press('Enter')
  await page.getByText('未匹配，请选择收件人').waitFor()
  assert.equal(await button('发送').isDisabled(), true)
  await field('消息').fill('@csv-lead 保留原文')
  await field('消息').press('Enter')
  assert.equal(
    await page.getByRole('listbox').getByRole('option').filter({ hasText: '候选成员' }).count(),
    1,
  )
  assert.equal(await button('发送').isDisabled(), true)
  await page.getByRole('listbox').getByRole('option').filter({ hasText: '方案设计' }).click()
  assert.equal(await field('消息').inputValue(), '保留原文')
  await button('收件人 方案设计').waitFor()
  await field('消息').fill('')
  await button('恢复发给主 Agent').click()
  await field('主 Agent').selectOption('sage')
  await click('预览交接')
  const summary = await field('交接摘要').inputValue()
  assert.match(summary, /数据量很大时/)
  assert.doesNotMatch(summary, /保留原文|复核完成|测试结果|export\.mjs/)
  await field('交接摘要').fill('已核对三项 CSV 要求。')
  await click('切换并发送')
  await page
    .locator('[data-kind="chat"][data-status="done"]')
    .filter({ hasText: '已核对三项 CSV 要求。' })
    .waitFor()
  await field('主 Agent').selectOption('')
  await button('收件人 未指定').waitFor()
  await field('消息').fill('@Sage 后续讨论')
  await field('消息').press('Enter')
  await page
    .locator('[data-kind="chat"][data-status="done"]')
    .filter({ hasText: '后续讨论' })
    .waitFor()
  await button('收件人 Sage').waitFor()
  await click('项目设置')
  await page.getByText('数据与隐私', { exact: true }).click()
  await click('删除项目')
  await click('确认删除')
  await button('报表工具').waitFor({ state: 'detached' })
  assert.ok(existsSync(source))
  assert.deepEqual(errors, [])
  console.log(
    'Electron + offline ACP passed: MCP draft, stale approval, parallel chat, summary, diff, review, apply, 3 CSV tests, cleanup, mentions, lead handover and project removal. HEAD and index unchanged.',
  )
} catch (error) {
  if (page && !page.isClosed())
    console.error(
      await page
        .locator('body')
        .innerText({ timeout: 1500 })
        .catch(() => page.url()),
    )
  throw error
} finally {
  await app?.close()
  await rm(temp, { recursive: true, force: true })
}
