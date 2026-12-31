import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export async function checkProjectHistory({ page, project, roomId, dispatch, snapshot, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const memberId = 'installed-codex'
  const dm = await dispatch({
    type: 'createRoom',
    name: '拾光',
    fromRoomId: roomId,
    memberId,
    dm: true,
    path: project,
  })
  await button('拾光').click()
  await page.locator('.project-person').filter({ hasText: 'Codex' }).click()
  const source = await dispatch({
    type: 'chat',
    roomId: dm,
    memberId,
    text: '验收时间定在周五上午十点。发布清单由我整理',
  })
  await page.locator('#entry-' + source + '[data-status=done]').waitFor()
  await button('在拾光中新建聊天').click()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await button('收件人 Antigravity').waitFor()
  await input.fill('之前和 Codex 商量过的验收时间是什么？')
  await input.press('Enter')
  await page.getByText('你和 Codex 确认的验收时间是周五上午十点。', { exact: true }).waitFor()
  assert.equal(await page.locator('#entry-' + source).count(), 0)
  const { entries } = await snapshot()
  assert.notEqual(entries[1].roomId, dm)
  const search = page.getByRole('searchbox')
  await search.fill('周五上午十点')
  assert.equal(
    await page.locator('aside').getByRole('option').count(),
    0,
    '私信正文不能进入侧栏索引',
  )
  await search.fill('Codex')
  const hit = page.locator('aside').getByRole('option').filter({ hasText: '单聊' })
  await hit.first().click()
  await page.locator('#entry-' + source).waitFor()
  await capture('project-contacts')
}

export async function checkProjectDraft({ page, roomId, dispatch, project, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await button('拾光').click()
  await input.fill('留给项目负责人的内容')
  const dm = await dispatch({
    type: 'createRoom',
    name: '拾光',
    path: project,
    fromRoomId: roomId,
    memberId: 'installed-codex',
    dm: true,
  })
  const source = await dispatch({
    type: 'chat',
    roomId: dm,
    memberId: 'installed-codex',
    text: '私下确认周五安排',
  })
  await button('在拾光中新建聊天').click()
  await page.locator('header h1').filter({ hasText: '新聊天' }).waitFor()
  await page.locator('textarea[aria-label=消息]:focus').waitFor()
  const contact = page.locator('.project-person').filter({ hasText: 'Codex' })
  const main = button('项目聊天')
  await main.waitFor()
  assert.match(await main.innerText(), /草稿/)
  assert.equal(await contact.locator('.draft-dot').count(), 0)
  await capture('project-contact-draft')
  const search = page.getByRole('searchbox')
  await search.fill('项目聊天')
  const options = page.locator('aside').getByRole('option')
  assert.equal(await options.count(), 1)
  assert.match(await options.first().innerText(), /项目聊天/)
  await capture('project-contact-search')
  await search.press('Enter')
  assert.equal(await input.inputValue(), '留给项目负责人的内容')
  await button('收件人 Antigravity').waitFor()
  await page.evaluate(async () => {
    window.deliver(['room:shortcut', 'newThread'])
    window.deliver(['room:shortcut', 'search'])
    await new Promise(requestAnimationFrame)
  })
  await page.locator('header h1').filter({ hasText: '新聊天' }).waitFor()
  assert.ok(
    await search.evaluate((el) => el === document.activeElement),
    '新建聊天后立即搜索，焦点应留在搜索框',
  )
  await contact.click()
  await page.locator('#entry-' + source).waitFor()
  assert.equal(await input.inputValue(), '')
  await main.click()
  assert.equal(await input.inputValue(), '留给项目负责人的内容')
  await button('收件人 Antigravity').waitFor()
}

export async function checkEmptyChat({
  page,
  root,
  roomId,
  dispatch,
  snapshot,
  capture,
  beforeDispatch,
}) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const leadId = 'installed-agy'
  await dispatch({ type: 'setTeam', roomId, leadId, team: [{ memberId: leadId }] })
  await button('拾光').click()
  const lead = page.locator('.project-person').filter({ hasText: 'Antigravity' })
  const history = page.locator('aside .thread')
  await lead.click()
  await page.locator('header h1').filter({ hasText: 'Antigravity' }).waitFor()
  await input.fill('先讨论项目目标')
  await input.press('Enter')
  await page.locator('article[data-status=done]').waitFor()
  const original = page.locator('article').filter({ hasText: '先讨论项目目标' })
  const counts = () => {
    const db = new DatabaseSync(join(root, 'rooms.sqlite'), { readOnly: true })
    try {
      return ['rooms', 'entries', 'receipts'].map(
        (table) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n,
      )
    } finally {
      db.close()
    }
  }
  const before = counts()
  const start = async () => {
    await button('在拾光中新建聊天').click()
    await page.locator('header h1').filter({ hasText: '新聊天' }).waitFor()
    assert.equal(await history.count(), 0)
    assert.equal(await lead.count(), 1)
    assert.match(await lead.innerText(), /项目负责人/)
    assert.equal(await page.locator('article').count(), 0)
    assert.equal(await input.inputValue(), '')
    assert.deepEqual(counts(), before, '打开空白编辑区不写入数据库')
  }
  await start()
  await capture('empty-chat')
  await lead.click()
  await original.waitFor()
  await start()
  await button('收件人 Antigravity').click()
  await page
    .getByRole('listbox', { name: '选择收件人' })
    .getByRole('option', { name: 'Codex', exact: true })
    .click()
  await input.fill('还没有发送的想法')
  await button('新聊天').waitFor()
  await lead.click()
  await original.waitFor()
  assert.match(await history.innerText(), /草稿/)
  await button('新聊天').click()
  await button('收件人 Codex').waitFor()
  assert.equal(await input.inputValue(), '还没有发送的想法')
  await input.fill('')
  assert.equal(await history.count(), 0)
  assert.deepEqual(counts(), before, '选择收件人、编辑和清空草稿不写入数据库')
  await button('收件人 Codex').click()
  await page
    .getByRole('listbox', { name: '选择收件人' })
    .getByRole('option', { name: 'Antigravity', exact: true })
    .click()
  await input.fill('先讨论排期')
  beforeDispatch.set('chat', () => {
    throw Error('模拟发送失败')
  })
  await input.press('Enter')
  await page.getByRole('alert').filter({ hasText: '模拟发送失败' }).waitFor()
  assert.deepEqual(counts(), before, '首次发送失败不能留下空聊天')
  assert.equal(await input.inputValue(), '先讨论排期')
  beforeDispatch.delete('chat')
  await input.press('Enter')
  await page.locator('article[data-status=done]').waitFor()
  const state = await snapshot()
  assert.equal(state.rooms.length, before[0] + 1)
  assert.equal(state.entries.length, before[1] + 1)
  assert.notEqual(state.entries.at(-1).roomId, roomId)
  assert.equal(await history.innerText(), '先讨论排期')
  await lead.click()
  await original.waitFor()
  await button('先讨论排期').click()
  assert.equal(await original.count(), 0)
  assert.equal(await history.count(), 1)
}
