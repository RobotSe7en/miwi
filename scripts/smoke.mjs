import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'

const profile = await mkdtemp(join(tmpdir(), 'miwi-test-'))
let app
const errors = []
async function launch() {
  app = await _electron.launch({
    executablePath: process.env.MIWI_APP || electron,
    args: [
      ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
      '--disable-background-networking',
      '--user-data-dir=' + profile,
      ...(process.env.MIWI_APP ? [] : ['.']),
    ],
    timeout: 20000,
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByLabel('消息', { exact: true }).waitFor()
  return page
}
const capture = (page, name) =>
  process.env.MIWI_SHOTS
    ? page.screenshot({ path: join(process.env.MIWI_SHOTS, name + '.png') })
    : undefined

try {
  let page = await launch()
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const messages = () => page.getByLabel('消息', { exact: true })
  const card = (status, kind = 'task') =>
    page.locator('[data-kind="' + kind + '"][data-status="' + status + '"]')
  assert.equal(await page.title(), 'Miwi')
  await page.setViewportSize({ width: 1180, height: 800 })
  await capture(page, 'welcome')
  await click('制定方案')
  assert.match(await messages().inputValue(), /实施方案/)
  await messages().fill('')
  await click('复核代码')
  assert.match(await messages().inputValue(), /复核/)
  await messages().fill('')
  await click('试试 CSV 导出示例')
  await messages().press('Enter')
  await click('转为任务')
  await click('保存草稿')
  await click('编辑')
  await page.getByLabel('任务内容').fill('只导出筛选后的 CSV，保留中文表头，空结果仅显示表头。')
  await click('保存修改')
  await capture(page, 'draft')
  await click('批准并执行')
  await card('running').waitFor()
  await click('@Forge')
  await messages().fill('完成后请说明空数据时的处理方式。')
  await messages().press('Enter')
  await card('queued', 'chat').waitFor()
  await capture(page, 'queue')
  await click('撤回')
  await page.reload()
  await card('running').waitFor()
  await click('停止')
  await card('stopped').waitFor()
  await click('重新起草')
  await click('批准并执行')
  await card('review').waitFor()
  await click('接受')
  await card('accepted').waitFor()
  await click('新建任务')
  await page.getByLabel('任务内容').fill('中断后必须保留，不得重发')
  await click('保存草稿')
  await click('批准并执行')
  await card('running').waitFor()
  await app.close()
  page = await launch()
  await card('unknown').waitFor()
  assert.equal(await card('running').count(), 0)
  assert.equal(await card('accepted').count(), 1)
  await click('核对状态')
  await click('确认已停止')
  await card('unknown').waitFor({ state: 'detached' })
  await click('新建项目')
  await page.getByLabel('项目名称').fill('隔离的讨论')
  await click('创建项目')
  await page.getByLabel('主 Agent', { exact: true }).selectOption('forge')
  await messages().fill('@Sa')
  await messages().press('Enter')
  await messages().fill('新项目只发给 Sage')
  await messages().press('Enter')
  await card('done', 'chat').waitFor()
  assert.equal(await page.locator('article').count(), 1)
  assert.match(await card('done', 'chat').innerText(), /Sage/)
  assert.deepEqual(errors, [])
  console.log(
    'Electron passed: handoff, edit, approval, queue, reload, stop, retry, acceptance, restart, projects, routing',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
