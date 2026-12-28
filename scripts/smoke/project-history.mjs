import assert from 'node:assert/strict'

export async function checkProjectHistory({ page, snapshot, dispatch, request, roomId, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const highlighted = () =>
    page.evaluate(() =>
      Array.from(CSS.highlights.get('wim-passage') || [], (r) => r.toString()).join(''),
    )
  const done = async (id) => {
    for (let i = 0; i < 250; i++) {
      const item = (await snapshot()).entries.find((e) => e.id === id)
      if (item?.status === 'done') return
      if (item?.status === 'failed') throw Error(item.error)
      await page.waitForTimeout(40)
    }
    throw Error('未能取得协议答复')
  }
  await button('在拾光中新建聊天').click()
  await button('收件人 Antigravity').waitFor()
  const id = (await snapshot()).rooms.find((r) => r.chat).id
  const source = await dispatch({
    type: 'chat',
    roomId,
    memberId: 'installed-codex',
    contact: true,
    text: '发布清单由我整理。验收改到周五上午十点，麻烦你留好时间。',
  })
  await done(source)
  await input.fill('之前和 Codex 商量过的验收时间定在什么时候？')
  await input.press('Enter')
  await page.getByText('你和 Codex 确认的验收时间是周五上午十点。', { exact: true }).waitFor()
  const answer = (await snapshot()).entries.find((e) => e.roomId === id)
  await done(answer.id)
  const steps = await request({ type: 'steps', entryId: answer.id })
  assert.deepEqual(
    steps.map((s) => s.detail),
    ['list_project_chats', 'search_project_messages', 'read_project_chat'],
  )
  assert.equal(steps[2].sources[0].entryId, source)
  assert.ok(!JSON.stringify(steps).includes('发布清单'), '执行记录不能复制单聊原文')
  await button('展开执行过程').click()
  const link = page.getByRole('button', { name: /查看原文.*Codex/u })
  await link.waitFor({ timeout: 2500 })
  await input.fill('再确认一下参与者')
  assert.equal(
    await page.locator('aside .thread').filter({ hasText: '项目聊天' }).count(),
    0,
    '只有一份联系人的单聊时显示实际去向，不显示空项目聊天',
  )
  await button('与 Codex 的单聊').waitFor({ timeout: 1800 })
  await capture('project-history')
  await link.click()
  await page.locator('#entry-' + source).waitFor()
  assert.ok(await page.evaluate(() => CSS.highlights.has('wim-passage')))
  await capture('project-source')
  await page.getByRole('button', { name: /^返回 /u }).click()
  await link.waitFor()
  assert.equal(await input.inputValue(), '再确认一下参与者')
  const hit = page.getByRole('button', { name: /定位匹配.*Codex/ })
  assert.equal(await hit.count(), 1, '只有一个匹配结果时，可以直接返回原消息')
  await hit.click()
  await page.locator('#entry-' + source).waitFor()
  assert.equal(await highlighted(), '周五上午')
  await capture('project-hit')
  await page.getByRole('button', { name: /^返回 /u }).click()
  await link.waitFor()
  assert.equal(await input.inputValue(), '再确认一下参与者')
  await input.fill('找出提到验收时间的聊天')
  await input.press('Enter')
  await page.getByText('我找到了提及验收时间的几条消息。', { exact: true }).waitFor()
  await page.locator('article').last().getByRole('button', { name: '展开执行过程' }).click()
  await page
    .locator('article')
    .last()
    .getByRole('button', { name: /搜索项目消息.*条匹配/ })
    .click()
  const links = page
    .locator('article')
    .last()
    .getByRole('button', { name: /定位匹配/ })
  assert.ok((await links.count()) >= 2)
  await capture('project-matches')
  const direct = links.filter({ hasText: 'Codex 的单聊' })
  assert.equal(await direct.count(), 2)
  assert.ok(await direct.filter({ hasText: '我 · 发布清单' }).isVisible())
  await direct.filter({ hasText: '我 · 发布清单' }).click()
  await page.locator('#entry-' + source).waitFor()
  assert.equal(await highlighted(), '验收')
  await page.getByRole('button', { name: /^返回 /u }).click()
  const search = page.getByRole('searchbox')
  await search.fill('与 Codex 的单聊')
  await search.press('Enter')
  await page.locator('#entry-' + source).waitFor({ timeout: 2000 })
  assert.equal(await page.locator('h1:visible').first().innerText(), 'Codex')
  await input.fill('再核对一下周五的安排')
  await input.press('Enter')
  await page.locator('article .body-text').filter({ hasText: '再核对一下周五的安排' }).waitFor()
  const sent = (await snapshot()).entries.at(-1)
  assert.equal(sent.memberId, 'installed-codex')
  assert.ok(sent.post?.contact)
  await done(sent.id)
  assert.equal(
    await button('与 Codex 的单聊').count(),
    0,
    '当前成员行已直达同一份单聊，无须再显示一行',
  )
  await button('拾光').click()
  assert.equal(await button('拾光').getAttribute('aria-expanded'), 'false')
  await button('拾光').click()
  assert.equal(await page.locator('h1:visible').first().innerText(), 'Codex')
  await button('连接手机').first().click()
  await page.getByRole('heading', { name: '连接手机' }).waitFor()
  assert.equal(await page.locator('.identity strong:visible').innerText(), '项目聊天')
  await capture('project-sharing')
  await button('返回聊天').click()
  const other = await dispatch({
    type: 'chat',
    roomId,
    memberId: 'installed-agy',
    contact: true,
    text: '先讨论新的验收标准。',
  })
  await done(other)
  await search.fill('成员单聊')
  const matches = page.getByRole('option')
  assert.equal(await matches.count(), 2)
  await matches.filter({ hasText: 'Antigravity' }).click()
  await page.locator('#entry-' + other).waitFor()
  assert.equal(await page.locator('#entry-' + source).count(), 0)
  await button('收件人 Antigravity').waitFor()
  await page.locator('aside .thread').filter({ hasText: '之前和 Codex' }).click()
  await button('与 Codex 的单聊').waitFor()
  await button('与 Antigravity 的单聊').waitFor()
  await capture('project-contacts')
  await button('与 Antigravity 的单聊').click()
  await page.locator('#entry-' + other).waitFor()
}

export async function checkProjectDraft({ page, roomId, dispatch, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await button('拾光').click()
  await input.fill('留给项目负责人的内容')
  const source = await dispatch({
    type: 'chat',
    roomId,
    memberId: 'installed-codex',
    contact: true,
    text: '私下确认周五安排',
  })
  await button('在拾光中新建聊天').click()
  await button('与 Codex 的单聊').waitFor()
  const main = button('项目聊天')
  await main.waitFor()
  assert.match(await main.innerText(), /草稿/)
  assert.doesNotMatch(await button('与 Codex 的单聊').innerText(), /草稿/)
  await capture('project-contact-draft')
  const search = page.getByRole('searchbox')
  await search.fill('项目聊天')
  const options = page.getByRole('option')
  assert.equal(await options.count(), 1)
  assert.match(await options.first().innerText(), /项目聊天/)
  await capture('project-contact-search')
  await search.press('Enter')
  assert.equal(await input.inputValue(), '留给项目负责人的内容')
  await button('收件人 Antigravity').waitFor()
  await page.locator('aside .thread').filter({ hasText: '新聊天' }).first().click()
  await button('与 Codex 的单聊').click()
  await page.locator('#entry-' + source).waitFor()
  assert.equal(await input.inputValue(), '')
  await main.click()
  assert.equal(await input.inputValue(), '留给项目负责人的内容')
  await button('收件人 Antigravity').waitFor()
}
