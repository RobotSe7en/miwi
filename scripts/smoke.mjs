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
  await click('任务')
  await page.getByRole('heading', { name: '还没有任务' }).waitFor()
  await click('对话')
  await click('接入主控')
  await page.getByRole('button', { name: '保存并设为主控' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await messages().fill('@')
  await messages().press('ArrowUp')
  await messages().press('Tab')
  await page.getByRole('button', { name: '收件人 Forge' }).waitFor()
  await click('恢复发给主 Agent')
  await click('制定方案')
  assert.match(await messages().inputValue(), /实施方案/)
  const height = (await messages().boundingBox()).height
  await click('展开编辑器')
  assert.ok((await messages().boundingBox()).height > height)
  await click('收件人 Sage')
  await messages().press('Escape')
  await page.getByRole('listbox').waitFor({ state: 'hidden' })
  assert.ok((await messages().boundingBox()).height > height)
  await messages().press('Escape')
  assert.equal((await messages().boundingBox()).height, height)
  assert.match(await messages().inputValue(), /实施方案/)
  await messages().fill('')
  await click('复核代码')
  assert.match(await messages().inputValue(), /复核/)
  await messages().fill('')
  await click('更多指令')
  await click('试试 CSV 导出示例')
  await messages().press('Enter')
  await click('转为任务')
  await click('保存草稿')
  await click('编辑')
  await page.getByLabel('任务内容').fill('只导出筛选后的 CSV，保留中文表头，空结果仅显示表头。')
  await click('保存修改')
  await click('任务')
  assert.equal(await page.locator('article[data-kind=chat]').count(), 0)
  await card('draft').waitFor()
  await click('对话')
  await card('done', 'chat').waitFor()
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
  await messages().fill('用于检查滚动的长消息\n'.repeat(40))
  await messages().press('Enter')
  await card('done', 'chat').nth(1).waitFor()
  await page.getByRole('log').evaluate((log) => {
    log.scrollTop = 0
  })
  await page.getByRole('button', { name: '回到最新消息' }).waitFor()
  await messages().fill('继续讨论')
  await messages().press('Enter')
  await card('done', 'chat').nth(2).waitFor()
  await page.waitForFunction(() => {
    const log = document.querySelector('[role=log]')
    return log.scrollHeight - log.scrollTop - log.clientHeight < 3
  })
  await click('新建项目')
  await page.getByLabel('项目名称').fill('新成员主控')
  await click('创建项目')
  await click('接入主控')
  await page.getByLabel('接入方式').selectOption('local')
  await page.getByLabel('模型', { exact: true }).fill('offline-example')
  await click('保存并设为主控')
  await page.getByRole('button', { name: '收件人 Ollama' }).waitFor()
  assert.equal(await page.getByRole('button', { name: '@Forge', exact: true }).count(), 0)
  await click('@Ollama')
  await page.getByRole('button', { name: '恢复发给主 Agent' }).waitFor()
  await page.getByLabel('主 Agent', { exact: true }).selectOption('')
  await click('新建项目')
  assert.equal(await page.getByLabel('主控成员').inputValue(), '')
  await click('取消')
  // Open a long existing project. History should grow only on demand.
  const last = await page.evaluate(async () => {
    const roomId = await window.room.dispatch({
      type: 'createRoom',
      name: '历史对话',
      leadId: 'sage',
    })
    const ids = await Promise.all(
      Array.from({ length: 80 }, (_, i) =>
        window.room.dispatch({
          type: 'draft',
          roomId,
          memberId: 'forge',
          text: '历史草稿 ' + i,
        }),
      ),
    )
    return ids.at(-1)
  })
  await click('历史对话')
  await page.locator('[data-entry-id="' + last + '"]').waitFor()
  const count = await page.locator('article').count()
  assert.ok(count < 80 && count > 0)
  await page.getByRole('log').evaluate((el) => {
    el.scrollTop = 0
  })
  await page.getByRole('button', { name: '回到最新消息' }).waitFor()
  const anchor = page.getByText('历史草稿 ' + (80 - count), { exact: true })
  const top = (await anchor.boundingBox()).y
  await click('加载更早的消息')
  assert.equal(await page.locator('article').count(), 80)
  assert.ok(Math.abs((await anchor.boundingBox()).y - top) < 2)
  await click('回到最新消息')
  assert.deepEqual(errors, [])
  console.log(
    'Electron passed: handoff, edit, approval, queue, reload, stop, retry, acceptance, restart, projects, routing',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
