import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { _electron } from 'playwright-core'
import electron from 'electron'

const temp = await mkdtemp(join(tmpdir(), 'rr-lead-'))
const repo = join(temp, 'project')
const profile = join(temp, 'profile')
const binary = process.env.MIWI_APP
const log = join(temp, 'netlog.json')
let app, page
const errors = []
async function launch() {
  app = await _electron.launch({
    executablePath: binary || electron,
    args: [
      ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
      '--log-net-log=' + log,
      '--user-data-dir=' + profile,
      ...(binary ? [] : ['.']),
    ],
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  if (process.env.MIWI_SHOTS) await page.setViewportSize({ width: 1200, height: 1040 })
  page.on('pageerror', (err) => errors.push(err.message))
  await page.getByLabel('消息', { exact: true }).waitFor()
}
const button = (name) => page.getByRole('button', { name, exact: true })
const send = (command) => page.evaluate((c) => window.room.dispatch(c), command)
const card = (role, status) =>
  page.locator('article[data-role="' + role + '"][data-status="' + status + '"]')
const capture = async (name) => {
  if (process.env.MIWI_SHOTS)
    await page.screenshot({ path: join(process.env.MIWI_SHOTS, name + '.png') })
}
try {
  await mkdir(repo)
  execFileSync('git', ['init', '-q', repo])
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Example',
      '-c',
      'user.email=example@localhost',
      'commit',
      '--allow-empty',
      '-qm',
      'base',
    ],
    { cwd: repo },
  )
  await launch()
  const args = [resolve('fixtures/native/csv.mjs'), join(temp, 'gate')]
  if (binary)
    args.push(
      resolve(
        dirname(binary),
        process.platform === 'darwin' ? '../Resources' : 'resources',
        'app/dist/host/tools.cjs',
      ),
    )
  const add = (name, model) =>
    send({
      type: 'addMember',
      name,
      driver: 'acp',
      model,
      canWrite: false,
      executable: process.execPath,
      args,
    })
  const leadId = await add('协调者', 'csv-lead')
  const designerId = await add('方案设计', 'csv-worker')
  const reviewerId = await add('代码复核', 'csv-worker')
  const roomId = await send({ type: 'createRoom', name: '导出模块', path: repo, leadId })
  await send({ type: 'roles', roomId, leadId, designerId, reviewerId })
  await button('导出模块').click()
  const origin = await send({
    type: 'chat',
    memberId: leadId,
    roomId,
    text: '请设计数据筛选方案，再单独复核空结果的行为。',
  })
  await page.getByText('已分别提交设计与复核草稿。').waitFor()
  await page.getByText('需要兼容旧版 CSV 吗？').waitFor()
  const design = await card('design', 'draft').getAttribute('data-entry-id')
  const review = await card('review', 'draft').getAttribute('data-entry-id')
  assert.notEqual(design, review)
  await capture('lead-drafts')
  await page.reload()
  await card('design', 'draft').waitFor()
  assert.equal(await card('review', 'draft').getAttribute('data-entry-id'), review)
  await card('design', 'draft').getByRole('button', { name: '编辑' }).click()
  await page.getByLabel('自动汇报').check()
  await button('保存修改').click()
  await card('design', 'draft')
    .getByText(/汇报状态与统计/)
    .waitFor()
  await card('design', 'draft').getByRole('button', { name: '批准并发送' }).click()
  await card('design', 'review').getByText('先筛选，再生成正文。').waitFor()
  await page.getByText('已收到只读任务状态。').waitFor()
  assert.equal(await card('review', 'draft').count(), 1)
  await card('review', 'draft').getByRole('button', { name: '批准并发送' }).click()
  await card('review', 'review').getByText('空结果应仅保留表头。').waitFor()
  await capture('lead-review')
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => {
      if (!url.startsWith('codex://new?path=') || url.includes('CSV')) throw Error('unexpected URL')
    }
  })
  await page
    .locator('[data-entry-id="' + origin + '"]')
    .getByRole('button', { name: '交给官方应用' })
    .click()
  await button('打开官方应用').click()
  await page.getByText('等待外部结果', { exact: true }).waitFor()
  await writeFile(join(repo, 'external.mjs'), 'export const outside = 1\n')
  const database = new DatabaseSync(join(profile, 'rooms.sqlite'), { readOnly: true })
  const row = (id) => database.prepare('SELECT * FROM entries WHERE id=?').get(id)
  assert.equal(row(design).originId, origin)
  assert.equal(row(review).memberId, reviewerId)
  assert.equal(row(design).memberId, designerId)
  assert.equal(row(review).worktree, null)
  const reports = database.prepare("SELECT * FROM entries WHERE id LIKE 'report-%'").all()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].memberId, leadId)
  assert.doesNotMatch(reports[0].text, /先筛选|空结果|CSV/)
  await button('带回结果').click()
  await page.getByLabel('外部结果', { exact: true }).fill('只带回已确认的说明。')
  await button('确认带回').click()
  await page.getByText('等待外部结果', { exact: true }).waitFor({ state: 'hidden' })
  assert.match(row(origin).diff, /external.mjs/)
  assert.equal(row(origin).status, 'done')
  await button('回复问题').click()
  assert.match(await page.getByLabel('消息', { exact: true }).inputValue(), /旧版 CSV/)
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url) => {
      if (url !== 'codex://threads/new') throw Error('path unexpectedly disclosed')
    }
  })
  await page
    .locator('[data-entry-id="' + origin + '"]')
    .getByRole('button', { name: '交给官方应用' })
    .click()
  await page.getByLabel('仅打开官方应用，不传目录').check()
  await button('打开官方应用').click()
  await page.getByText('等待外部结果', { exact: true }).waitFor()
  database.close()
  assert.deepEqual(errors, [])
  await app.close()
  app = undefined
  // Chromium's own network log covers Electron requests, not Node or vendor subprocesses.
  const { events } = JSON.parse(await readFile(log, 'utf8'))
  assert.ok(events.length)
  const remote = new Set(
    events
      .map((e) => e.params?.url)
      .filter((url) => /^https?:|^wss?:/i.test(url))
      .map((url) => new URL(url).origin),
  )
  if (remote.size)
    console.log([
      ...new Set(
        events
          .map((e) => e.params?.url)
          .filter((url) => /^https?:/i.test(url))
          .map((url) => new URL(url).pathname),
      ),
    ])
  console.log('Chromium NetLog HTTP/WebSocket origins during offline handoff:', [...remote])
  assert.equal(remote.size, 0)
  console.log(
    'Electron: two real ACP tool requests → separate approved read-only jobs, durable IDs, scoped report, question, external handoff and recheck passed (offline fixture).',
  )
} catch (error) {
  if (page && !page.isClosed()) console.error((await page.locator('body').innerText()).slice(-1700))
  throw error
} finally {
  await app?.close()
  await rm(temp, { recursive: true, force: true })
}
