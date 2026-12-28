import assert from 'node:assert/strict'
import { checkSurfaces } from '../check-surfaces.mjs'
import { checkMentionGap } from './mentions.mjs'

export async function checkChat({ page, snapshot, capture, dispatch, beforeDispatch }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const option = (name) => page.getByRole('option', { name, exact: true })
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
  assert.match(
    await page.locator('.compose-routing .recipient').innerText(),
    /群负责人\s*Antigravity/,
  )
  await button('执行权限 分别设置').waitFor()
  assert.equal(await button('收件人 Antigravity').count(), 0)
  await page.keyboard.insertText('检查这个范围，等待中止')
  await capture('quoted-draft')
  await page.evaluate(() => window.deliver(['drafts:flush']))
  await page.waitForFunction(() => window.draftsFlushed === true)
  assert.ok(
    await page.evaluate(async () =>
      Object.values((await window.room.drafts.load()).data).some(
        (d) => d.text?.endsWith('等待中止') && d.mentions?.length && d.quote?.text === '查看、编辑',
      ),
    ),
  )
  await page.reload()
  await page.locator('.quote summary').waitFor()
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
  assert.deepEqual(await running.locator('.step-section > span').allTextContents(),
    ['调用参数', '执行过程', '返回结果'])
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
  assert.equal(entries.length, 3)
  assert.equal(entries[1].memberId, 'installed-agy')
  assert.equal(entries[1].plan, undefined)
  assert.equal(entries[2].memberId, 'installed-codex')
  assert.equal(entries[2].post.id, entries[1].id)
  assert.equal(entries[1].post.quote.text, '查看、编辑')
  const chat = rooms.find((r) => r.id === first.roomId)
  assert.deepEqual(chat.chat.participants, ['installed-agy', 'installed-codex'])
  assert.equal(chat.chat.memberId, 'installed-agy')
  assert.equal(chat.leadId, 'installed-agy')
  await enter('先讨论下一步')
  await sent(2)
  assert.equal((await snapshot()).entries.at(-1).memberId, 'installed-agy')
  assert.equal(await button('收件人 Antigravity').count(), 0)
  await input.pressSequentially('@Co')
  await input.press('Enter')
  await enter('继续检查')
  await page.locator('article[data-role=individual][data-status=done]').waitFor()
  assert.equal((await snapshot()).entries.at(-1).memberId, 'installed-codex')
  await page.locator('article').last().locator('.progress-line').click()
  await page
    .locator('article')
    .last()
    .locator('.step-toggle')
    .filter({ hasText: 'node --test' })
    .click()
  assert.match(await page.locator('article').last().locator('.step-output').innerText(), /# pass 6/)
  assert.doesNotMatch(await page.locator('article').last().innerText(), /SECRET/)
  await capture('history')
  await button('群聊成员').click()
  const owner = page.getByLabel('群负责人', { exact: true })
  assert.equal(await owner.inputValue(), 'installed-agy')
  await capture('participants')
  await owner.selectOption('installed-codex')
  await button('保存').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  const current = (await snapshot()).rooms.find((r) => r.id === first.roomId)
  assert.equal(current.chat.memberId, 'installed-codex')
  assert.equal(current.leadId, 'installed-agy')
  await input.fill('这条留在群里的草稿')
  await page.locator('.project-person').filter({ hasText: 'Codex' }).first().click()
  assert.equal(await page.locator('article').count(), 0)
  await enter('检查私聊')
  await sent(0)
  const privateReply = (await snapshot()).entries.at(-1)
  assert.equal(privateReply.memberId, 'installed-codex')
  assert.ok(!privateReply.post?.group)
  await input.pressSequentially('@Co')
  await input.press('Enter')
  await enter('仍在私聊')
  await page.locator('article[data-status=done]').filter({ hasText: '仍在私聊' }).waitFor()
  const mentionedContact = (await snapshot()).entries.at(-1)
  assert.equal(mentionedContact.post.contact, true)
  assert.ok(!mentionedContact.post.group)
  assert.ok(await page.locator('.project-person[aria-current]').isVisible())
  await input.pressSequentially('@An')
  await input.press('Enter')
  assert.match(await page.locator('.compose-routing .recipient').innerText(), /群负责人/)
  await capture('contact-to-group')
  await input.fill('')
  await input.fill('我给 Codex 的私信草稿')
  await button('收件人 Codex').click()
  await option('Antigravity').click()
  assert.equal(await input.inputValue(), '')
  await enter('单独确认冻结日期')
  await button('回复问题').click()
  assert.match(await input.inputValue(), /周五是否冻结/)
  await enter('先讨论具体时间')
  await page.locator('article[data-status=done]').filter({ hasText: '先讨论具体时间' }).waitFor()
  const clarification = (await snapshot()).entries.at(-1)
  assert.ok(clarification.post?.contact && !clarification.post.group)
  assert.equal(clarification.memberId, 'installed-agy')
  await button('收件人 Antigravity').click()
  await option('Codex').click()
  assert.equal(await input.inputValue(), '我给 Codex 的私信草稿')
  await input.fill('')
  await page.locator('.thread').filter({ hasText: '先讨论角色管理方案' }).first().click()
  assert.equal(await input.inputValue(), '这条留在群里的草稿')
  assert.equal(await page.locator('article').filter({ hasText: '检查私聊' }).count(), 0)
  assert.equal(await page.locator('article').filter({ hasText: '仍在私聊' }).count(), 0)
  assert.equal(await page.locator('article').filter({ hasText: '周五是否冻结' }).count(), 0)
  const before = (await snapshot()).rooms.find((r) => r.id === first.roomId)
  await dispatch({
    type: 'savePersona',
    memberId: 'installed-codex',
    version: 0,
    mode: 'create',
    name: '校对',
    instructions: '检查文案',
    model: 'fixture',
  })
  const visitor = page.locator('.project-person').filter({ hasText: '校对' })
  assert.equal(await visitor.count(), 0, '没有聊过的角色不进侧栏')
  await page.locator('.project-person').filter({ hasText: 'Codex' }).first().click()
  await button('收件人 Codex').click()
  await option('校对').click()
  await input.fill('留给校对的草稿')
  await page.locator('.thread').filter({ hasText: '先讨论角色管理方案' }).first().click()
  assert.equal(await visitor.count(), 1, '可直接找回未加入分工的私聊草稿')
  assert.match(await visitor.innerText(), /单聊/)
  await visitor.click()
  assert.equal(await input.inputValue(), '留给校对的草稿')
  await input.press('Enter')
  await sent(0)
  await page.locator('.thread').filter({ hasText: '先讨论角色管理方案' }).first().click()
  assert.equal(await input.inputValue(), '这条留在群里的草稿')
  assert.equal(await visitor.count(), 1)
  await capture('private-visitor')
  await page.getByRole('searchbox').fill('校对')
  await page.getByRole('option').filter({ hasText: '单聊' }).click()
  assert.equal(await input.inputValue(), '')
  assert.equal(await page.locator('article').filter({ hasText: '留给校对的草稿' }).count(), 1)
  const after = (await snapshot()).rooms.find((r) => r.id === first.roomId)
  assert.deepEqual(after.team, before.team)
  assert.deepEqual(after.chat, before.chat)
  const hold = Promise.withResolvers()
  const pending = Promise.withResolvers()
  beforeDispatch.set('chat', () => {
    pending.resolve()
    return hold.promise
  })
  try {
    await input.pressSequentially('@Co')
    await input.press('Enter')
    await enter('核对群内时间')
    await Promise.race([
      pending.promise,
      page.waitForTimeout(3000).then(() => {
        throw Error('没有提交群消息')
      }),
    ])
    await page.locator('.project-person').filter({ hasText: 'Antigravity' }).first().click()
    await input.fill('切换后给负责人的独立草稿')
    await page.getByRole('searchbox').focus()
    await page.evaluate(() => {
      const off = window.room.subscribe((update) => {
        if (!update.entries.some((e) => e.text.includes('核对群内时间') && e.status === 'done'))
          return
        window.receivedGroupMessage = true
        off()
      })
    })
  } finally {
    beforeDispatch.delete('chat')
    hold.resolve()
  }
  await page.waitForFunction(() => window.receivedGroupMessage)
  assert.equal(await input.inputValue(), '切换后给负责人的独立草稿')
  assert.ok(await page.getByRole('searchbox').evaluate((el) => el === document.activeElement))
  await page.getByRole('searchbox').press('Escape')
  await input.fill('')
  // Sending from a private composer to a group follows the new message.
  // Reading position in an unrelated conversation still has to survive.
  const primary = page.locator('.thread').filter({ hasText: '先讨论角色管理方案' }).first()
  await primary.click()
  const log = page.getByRole('log')
  await log.evaluate((el) => {
    el.scrollTop = 0
  })
  await button('回到最新消息').waitFor()
  await page.locator('.project-person').filter({ hasText: 'Antigravity' }).first().click()
  await input.pressSequentially('@Co')
  await input.press('Enter')
  await enter('补充群内核对')
  await page.locator('article[data-status=done]').filter({ hasText: '补充群内核对' }).waitFor()
  assert.equal(await input.inputValue(), '这条留在群里的草稿')
  await page.waitForFunction(() => {
    const el = document.querySelector('.conversation')
    return el.scrollHeight - el.clientHeight - el.scrollTop < 3
  })
  assert.equal(await button('回到最新消息').count(), 0)
  await button('在拾光中新建聊天').click()
  await button('发起群聊').waitFor()
  await button('收件人 Antigravity').waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await page.locator('article').count(), 0)
  assert.equal(await button('发起群聊').count(), 1)
  assert.equal(await page.locator('.quote, .mention-mirror mark').count(), 0)
  await button('发起群聊').click()
  await page.getByRole('checkbox', { name: 'Codex' }).check()
  assert.equal(await owner.inputValue(), 'installed-agy')
  await page.getByRole('dialog').getByRole('button', { name: '发起群聊' }).click()
  await button('群聊成员').waitFor()
  await input.pressSequentially('@Co')
  await input.press('Enter')
  await input.pressSequentially('@An')
  await input.press('Enter')
  assert.equal(await button('发送').isDisabled(), true)
  await enter('请分别回答，先讨论权限范围')
  await sent(2)
  const pair = (await snapshot()).entries.slice(-2)
  assert.deepEqual(
    pair.map((e) => e.role),
    ['individual', 'individual'],
  )
  assert.deepEqual(
    pair.map((e) => e.memberId),
    ['installed-codex', 'installed-agy'],
  )
  assert.equal(pair[0].post.id, pair[1].post.id)
  assert.equal(await page.locator('.question').count(), 1)
  assert.equal(await page.locator('.question mark').count(), 2)
  await checkMentionGap(page, '.question')
  const checkThinking = async entry => {
    const row = page.locator('article[data-entry-id="' + entry.id + '"]')
    await row.locator('.progress-line').click()
    const note = row.locator('.step-note[data-note=thinking]')
    assert.match(await note.innerText(), /原生思考.*核对权限范围/)
    assert.doesNotMatch(await row.innerText(), /PRIVATE_BLOCK/)
    await row.locator('.progress-line').click()
  }
  await checkThinking(pair[1])
  await capture('two-replies')
  const independent = page.locator('article[data-role=individual]').first()
  await independent.locator('.progress-line').click()
  await independent.locator('.step-toggle').filter({ hasText: '读取' }).click()
  assert.equal(await page.locator('.step-command').first().textContent(), '$ cat roles.ts')
  await independent.locator('.progress-line').click()
  await input.pressSequentially('@An')
  await input.press('Enter')
  await input.pressSequentially('@Co')
  await input.press('Enter')
  await enter(
    '先讨论完整方案，形成一个结论。下一步考虑查看和编辑。' +
      '覆盖查看、编辑和部署各项权限。'.repeat(14),
  )
  await button('查看讨论结论').waitFor()
  assert.equal(await page.locator('article[data-role=opinion]').count(), 2)
  const discussion = (await snapshot()).entries.slice(-4)
  assert.deepEqual(
    discussion.map((e) => e.role),
    ['arrange', 'opinion', 'opinion', 'moderate'],
  )
  assert.equal(discussion[0].plan, undefined)
  assert.equal(discussion[3].result, '先明确查看权限，再核对编辑权限。')
  assert.equal(await page.locator('.question').count(), 2)
  await checkThinking(discussion.find(e => e.role === 'opinion' && e.memberId === 'installed-agy'))
  const speaker=page.locator('article[data-entry-id="' +
    discussion.find(e=>e.role==='opinion' && e.memberId==='installed-codex').id + '"]')
  await speaker.locator('.progress-line').click()
  const note=speaker.locator('.step-note[data-note=summary]')
  await note.waitFor()
  assert.match(await note.innerText(), /比较权限边界/)
  const lookup=speaker.locator('.step-toggle').filter({hasText:'roles.lookup'})
  await lookup.click()
  assert.match(await speaker.locator('.step-params').innerText(), /查看权限/)
  assert.match(await speaker.locator('.step-events').innerText(), /找到记录/)
  assert.match(await speaker.locator('.step-output').innerText(), /匹配一项/)
  assert.equal(await page.locator('.step-note[data-note=summary]').count(), 1)
  assert.doesNotMatch(await page.locator('main').innerText(), /PRIVATE_BLOCK/)
  await capture('group-tool-detail')
  await speaker.locator('.progress-line').click()
  await capture('group-discussion')
  await button('查看讨论结论').click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.entryId), discussion[3].id)
  assert.equal((await button('查看讨论原问题').innerText()).trim(), '原问题')
  await button('查看讨论原问题').click()
  assert.equal(await page.evaluate(() => document.activeElement.dataset.entryId), discussion[0].id)
  await input.pressSequentially('@Co')
  await input.press('Enter')
  await input.pressSequentially('@An')
  await input.press('Enter')
  await page.keyboard.insertText('先讨论交付范围')
  const written = await input.inputValue()
  assert.equal(await page.locator('.mention-mirror mark').count(), 2)
  assert.equal((await snapshot()).entries.at(-1).id, discussion[3].id)
  const mode = async (before, after) => {
    await button('执行权限 分别设置').click()
    await page.getByRole('menuitem', { name: 'Codex ' + before, exact: true }).click()
    await page.getByRole('menuitemradio', { name: after, exact: true }).click()
  }
  await mode('帮我批准', '请求批准')
  assert.equal(await input.inputValue(), written)
  await mode('请求批准', '帮我批准')
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: 840, height: 600 })
  const priorText = page.locator(
    '[data-entry-id="' + discussion[0].id + '"] [data-quote-part=text]',
  )
  await priorText.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await priorText.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.keyboard.press('Meta+Shift+Enter')
  await page.locator('.quote summary').click()
  await button('展开编辑器').click()
  await input.focus()
  await input.press('End')
  await page.keyboard.insertText('说明具体交付范围。'.repeat(60))
  await capture('group-short-window')
  for (const name of ['发送', '执行权限 分别设置', '收起编辑器', '移除引用']) {
    const hit = await button(name).evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    assert.ok(hit, '小窗口可以操作 ' + name)
  }
  assert.ok(
    (await page.locator('.conversation').boundingBox()).height >= 60,
    '小窗口仍可读两行历史',
  )
  await button('移除引用').click()
  await button('收起编辑器').click()
  await input.fill(written)
  await page.setViewportSize(viewport)
  await capture('group-draft')
  await input.press('Enter')
  await page.locator('article[data-role=moderate][data-status=done]').nth(1).waitFor()
  const continued = (await snapshot()).entries.slice(-4)
  assert.deepEqual(
    continued.map((e) => e.role),
    ['arrange', 'opinion', 'opinion', 'moderate'],
  )
  assert.equal(continued[3].status, 'done')
  await button('群聊成员').click()
  await page.getByRole('checkbox', { name: 'Antigravity' }).uncheck()
  await button('改为单聊').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await button('收件人 Codex').waitFor()
  assert.equal(await button('发起群聊').count(), 1)
  assert.equal(await page.locator('.question').count(), 3)
  const single = (await snapshot()).rooms.find((room) => room.id === discussion[0].roomId)
  assert.equal(single.chat.participants, undefined)
  assert.equal(single.chat.memberId, 'installed-codex')
  await button('设置').click()
  await button('角色库').click()
  await button('Codex 角色详情').click()
  await button('新建角色').click()
  await page.getByLabel('角色名称', { exact: true }).fill('工程开发')
  await page.getByLabel('职责', { exact: true }).fill('实现项目功能和回归测试')
  await page.getByLabel('模型', { exact: true }).selectOption('fixture')
  await page.getByLabel('思考强度', { exact: true }).selectOption('high')
  await page.getByLabel('审批方式', { exact: true }).selectOption('full_access')
  await button('创建并开启完全访问').waitFor()
  await page.getByLabel('审批方式', { exact: true }).selectOption('auto_review')
  await capture('approval')
  await button('创建角色').click()
  await button('角色库').waitFor()
  const people = (await snapshot()).members
  assert.equal(people.find((m) => m.name === '工程开发').persona.approval, 'auto_review')
  assert.equal(people.find((m) => m.name === 'Codex').persona?.approval, undefined)
  await button('工程开发 角色详情').click()
  assert.match(await page.getByRole('region', { name: '角色详情' }).innerText(), /帮我批准/)
  await button('编辑角色').click()
  await page.getByLabel('审批方式', { exact: true }).selectOption('user')
  await button('保存角色').click()
  await button('角色库').waitFor()
  await button('返回聊天').click()
  await page.getByRole('region', { name: '设置' }).waitFor({ state: 'hidden' })
  assert.equal(
    (await snapshot()).members.find((m) => m.name === '工程开发').persona.approval,
    'user',
  )
}
