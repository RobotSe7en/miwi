import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import electron from 'electron'
import { _electron, chromium, webkit, devices } from 'playwright-core'

const dir = await mkdtemp(join(tmpdir(), 'rr-phone-'))
const cert = join(dir, 'cert.pem'),
  key = join(dir, 'key.pem')
const button = (page, name) => page.getByRole('button', { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
const errors = []
const track = (page) => {
  page.setDefaultTimeout(11000)
  page.on('pageerror', (err) => errors.push(err.message))
}
let app, desktop, page, browser
try {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  const temp = createServer()
  temp.listen(0, '127.0.0.1')
  await once(temp, 'listening')
  const origin = 'https://127.0.0.1:' + temp.address().port
  temp.close()
  await once(temp, 'close')
  const packaged = process.env.MIWI_APP
  app = await _electron.launch({
    executablePath: packaged || electron,
    args: [
      ...(process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : []),
      '--disable-background-networking',
      '--user-data-dir=' + join(dir, 'profile'),
      ...(packaged ? [] : ['.']),
    ],
  })
  desktop = await app.firstWindow()
  track(desktop)
  await app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] })
    },
    [cert, key, cert, key],
  )
  await field(desktop, '消息').waitFor()
  const repo = join(dir, 'sample')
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
  const send = (command) => desktop.evaluate((c) => window.room.dispatch(c), command)
  const roomId = await send({ type: 'createRoom', path: repo, name: '报表工具', leadId: 'sage' })
  await send({ type: 'chat', roomId: 'demo', memberId: 'sage', text: '仅原项目可见' })
  await button(desktop, '报表工具').click()
  await button(desktop, '连接手机').first().click()
  for (const device of ['iPhone 13', 'Pixel 7']) {
    const ios = device.startsWith('iPhone')
    const useWebkit = ios && process.env.MIWI_WEBKIT
    browser = useWebkit
      ? await webkit.launch()
      : await chromium.launch({ executablePath: process.env.CHROMIUM })
    const ctx = await browser.newContext({ ...devices[device], ignoreHTTPSErrors: true })
    page = await ctx.newPage()
    track(page)
    await field(desktop, '公网地址').fill(origin)
    await button(desktop, '选择证书链').click()
    await button(desktop, '选择私钥').click()
    await button(desktop, '开启连接').click()
    const url = await field(desktop, '手机连接地址').inputValue()
    assert.equal(new URL(url).origin, origin)
    const get = (route) => ctx.request.get(origin + route, { timeout: 3000 })
    const post = (route, data) => ctx.request.post(origin + route, { headers: { Origin: origin }, data })
    assert.equal((await get('/api/events')).status(), 403)
    assert.equal((await get('/api/status')).status(), 403)
    assert.equal((await get('/index.html')).status(), 404)
    for (const route of ['/icon-192.png', '/icon-512.png', '/app.webmanifest', '/sw.js'])
      assert.equal((await get(route)).status(), 200)
    await page.goto(url)
    assert.equal(await page.title(), 'Miwi')
    await page
      .locator('#pin')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor()
    assert.equal(page.url(), origin + '/')
    assert.equal(
      await page.locator('#pin').textContent(),
      await desktop.locator('.pair-code').textContent(),
    )
    assert.equal((await get('/api/events')).status(), 403)
    assert.equal((await post('/api/pair', { invite: new URL(url).hash.slice(1) })).status(), 403)
    const cookie = (await ctx.cookies()).find((c) => c.name === 'rr')
    assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict')
    await button(desktop, '允许配对').click()
    await field(page, '消息').waitFor()
    const previous = page
    page = await ctx.newPage()
    track(page)
    await page.goto(origin)
    await field(page, '消息').waitFor()
    await previous.getByText(/此项目已在另一个窗口打开/).waitFor()
    await previous.close()
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    assert.ok(await fits())
    if (process.env.MIWI_SHOTS && ios)
      await page.screenshot({ path: join(process.env.MIWI_SHOTS, 'phone-start.png') })
    await button(page, '展开侧栏').click()
    await button(page, '@Forge').click()
    await button(page, '收件人 Forge').waitFor()
    assert.ok(await field(page, '消息').evaluate((el) => document.activeElement === el))
    await button(page, '恢复发给主 Agent').click()
    await button(page, '收件人 Sage').waitFor()
    await button(page, '任务').click()
    if (ios) await button(page, '返回对话').click()
    else {
      await page.locator('[data-kind="task"][data-status="accepted"]').first().waitFor()
      assert.equal(await page.locator('[data-kind="chat"]').count(), 0)
      await button(page, '对话').click()
    }
    assert.ok(await fits())
    for (const command of [
      { type: 'createRoom', name: 'unexpected' },
      { type: 'chat', memberId: 'sage', roomId: 'demo', text: 'forbidden' },
      { type: 'apply', roomId, entryId: 't', version: 1 },
    ]) {
      assert.equal(
        (await post('/api/dispatch', { requestId: crypto.randomUUID(), command })).status(),
        403,
      )
    }
    assert.equal(await page.getByText('仅原项目可见', { exact: true }).count(), 0)
    const message = ios ? '筛选结果为空时，如何保留中文表头？' : '请帮我核对一下 CSV 中的中文表头。'
    await field(page, '消息').fill('@Forge ' + message)
    await button(page, '发送').click()
    await desktop.getByText(message, { exact: true }).waitFor()
    await page.locator('[data-kind="chat"][data-status="done"]').filter({ hasText: message }).waitFor()
    assert.match(await page.locator('article').filter({ hasText: message }).first().innerText(), /Forge/)
    await page.reload()
    await page.getByText(message, { exact: true }).waitFor()
    await button(page, '新建任务').click()
    await field(page, '任务内容').fill('导出选中的记录，保留中文表头。')
    assert.ok(await fits())
    if (process.env.MIWI_SHOTS && ios)
      await page.screenshot({ path: join(process.env.MIWI_SHOTS, 'phone-task.png'), animations: 'disabled' })
    await button(page, '保存草稿').click()
    await button(page, '批准并执行').click()
    await desktop.locator('[data-kind="task"][data-status="running"]').waitFor()
    await button(page, '接受').click()
    await desktop.locator('[data-kind="task"][data-status="accepted"]').first().waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (process.env.MIWI_SHOTS)
      await page.screenshot({
        path: join(process.env.MIWI_SHOTS, ios ? 'iphone.png' : 'android.png'),
      })
    if (ios) await button(desktop, '停止共享').click()
    else {
      // A real child process speaks the Codex fixture protocol to the host.
      const memberId = await send({
        type: 'addMember',
        name: '本地协议测试',
        driver: 'codex',
        canWrite: true,
        executable: process.execPath,
        args: [resolve('fixtures/native/protocol.mjs'), 'codex', 'write'],
      })
      const entryId = await send({ type: 'draft', roomId, memberId, text: '更新导出工具' })
      await send({ type: 'approve', roomId, entryId, version: 1 })
      await button(page, '仅允许本次').waitFor()
      await page.reload()
      await button(page, '仅允许本次').waitFor()
      assert.match(await page.locator('.permission').innerText(), /export.mjs/)
      await button(page, '仅允许本次').click()
      await desktop.locator('[data-entry-id="' + entryId + '"][data-status="review"]').waitFor()
      await button(page, '断开连接').click()
    }
    await page.getByText(/连接已结束/).waitFor()
    await button(desktop, '开启连接').waitFor()
    await assert.rejects(get('/api/status'))
    assert.deepEqual(errors, [])
    console.log(
      device,
      useWebkit ? 'WebKit' : 'Chromium',
      'passed on loopback TLS: invitation, consent, scopes, direct chat, reconnect, approval, acceptance, revocation',
    )
    await browser.close()
  }
} catch (err) {
  console.error(errors)
  for (const view of [page, desktop])
    if (view && !view.isClosed())
      console.error(
        (
          await view
            .locator('body')
            .innerText({ timeout: 1000 })
            .catch(() => '')
        ).slice(-450),
      )
  throw err
} finally {
  await browser?.close()
  await app?.close()
  await rm(dir, { recursive: true, force: true })
}
