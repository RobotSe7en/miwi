import assert from 'node:assert/strict'

export async function checkExecution({ page, capture, snapshot }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByLabel('消息', { exact: true })
  await page.setViewportSize({ width: 810, height: 650 })
  await button('在拾光中新建聊天').click()
  await button('收件人 Antigravity').click()
  await page.getByRole('option', { name: 'Codex', exact: true }).click()
  await input.fill('长步骤，等待中止')
  await button('发送').click()
  const list = page.locator('article[data-status=running] .steps')
  const command = list.locator('.step-toggle').filter({ hasText: 'git diff' })
  const atFoot = () =>
    list.evaluate((el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 2)
  await command.waitFor()
  assert.ok(await atFoot(), '新输出出现时自动跟随')
  const aligned = await command.evaluate((el) => {
    const row = el.closest('li'),
      duration = row.querySelector('.step-outcome')
    return (
      el.getBoundingClientRect().right + 4 <= duration.getBoundingClientRect().left &&
      row.scrollWidth <= row.clientWidth + 1 &&
      el.scrollWidth <= el.clientWidth + 1
    )
  })
  await capture('long-command')
  await command.click()
  const drawer = list.locator('.step-drawer')
  await drawer.getByText('检查结果保留在此处').waitFor()
  const fromStart = () =>
    drawer
      .locator('.step-output')
      .evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollTop === 0)
  assert.ok(await fromStart(), '展开已经结束的命令，从第一行读起')
  assert.match(
    await drawer.locator('.step-command').textContent(),
    /^\$ git diff -- .*form-15\.ts$/,
  )
  const saved = await list.evaluate((el) => el.scrollTop)
  await list.getByText('检查第 24 项', { exact: false }).waitFor()
  assert.equal(await list.evaluate((el) => el.scrollTop), saved, '新步骤不能打断已展开的命令')
  const latest = page.locator('.steps-latest')
  assert.match(await latest.innerText(), /node --test/)
  await capture('reading')
  await latest.click()
  assert.ok(await atFoot())
  const live = list.locator('li').filter({ hasText: 'node --test' })
  await live.locator('.step-toggle').click()
  const output = live.locator('.step-output')
  assert.ok(
    await output.evaluate(
      (el) => el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 2,
    ),
    '展开正在运行的命令时要能看到最新输出',
  )
  await output.evaluate((el) => {
    el.scrollTop = 0
  })
  await live.locator('.step-toggle').click()
  await input.fill('排队的另一条消息')
  await button('排队发送').click()
  await page.locator('article[data-status=queued]').waitFor()
  await button('停止').click()
  await page.locator('article[data-status=stopped]').waitFor()
  await page.locator('article[data-status=done]').waitFor()
  const { entries } = await snapshot()
  assert.deepEqual(
    entries.map((e) => e.status),
    ['stopped', 'done'],
  )
  assert.ok(!entries[0].result.includes('late'))
  await page.reload()
  const stopped = page.locator('article[data-status=stopped]')
  await stopped.locator('.progress-line').click()
  await stopped.locator('.steps li').nth(28).waitFor()
  assert.ok(
    await stopped.locator('.steps').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
  )
  await stopped.locator('.step-toggle').filter({ hasText: 'git diff' }).click()
  await stopped.getByText('检查结果保留在此处').waitFor()
  assert.ok(
    await stopped.locator('.step-output').evaluate((el) => el.scrollTop === 0),
    '回看历史输出应显示首行',
  )
  assert.ok(aligned, '长命令不得越过耗时列，展开箭头应一直可见')

  const log=page.getByRole('log')
  const jump=button('回到最新消息')
  await input.focus()
  await log.evaluate(el=>{el.scrollTop=44})
  await jump.waitFor()
  assert.equal(await page.locator('header .jump').count(),0,'阅读导航不属于标题栏')
  const checkPosition=async () => {
    const box=await jump.boundingBox()
    const main=await page.locator('main').boundingBox()
    const composer=await page.locator('.composer').boundingBox()
    const messages=await log.boundingBox()
    assert.ok(Math.abs(box.x+box.width/2-main.x-main.width/2)<2)
    assert.ok(box.y>=messages.y+messages.height && box.y+box.height<=composer.y,
      '回到最新应位于消息区和输入框之间，不遮挡内容')
    assert.ok(composer.y-box.y-box.height<=20)
  }
  await checkPosition()
  await capture('jump-history')
  await input.fill('边看边记\n'.repeat(4))
  await page.emulateMedia({colorScheme:'dark'})
  await page.setViewportSize({width:690,height:610})
  await checkPosition()
  await capture('jump-draft-dark')
  assert.equal(await log.evaluate(el=>el.scrollTop),44)
  await jump.click()
  await jump.waitFor({state:'hidden'})
  assert.ok(await input.evaluate(el=>el===document.activeElement),'阅读导航应保留输入焦点')
  assert.ok(await log.evaluate(el=>Math.abs(el.scrollHeight-el.scrollTop-el.clientHeight)<2))
}
