import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkSurfaces } from '../check-surfaces.mjs'
import { checkMentionGap } from './mentions.mjs'

export async function checkParallelDiscussion({
  page,
  roomId,
  project,
  dispatch,
  snapshot,
  capture,
}) {
  const participants = ['installed-agy', 'installed-codex']
  const memberId = participants[0]
  await dispatch({ type: 'setChat', roomId, memberId, participants, version: 0 })
  await page.getByRole('button', { name: '拾光', exact: true }).click()
  await dispatch({
    type: 'chat',
    roomId,
    memberId,
    chatVersion: 1,
    mentions: participants.map((memberId) => ({ memberId, version: 0 })),
    text: '先讨论完整方案，核对并行进度。请各自检查查看和编辑权限。',
  })
  const progress = page.getByRole('region', { name: '本轮成员进度' })
  const row = (name) => progress.getByRole('button', { name: '查看 ' + name + ' 的执行进度' })
  await row('Antigravity')
    .filter({ hasText: /思考|步/ })
    .waitFor()
  // Without native ACP protection, Antigravity holds the workspace until it finishes.
  const { entries, readOnlyDrivers } = await snapshot()
  const parallel = readOnlyDrivers.includes('acp')
  const replies = entries.filter((e) => e.blindBatchId)
  assert.deepEqual(
    replies.map((e) => e.status),
    ['running', parallel ? 'running' : 'queued'],
  )
  assert.ok(replies.every((e) => e.readOnly && e.project?.root === project))
  await row('Codex')
    .filter({ hasText: parallel ? '找到记录' : '等待 Antigravity' })
    .waitFor()
  assert.equal(await page.locator('.queue-owner').count(), parallel ? 0 : 1)
  const summary = await progress.innerText()
  assert.doesNotMatch(summary, /PRIVATE_BLOCK/)
  if (parallel) assert.doesNotMatch(summary, /等待 /)
  await capture('independent-reviews')
  await page.setViewportSize({ width: 840, height: 600 })
  await row('Antigravity').click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.entryId), replies[0].id)
  await row('Codex').click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.entryId), replies[1].id)
  for (const button of await progress.getByRole('button').all()) {
    assert.ok(
      await button.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      }),
    )
  }
  const [first, last] = parallel ? ['codex', 'acp'] : ['acp', 'codex']
  const finish = (driver) => writeFile(join(project, '.finish-' + driver), '')
  await finish(first)
  await page.locator('article[data-status=done]').first().waitFor()
  if (!parallel)
    await page
      .locator('article[data-status=running] .progress-line')
      .filter({ hasText: '找到记录' })
      .waitFor()
  assert.equal(await page.locator('article[data-status=running]').count(), 1)
  await capture('parallel-one-finished')
  await finish(last)
  await page.locator('article[data-status=done]').nth(1).waitFor()
  assert.equal((await snapshot()).entries.length, 2)
  assert.equal(await progress.count(), 0)
}

