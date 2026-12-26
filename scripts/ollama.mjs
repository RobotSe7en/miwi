// Optional local-model acceptance test. Uses only an existing model and a disposable repo.
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { _electron } from 'playwright-core'
import electron from 'electron'
import assert from 'node:assert/strict'
const model = process.argv[2]
if (!model) throw Error('请指定本机 Ollama 模型名')
const root = await mkdtemp(join(tmpdir(), 'rr-ollama-'))
const repo = join(root, 'sample')
await mkdir(repo)
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=Example', '-c', 'user.email=example@localhost', ...args], {
    cwd: repo,
  }).toString()
git('init', '-q', '-b', 'main')
const source = 'export function add(a, b) { return a - b }'
const file = join(repo, 'math.mjs')
await writeFile(file, source + '\n')
git('add', 'math.mjs')
git('commit', '-qm', 'sample')
const head = git('rev-parse', 'HEAD')
const app = await _electron.launch({
  executablePath: process.env.MIWI_APP || electron,
  args: [
    ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
    '--user-data-dir=' + join(root, 'profile'),
    ...(process.env.MIWI_APP ? [] : ['.']),
  ],
})
try {
  const page = await app.firstWindow()
  await page.getByLabel('消息', { exact: true }).waitFor()
  const send = (command) => page.evaluate((c) => window.room.dispatch(c), command)
  const memberId = await send({
    type: 'addMember',
    driver: 'local',
    model,
    name: 'Local coder',
    canWrite: true,
  })
  const roomId = await send({ type: 'createRoom', path: repo, name: 'Math', leadId: memberId })
  await page.getByRole('button', { name: 'Math', exact: true }).click()
  console.log(await page.evaluate((id) => window.room.probe(id), memberId))
  const text =
    'Correct the arithmetic bug in add(). The entire file math.mjs is one line:\n' +
    source +
    '\nUse paths --- a/math.mjs and +++ b/math.mjs and a single @@ -1 +1 @@ hunk. Return a unified diff only. The hunk must contain exactly two lines starting with -export and +export. Do not repeat the function on another line.'
  const entryId = await send({ type: 'draft', roomId, memberId, text })
  const row = page.locator('[data-entry-id="' + entryId + '"]')
  await row.getByRole('button', { name: '批准并执行' }).click()
  await page.locator('[data-status="failed"],[data-status="review"]').waitFor({ timeout: 300000 })
  assert.equal(await row.getAttribute('data-status'), 'review')
  assert.equal(await readFile(file, 'utf8'), source + '\n')
  await row.getByRole('button', { name: '接受', exact: true }).click()
  await row.getByRole('button', { name: '应用变更' }).click()
  await page.getByRole('button', { name: '确认应用' }).click()
  await row.getByRole('button', { name: '清理工作区' }).waitFor()
  assert.match(await readFile(file, 'utf8'), /return a\s*\+\s*b/)
  assert.equal(git('rev-parse', 'HEAD'), head)
  console.log('Real model → reviewed diff → explicit apply passed')
} finally {
  await app.close()
  await rm(root, { recursive: true, force: true })
}
