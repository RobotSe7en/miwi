import { install } from '../fixtures/native/install.mjs'
import { execFileSync } from 'node:child_process'
// Kill only the isolated test profile's wim utility process. No production data or account.
import { strict as assert } from 'node:assert'
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { _electron } from 'playwright-core'
import electron from 'electron'
const profile = await mkdtemp(join(tmpdir(), 'wim-recovery-'))
const binary = process.env.WIM_APP
const bin = join(profile, 'bin')
let app
async function launch() {
  const start = performance.now()
  app = await _electron.launch({
    env: { ...process.env, WIM_AGENT_PATH: bin },
    executablePath: binary || electron,
    args: [
      ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
      '--disable-background-networking',
      ...(process.platform==='darwin'?['--use-mock-keychain']:[]),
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
  const worker = processes.find((p) => p.name === 'wim Agent Host')
  assert.ok(worker)
  return { page, worker }
}
try {
  await install(bin, 'codex')
  const repo = join(profile, 'repo')
  execFileSync('git', ['init', '-q', repo])
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '--allow-empty',
      '-qm',
      'base',
    ],
    { cwd: repo },
  )
  const { page, worker } = await launch()
  const send = (c) => page.evaluate((c) => window.room.dispatch(c), c)
  const roomId = await send({
    type: 'createRoom',
    path: repo,
    name: '恢复检查',
    leadId: 'installed-codex',
  })
  await send({type:'setScope',roomId:'coordinator',projects:[roomId]})
  await send({type:'chat',roomId:'coordinator',memberId:'installed-codex',text:'跨项目恢复'})
  await page.locator('.relay-line').click()
  const turn = page.locator('article')
  await turn.getByText('已收到权限矩阵。', { exact: true }).waitFor()
  process.kill(worker.pid, 'SIGKILL')
  await turn.getByText('待核对', { exact: true }).waitFor()
  await turn.getByText(/无法确认上次任务的结果/).waitFor()
  assert.equal(await page.locator('article').count(), 1)
  await page.getByRole('button',{name:'小维',exact:true}).click()
  await page.locator('.relay-line').filter({hasText:'待核对'}).click()
  const replacement = await app.evaluate(
    ({ app }) => app.getAppMetrics().find((p) => p.name === 'wim Agent Host')?.pid,
  )
  assert.ok(replacement && replacement !== worker.pid)
  await page.getByRole('button', { name: '手动确认已停止…', exact:true }).click()
  await page.getByRole('button', { name: '确认已停止', exact:true }).click()
  await page.locator('article[data-status=stopped]').waitFor()
  await page.getByLabel('消息', { exact: true }).fill('重启后不应出现的草稿')
  await app.close()
  assert.ok(!(await readdir(profile)).some(name => name.startsWith('drafts.bin')))
  const { page: again } = await launch()
  await again.locator('article[data-status=stopped]').waitFor()
  assert.equal(await again.getByLabel('消息', { exact: true }).inputValue(), '')
  await again.getByLabel('消息', { exact: true }).fill('普通消息')
  await again.getByLabel('消息', { exact: true }).press('Enter')
  await again.locator('article[data-status=done]').waitFor()
  assert.equal(await again.locator('article').count(), 2)
  assert.equal(await again.locator('article[data-status=stopped]').count(), 1)
  console.log(
    'Agent host recovery passed. No replay, original turn retained, new message delivered. Offline protocol only.',
  )
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
