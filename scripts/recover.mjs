// Kill only the isolated test profile's Miwi utility process. No production data or account.
import { strict as assert } from 'node:assert'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { _electron } from 'playwright-core'
import electron from 'electron'
const profile = await mkdtemp(join(tmpdir(), 'rr-recovery-'))
const binary = process.env.MIWI_APP
let app
async function launch() {
  const start = performance.now()
  app = await _electron.launch({
    executablePath: binary || electron,
    args: [
      ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
      '--disable-background-networking',
      '--user-data-dir=' + profile,
      ...(binary ? [] : ['.']),
    ],
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  await page.getByLabel('消息', { exact: true }).waitFor()
  const elapsed = Math.round(performance.now() - start)
  const processes = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((p) => ({ pid: p.pid, name: p.name, rss: p.memory.workingSetSize })),
  )
  console.log(
    'Ready in ' +
      elapsed +
      ' ms, process working sets sum ' +
      Math.round(processes.reduce((n, p) => n + p.rss, 0) / 1024) +
      ' MiB (shared pages counted multiple times)',
  )
  if (process.platform === 'linux') {
    const sizes = await Promise.all(
      processes.map(async ({ pid }) => {
        const usage = await readFile('/proc/' + pid + '/smaps_rollup', 'utf8').catch(() => '')
        return Number(/^Pss:\s+(\d+)/m.exec(usage)?.[1])
      }),
    )
    if (sizes.every(Number.isFinite))
      console.log('Linux PSS ' + Math.round(sizes.reduce((a, b) => a + b, 0) / 1024) + ' MiB')
  }
  const worker = processes.find((p) => p.name === 'Miwi Tasks')
  assert.ok(worker)
  return { page, worker }
}
try {
  const { page, worker } = await launch()
  const send = (c) => page.evaluate((c) => window.room.dispatch(c), c)
  const id = await send({ type: 'draft', roomId: 'demo', memberId: 'forge', text: '受控中断' })
  await send({ type: 'approve', entryId: id, roomId: 'demo', version: 1 })
  await page.locator('article[data-status=running]').waitFor()
  process.kill(worker.pid, 'SIGKILL')
  await page.locator('article[data-status=unknown]').waitFor()
  const replacement = await app.evaluate(
    ({ app }) => app.getAppMetrics().find((p) => p.name === 'Miwi Tasks')?.pid,
  )
  assert.ok(replacement && replacement !== worker.pid)
  await page.getByRole('button', { name: '核对状态' }).click()
  await page.getByRole('button', { name: '确认已停止' }).click()
  await page.locator('article[data-status=stopped]').waitFor()
  await app.close()
  const { page: again } = await launch()
  await again.evaluate(() =>
    window.room.dispatch({
      type: 'chat',
      roomId: 'demo',
      memberId: 'forge',
      text: '普通消息',
      direct: true,
    }),
  )
  await again.locator('article[data-kind=chat][data-status=done]').waitFor()
  assert.equal(await again.locator('article[data-kind=task]').count(), 1)
  assert.equal(await again.locator('article[data-kind=task][data-status=stopped]').count(), 1)
  console.log(
    'Crash, automatic host restart, manual reconciliation, stop, relaunch and chat without task replay passed',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
