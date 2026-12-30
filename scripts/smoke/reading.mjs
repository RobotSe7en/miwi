import assert from 'node:assert/strict'
import { checkJump } from '../check-surfaces.mjs'

export async function checkReading({ page, capture, snapshot, roomId }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const log = page.getByRole('log')
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const jump = button('回到最新消息')
  await button('拾光').click()
  await button('收件人 Antigravity').waitFor()
  const state = await snapshot()
  const room = state.rooms.find((r) => r.id === roomId)
  room.chat = {memberId:room.leadId,version:1}
  const row = {
    memberId: room.leadId,
    roomId: room.id,
    status: 'running',
    version: 1,
    result: '',
    error: '',
  }
  state.entries = [
    { ...row, id: 'early', createdAt: 1, updatedAt: 1, text: '请检查本次改动' },
    { ...row, id: 'ongoing', createdAt: 2, updatedAt: 2, text: '请整理这段时间的项目进展' },
  ]
  state.revision++
  await page.evaluate((s) => window.deliver(['room:changed', s]), state)
  await page.locator('#entry-ongoing').waitFor()
  const live = (e) => page.evaluate((e) => window.deliver(['room:live', e]), e)
  const write = (delta) => live({ type: 'text', entryId: 'ongoing', delta })
  const atEnd = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.conversation')
      return el.scrollHeight - el.scrollTop - el.clientHeight < 2
    })
  const frame = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
  await write(
    '### 最近进展\n' +
      Array.from(
        { length: 28 },
        (_, i) => i + 1 + '. 已核对项目中的第 ' + (i + 1) + ' 份记录。',
      ).join('\n'),
  )
  await page.getByText('最近进展', { exact: true }).waitFor()
  await atEnd()
  await input.focus()
  const pos = () => log.evaluate((el) => el.scrollTop)
  const area = () => log.evaluate(el=>[el.clientWidth,el.clientHeight,el.firstElementChild.clientWidth,el.scrollHeight])
  const before = await area()
  await log.evaluate((el) => {
    el.scrollTop -= 36
  })
  await frame()
  await jump.waitFor()
  await capture('jump-before-stream')
  assert.deepEqual(await area(),before,'返回按钮出现不能压缩阅读区、改变换行或截去底部文字')
  await checkJump(page)
  const saved = await pos()
  await write('\n\n补充了最新一项。')
  await page.getByText('补充了最新一项。', { exact: true }).waitFor()
  await frame()
  assert.equal(await pos(), saved, '手动上翻一行后，流式回复不抢阅读位置')
  await jump.waitFor()
  await capture('jump-stream')
  await live({
    entryId: 'early',
    type: 'permission',
    requestId: 'pending',
    description: '读取项目目录',
  })
  const card = page.locator('.permission')
  await card.waitFor()
  await frame()
  assert.ok((await pos()) >= saved, '靠前的授权到达时不应打断阅读')
  const notice = button('Antigravity 请求授权')
  await notice.waitFor()
  await jump.click()
  await atEnd()
  await notice.click()
  await notice.waitFor({ state: 'hidden' })
  assert.ok(
    await page.evaluate(() => document.activeElement.matches('.permission strong')),
    '定位授权卡时不能默认聚焦拒绝或允许',
  )
  assert.ok(
    await card.evaluate((el) => {
      const viewport = el.closest('.conversation').getBoundingClientRect()
      const b = el.getBoundingClientRect()
      return b.top >= viewport.top && b.bottom <= viewport.bottom
    }),
    '点授权入口后直接看到授权卡片',
  )
  await live({ entryId: 'early', type: 'answered', requestId: 'pending' })
  await card.waitFor({ state: 'hidden' })
  await jump.press('Enter')
  await atEnd()
  assert.ok(await log.evaluate((el) => el === document.activeElement), '从键盘返回后焦点留在消息区')
  await write('\n\n全部检查完成。')
  await page.getByText('全部检查完成。', { exact: true }).waitFor()
  await frame()
  await atEnd()
  assert.equal(await jump.count(), 0)

  const text = Array.from(
    { length: 80 },
    (_, i) => '第' + (i + 1) + '项，核对订单的校验方式。',
  ).join('\n\n')
  state.entries = [
    {
      ...row,
      id: 'long',
      createdAt: 1,
      updatedAt: 2,
      status: 'done',
      version: 2,
      text: '发版准备',
      result: text,
    },
    {
      ...row,
      id: 'quote',
      createdAt: 3,
      updatedAt: 4,
      status: 'done',
      version: 2,
      text: '查一下这条',
      result: '已核实',
      post: {
        id: 'quote',
        quote: {
          entryId: 'long',
          version: 2,
          part: 'result',
          text: '第58项，核对订单的校验方式。',
        },
      },
    },
  ]
  state.revision++
  await page.evaluate((s) => window.deliver(['room:changed', s]), state)
  await button('查看引用原文').click()
  assert.ok(
    await page.evaluate(() => {
      const range = CSS.highlights.get('wim-passage')?.values().next().value
      const view = document.querySelector('.conversation').getBoundingClientRect()
      const rect = range?.getBoundingClientRect()
      return (
        range?.toString().includes('第58项') &&
        rect.top >= view.top &&
        rect.bottom <= view.bottom &&
        window.getSelection().isCollapsed
      )
    }),
    '定位长回复中被引用的段落，不改动用户选区',
  )
  await capture('quoted-passage')
}
