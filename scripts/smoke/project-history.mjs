import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export async function checkProjectHistory({ page, snapshot, dispatch, request, roomId, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const member = (name) => page.locator('.project-person').filter({ hasText: name })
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
  const id = (await snapshot()).rooms.find((r) => r.chat).id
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
  assert.equal(await button('与 Codex 的单聊').count(), 0)
  assert.equal(await member('Codex').count(), 1)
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
  assert.equal(await button('与 Codex 的单聊').count(), 0)
  assert.equal(await button('与 Antigravity 的单聊').count(), 0)
  await capture('project-contacts')
  await member('Antigravity').click()
  await page.locator('#entry-' + other).waitFor()
  // Two real conversations with the same person must still be reachable.
  const separate = await dispatch({
    type:'chat',roomId:id,memberId:'installed-agy',contact:true,text:'先讨论参与人',
  })
  await done(separate)
  await page.locator('aside .thread').filter({ hasText: '之前和 Codex' }).click()
  await member('Antigravity').click()
  await page.locator('#entry-' + separate).waitFor()
  assert.equal(await page.locator('#entry-' + other).count(), 0)
  await button('与 Antigravity 的单聊').click()
  await page.locator('#entry-' + other).waitFor()
  assert.equal(await page.locator('#entry-' + separate).count(), 0)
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
  await page.locator('header h1').filter({ hasText: '新聊天' }).waitFor()
  const contact = page.locator('.project-person').filter({hasText:'Codex'})
  const main = button('项目聊天')
  await main.waitFor()
  assert.match(await main.innerText(), /草稿/)
  assert.equal(await contact.locator('.draft-dot').count(), 0)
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
  await button('在拾光中新建聊天').click()
  await page.locator('header h1').filter({ hasText: '新聊天' }).waitFor()
  await contact.click()
  await page.locator('#entry-' + source).waitFor()
  assert.equal(await input.inputValue(), '')
  // Leaving the empty editor leaves only the original project and its draft.
  await button('拾光').click()
  assert.equal(await input.inputValue(), '留给项目负责人的内容')
  await button('收件人 Antigravity').waitFor()
}

export async function checkEmptyChat({ page, root, roomId, dispatch, snapshot, capture, beforeDispatch }) {
  const button = name => page.getByRole('button',{ name,exact:true })
  const input = page.getByRole('textbox',{ name:'消息',exact:true })
  const leadId = 'installed-agy'
  await dispatch({type:'setTeam',roomId,leadId,team:[{memberId:leadId}]})
  await button('拾光').click()
  const lead = page.locator('.project-person').filter({hasText:'Antigravity'})
  const history = page.locator('aside .thread')
  await lead.click()
  await input.fill('先讨论项目目标')
  await input.press('Enter')
  await page.locator('article[data-status=done]').waitFor()
  const original = page.locator('article').filter({hasText:'先讨论项目目标'})
  const counts = () => {
    const db = new DatabaseSync(join(root,'rooms.sqlite'),{readOnly:true})
    try {
      return ['rooms','chats','entries','receipts'].map(table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n)
    } finally {
      db.close()
    }
  }
  const before = counts()
  const start = async () => {
    await button('在拾光中新建聊天').click()
    await page.locator('header h1').filter({hasText:'新聊天'}).waitFor()
    assert.equal(await history.count(),0)
    assert.equal(await lead.count(),1)
    assert.match(await lead.innerText(),/项目负责人/)
    assert.equal(await page.locator('article').count(),0)
    assert.equal(await input.inputValue(),'')
    assert.deepEqual(counts(),before,'打开空白编辑区不写入数据库')
  }
  await start()
  await capture('empty-chat')
  await lead.click()
  await original.waitFor()
  await start()
  await button('收件人 Antigravity').click()
  await page.getByRole('option',{name:'Codex',exact:true}).click()
  await input.fill('还没有发送的想法')
  await button('新聊天').waitFor()
  await lead.click()
  await original.waitFor()
  assert.match(await history.innerText(),/草稿/)
  await button('新聊天').click()
  await button('收件人 Codex').waitFor()
  assert.equal(await input.inputValue(),'还没有发送的想法')
  await input.fill('')
  assert.equal(await history.count(),0)
  assert.deepEqual(counts(),before,'选择收件人、编辑和清空草稿不写入数据库')
  await button('收件人 Codex').click()
  await page.getByRole('option',{name:'Antigravity',exact:true}).click()
  await input.fill('先讨论排期')
  beforeDispatch.set('chat',()=>{ throw Error('模拟发送失败') })
  await input.press('Enter')
  await page.getByRole('alert').filter({hasText:'模拟发送失败'}).waitFor()
  assert.deepEqual(counts(),before,'首次发送失败不能留下空聊天')
  assert.equal(await input.inputValue(),'先讨论排期')
  beforeDispatch.delete('chat')
  await input.press('Enter')
  await page.locator('article[data-status=done]').waitFor()
  const state = await snapshot()
  assert.equal(state.rooms.length,before[0]+1)
  assert.equal(state.entries.length,before[2]+1)
  assert.notEqual(state.entries.at(-1).roomId,roomId)
  assert.equal(await history.innerText(),'先讨论排期')
  await lead.click()
  await original.waitFor()
  await button('先讨论排期').click()
  assert.equal(await original.count(),0)
  assert.equal(await history.count(),1)
}
