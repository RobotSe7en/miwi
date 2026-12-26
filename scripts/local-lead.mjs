// Uses two installed Ollama model profiles and a temporary Electron profile.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright-core'
import electron from 'electron'
import assert from 'node:assert/strict'
const [lead, reviewer = lead] = process.argv.slice(2)
if (!lead) throw Error('请指定支持工具调用的本机模型和可选的复核模型')
const root = await mkdtemp(join(tmpdir(), 'rr-local-lead-'))
const binary = process.env.MIWI_APP
const app = await _electron.launch({
  executablePath: binary || electron,
  args: [
    ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
    '--user-data-dir=' + root,
    ...(binary ? [] : ['.']),
  ],
})
const page = await app.firstWindow()
try {
  const send = (command) => page.evaluate((c) => window.room.dispatch(c), command)
  await page.getByLabel('消息', { exact: true }).waitFor()
  const add = (name, model) => send({ type: 'addMember', name, driver: 'local', model, canWrite: false })
  const leadId = await add('Coordinator', lead)
  const reviewerId = await add('Checker', reviewer)
  const roomId = await send({ type: 'createRoom', name: '本机评审', leadId })
  await send({ type: 'roles', roomId, leadId, reviewerId })
  await page.getByRole('button', { name: '本机评审', exact: true }).click()
  const origin = await send({
    type: 'chat',
    memberId: leadId,
    roomId,
    text: 'Use propose_task exactly once with only two arguments. Set role to review. Set text to Review the CSV header. Do not include taskId or memberId. Do not do the review yourself.',
  })
  await page
    .locator('[data-entry-id="' + origin + '"]:is([data-status=done],[data-status=failed])')
    .waitFor({ timeout: 160000 })
  const draft = page.locator('article[data-role=review][data-status=draft]')
  assert.equal(await draft.count(), 1)
  const id = await draft.getAttribute('data-entry-id')
  assert.match(await draft.innerText(), /Checker/)
  console.log('Lead created a pending review for Checker:', id)
  await draft.getByRole('button', { name: '编辑' }).click()
  await page.getByLabel('自动汇报').check()
  await page.getByRole('button', { name: '保存修改' }).click()
  await draft.getByText(/汇报状态与统计/).waitFor()
  await draft.getByRole('button', { name: '批准并发送' }).click()
  const result = page.locator('[data-entry-id="' + id + '"][data-status=review]')
  await result.waitFor({ timeout: 120000 })
  const report = page.locator('[data-entry-id="report-' + id + '"][data-status=done]')
  await report.waitFor({ timeout: 120000 })
  assert.equal(await page.locator('article[data-kind=task]').count(), 1)
  console.log('Real local lead → structured proposal → approval → local review → single report passed')
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(-1150))
  throw error
} finally {
  await app.close()
  await rm(root, { recursive: true, force: true })
}