export async function checkGroupOwner({ page, roomId, dispatch, snapshot, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const group = async () => (await snapshot()).rooms.find((r) => r.id === roomId)
  const participants = ['installed-agy', 'installed-codex']
  await dispatch({ type: 'setChat', roomId, memberId: participants[0], participants, version: 0 })
  await button('拾光').click()
  const leader = page.locator('.compose-routing .recipient')
  assert.match(await leader.innerText(), /群负责人\s*Antigravity/)
  assert.equal(await button('群负责人 Antigravity').count(), 0)
  await button('群聊成员').click()
  const dialog = page.getByRole('dialog')
  assert.equal(await dialog.getByRole('combobox').count(), 0)
  const owner = dialog.getByRole('checkbox', { name: 'Antigravity' })
  assert.ok((await owner.isChecked()) && (await owner.isDisabled()))
  await capture('group-owner')
  await dialog.getByRole('button', { name: '取消' }).click()
  await assert.rejects(
    dispatch({ type: 'setChat', roomId, memberId: participants[1], participants, version: 1 }),
    /项目负责人/,
  )
  assert.equal((await group()).chatVersion, 1)
  await input.fill('先讨论下周计划')
  await dispatch({
    type: 'setTeam',
    roomId,
    leadId: participants[1],
    scope: 'project',
    team: participants.map((memberId) => ({ memberId })),
  })
  await page.locator('.compose-routing .recipient').filter({ hasText: 'Codex' }).waitFor()
  const changed = await group()
  assert.equal(changed.leadId, changed.leadId)
  assert.deepEqual(changed.participants, participants)
  assert.equal(changed.chatVersion, 2)
  assert.equal(await button('群聊成员').getAttribute('aria-description'), '群负责人 Codex')
  assert.equal(await input.inputValue(), '先讨论下周计划')
  assert.ok(await button('发送').isDisabled())
  await button('使用最新设置').click()
  await input.press('Enter')
  await page.locator('article[data-status=done]').waitFor()
  assert.equal((await snapshot()).entries.at(-1).memberId, participants[1])
}

export async function checkChat({ page, snapshot, capture, dispatch, beforeDispatch }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const option = (name) =>
    page.getByRole('listbox', { name: '点名角色' }).getByRole('option', { name, exact: true })
  const sent = (i) => page.locator('article[data-status=done]').nth(i).waitFor()
  const enter = async (text) => {
    await input.press('End')
    await page.keyboard.insertText(text)
    await input.press('Enter')
  }
  await button('在拾光中新建聊天').click()
  await button('收件人 Antigravity').waitFor()
  await checkSurfaces(page, ['html', '.workspace', 'aside', 'main', '.composer'])
  await capture('new-chat')
  await input.fill('只留在当前窗口的草稿')
  assert.equal(await page.evaluate(() => 'drafts' in window.room), false, '草稿不经过桌面桥接')
  await page.reload()
  await button('收件人 Antigravity').waitFor()
  assert.equal(await input.inputValue(), '', '刷新后不恢复未发送内容')
  assert.equal(
    (await snapshot()).rooms.filter((room) => room.chatVersion && room.kind !== 'assistant').length,
    0,
    '未发送的草稿不创建聊天',
  )
  assert.equal(await page.getByRole('img', { name: '有未发草稿' }).count(), 0)
  await button('在拾光中新建聊天').click()
  await enter('先讨论角色管理方案')
  await sent(0)
  const {
    entries: [first],
  } = await snapshot()
  assert.equal(first.memberId, 'installed-agy')

  const reply = page.locator('[data-quote-part=result]').first()
  const point = await reply.evaluate((el) => {
    const text = '查看、编辑'
    const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node
    while ((node = nodes.nextNode()) && !node.textContent.includes(text)) {}
    const start = node.textContent.indexOf(text)
    const range = document.createRange()
    range.setStart(node, start)
    range.setEnd(node, start + text.length)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    const r = range.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })
  await page.mouse.click(point[0], point[1], { button: 'right' })
  await page.locator('.quote').waitFor()
  assert.match(await page.locator('.quote summary').innerText(), /查看、编辑/)
  assert.doesNotMatch(await page.locator('.quote summary').innerText(), /管理权限/)
  await input.pressSequentially('@Co')
  await option('Codex').waitFor()
  await capture('mention-picker')
  const list = await page.locator('.mention-list').boundingBox()
  const editor = await input.boundingBox()
  assert.ok(list.y > 0 && list.y + list.height <= editor.y, '点名时选单必须避开光标')
  await input.press('Tab')
  assert.equal(await input.inputValue(), '@Codex ')
  assert.equal(await page.locator('.mention-mirror mark').textContent(), '@Codex')
  assert.match(await page.locator('.compose-routing .recipient').innerText(), /Codex/)
  await button('执行权限 Codex 帮我批准').waitFor()
  assert.equal(await button('收件人 Antigravity').count(), 0)
  await page.keyboard.insertText('检查这个范围，等待中止')
  await capture('quoted-draft')
  assert.match(await page.locator('.quote summary').innerText(), /查看、编辑/)
  assert.equal(await page.locator('.mention-mirror mark').textContent(), '@Codex')
  assert.equal(await input.inputValue(), '@Codex 检查这个范围，等待中止')
  await input.press('Enter')
  await button('群聊成员').waitFor()
  const running = page.locator('article[data-status=running]')
  const command = running.locator('.step-toggle').filter({ hasText: 'node --test' })
  await command.waitFor()
  const firstCommand = running.locator('.step-toggle').first()
  await firstCommand.click()
  await running.locator('.step-command').filter({ hasText: 'cat roles.ts' }).waitFor()
  assert.ok(
    await running.locator('.steps').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
  )
  assert.equal(
    await running.locator('.steps-latest').count(),
    0,
    '展开较早的命令时，后续步骤仍在视野内就无需回到最新',
  )
  await firstCommand.click()
  await command.click()
  await running.getByText('准备检查权限', { exact: false }).waitFor()
  assert.deepEqual(await running.locator('.step-section > span').allTextContents(), [
    '调用参数',
    '执行过程',
    '返回结果',
  ])
  assert.match(await running.locator('.step-events').innerText(), /进行中/)
  assert.equal(
    await running.locator('.steps-latest').count(),
    0,
    '最新命令本身可见时不要重复提示回到最新',
  )
  assert.equal(await running.locator('.step-count, [aria-label=完成]').count(), 0)
  await capture('stream')
  await page.emulateMedia({ colorScheme: 'dark' })
  await capture('stream-dark')
  await running.getByRole('button', { name: '复制命令' }).click()
  assert.equal(await page.evaluate(() => window.copied), 'node --test')
  await page.emulateMedia({ colorScheme: 'light' })
  assert.equal(await button('停止').getAttribute('aria-description'), '停止 Codex')
  await button('停止').click()
  await page.locator('article[data-status=stopped]').waitFor()
  const { entries, rooms } = await snapshot()

  assert.equal(entries.length, 2)
  assert.equal(entries[1].memberId, 'installed-codex')
  assert.equal(entries[1].quote.text, '查看、编辑')
  const active = rooms.find((r) => r.id === first.roomId)
  assert.deepEqual(active.participants, ['installed-agy', 'installed-codex'])
  assert.equal(active.leadId, 'installed-agy')
  await button('查看引用原文').click()
  await input.fill('')
  async function mentionBoth() {
    for (const name of ['An', 'Co']) {
      await input.pressSequentially('@' + name)
      await input.press('Tab')
    }
    await checkMentionGap(page)
    await page.keyboard.insertText('先讨论完整方案')
  }
  await mentionBoth()
  await button('独立只读').waitFor()
  await input.press('Enter')
  await sent(2)
  const blind = (await snapshot()).entries.slice(-2)
  assert.deepEqual(
    blind.map((r) => r.memberId),
    active.participants,
  )
  assert.ok(blind.every((e) => e.readOnly && e.fresh && e.blindBatchId === blind[0].id))
  assert.equal(await page.locator('.question').filter({ hasText: '先讨论完整方案' }).count(), 1)
  await mentionBoth()
  await button('独立只读').click()
  await button('允许修改').waitFor()
  await input.press('Enter')
  await sent(4)
  const rows = (await snapshot()).entries
  assert.equal(rows.length, 6)
  assert.ok(rows.slice(-2).every((e) => !e.blindBatchId && !e.readOnly))
  await input.fill('先讨论最后的安排')
  await input.press('Enter')
  await sent(5)
  assert.equal((await snapshot()).entries.at(-1).memberId, active.leadId)
  await button('群聊成员').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: 'Codex' }).uncheck()
  await dialog.locator('button[type=submit]').click()
  await button('收件人 Antigravity').waitFor()
  assert.equal((await snapshot()).rooms.find((r) => r.id === active.id).kind, 'chat')
}
