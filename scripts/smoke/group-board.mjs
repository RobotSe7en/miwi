import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
export async function checkGroupBoard({ page, roomId, dispatch, snapshot, capture, project }) {
  await dispatch({
    type: 'setChat',
    roomId,
    memberId: 'installed-agy',
    participants: ['installed-agy', 'installed-codex'],
    version: 0,
  })
  await page.locator('.repo-name').filter({ hasText: '拾光' }).click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  assert.equal(await page.locator('header .group-trigger,header .diff-trigger').count(), 0)
  const toggle = button('打开右侧栏')
  await toggle.click()
  const panel = page.getByRole('region', { name: '右侧栏' })
  const tab = (name) => panel.getByRole('tab', { name, exact: true })
  const choose = async (name) => {
    await button('打开标签页').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const start = panel.getByRole('group', { name: '选择要打开的内容' })
  assert.equal(await panel.getByRole('tab').count(), 0, '首次展开不预先打开标签页')
  assert.equal(await panel.getByRole('tabpanel').count(), 0)
  await start.waitFor()
  assert.ok(await button('打开消息板').evaluate(el => document.activeElement === el))
  assert.deepEqual(await start.getByRole('button').allTextContents(), [
    '打开消息板', '打开方案', '打开任务', '打开文件',
  ])
  const center = await start.evaluate(el => {
    const area = el.closest('section').getBoundingClientRect()
    const buttons = el.getBoundingClientRect()
    return [buttons.x + buttons.width / 2 - area.x - area.width / 2,
      buttons.y + buttons.height / 2 - area.y - area.height / 2]
  })
  assert.ok(center.every(offset => Math.abs(offset) < 40), '入口位于面板中间')
  await capture('inspector-start')
  await button('打开方案').click()
  await panel.getByText('还没有发布方案').waitFor()
  assert.equal(await panel.getByRole('tab').count(), 1)
  await tab('方案').press('Delete')
  await start.waitFor()
  assert.equal(await panel.getByRole('tab').count(), 0, '关闭最后一页回到入口')
  await page.keyboard.press('Escape')
  await toggle.waitFor()
  assert.ok(await toggle.evaluate(el => document.activeElement === el))
  await toggle.press('Enter')
  await button('打开消息板').press('Enter')
  assert.equal(await tab('消息板').getAttribute('aria-selected'), 'true')
  assert.equal(await panel.getByRole('tab').count(), 1)
  await panel.getByRole('button', { name: '编辑目标' }).click()
  await panel.getByRole('textbox', { name: '群目标' }).fill('让报表在离线时也可用')
  for (const [selector, expected] of [
    ['.composer', { borderRadius: '22px', boxShadow: 'none' }],
    ['.composer .send', { borderRadius: '50%' }],
    ['.board-editor .primary', { borderRadius: '8px', fontWeight: '500', boxShadow: 'none' }],
    ['.inspector-tab[data-current]', { borderRadius: '8px', fontWeight: '500' }],
    ['.board-goal h3', { fontWeight: '600' }],
  ]) {
    const actual = await page.locator(selector).evaluate((el, keys) => {
      const style = getComputedStyle(el)
      return Object.fromEntries(keys.map(key => [key, style[key]]))
    }, Object.keys(expected))
    assert.deepEqual(actual, expected, selector)
  }
  assert.equal(await page.getByLabel('群聊上下文').count(), 0)
  await button('收起右侧栏').click()
  await toggle.click()
  await start.waitFor()
  assert.equal(await panel.getByRole('tabpanel').count(), 0)
  assert.equal(await tab('消息板').getAttribute('aria-selected'), 'false')
  await button('打开消息板').click()
  assert.equal(await panel.getByRole('tab').count(), 1, '再次选择沿用已有标签')
  await choose('方案')
  await tab('消息板').click()
  const closePlan = button('关闭方案标签页')
  assert.equal(await closePlan.isVisible(), false)
  const beforeHover = await tab('方案').boundingBox()
  await tab('方案').hover()
  assert.ok(await closePlan.isVisible(), '未选中标签也能悬停显示关闭按钮')
  assert.deepEqual(await tab('方案').boundingBox(), beforeHover, '悬停不移动或拉伸标签')
  await closePlan.hover()
  await capture('inspector-hover')
  await closePlan.click()
  assert.equal(await tab('方案').count(), 0)
  assert.equal(await tab('消息板').getAttribute('aria-selected'), 'true')
  assert.equal(
    await panel.getByRole('textbox', { name: '群目标' }).inputValue(),
    '让报表在离线时也可用',
  )
  await panel.getByText('保存', { exact: true }).click()
  await panel.getByText('让报表在离线时也可用').waitFor()
  await panel.getByRole('button', { name: '添加用户要求' }).click()
  await panel.getByRole('textbox', { name: '条目内容' }).fill('保留用户原有的本地数据')
  await panel.getByText('保存', { exact: true }).click()
  await panel.getByRole('button', { name: '确认 R1' }).click()
  await panel.getByText('已确认', { exact: true }).waitFor()
  await capture('group-board')
  await page.getByLabel('查看历史版本').selectOption('1')
  await panel.getByText('返回最新').waitFor()
  assert.equal(await panel.getByText('保留用户原有的本地数据').count(), 0)
  await panel.getByText('返回最新').click()
  await panel.getByRole('button', { name: '引用 R1' }).click()
  await button('移除引用 R1').waitFor()
  const editor = page.getByRole('textbox', { name: '消息', exact: true })
  await editor.fill('先讨论这一要求，再给出建议')
  await editor.press('Enter')
  await page.locator('article[data-status=done]').first().waitFor()
  const state = await snapshot()
  assert.equal(state.entries.at(-1).post.context, undefined)
  assert.deepEqual(state.entries.at(-1).post.boardRefs, ['R1'])
  assert.equal(state.rooms.find((r) => r.id === roomId).board.version, 3)
  await page.setViewportSize({ width: 830, height: 670 })
  assert.equal(await page.locator('aside .thread time').count(), 0)
  if (!(await panel.isVisible())) await toggle.click()
  await choose('方案')
  await panel.getByText('还没有发布方案').waitFor()
  await choose('任务')
  await panel.getByText('还没有实施任务').waitFor()
  assert(await panel.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
  await tab('任务').hover()
  await button('关闭任务标签页').click()
  assert.equal(await tab('任务').count(), 0)
  await choose('任务')
  assert.equal(await tab('任务').getAttribute('aria-selected'), 'true')
  await button('收起右侧栏').click()
  await toggle.click()
  await start.waitFor()
  await tab('任务').click()
  await panel.getByText('还没有实施任务').waitFor()
  await mkdir(join(project, 'src'))
  await writeFile(join(project, 'src', 'roles.ts'), 'export const roles = [1]')
  await choose('文件')
  await button('打开目录 src').click()
  await button('打开文件 src/roles.ts').click()
  await panel.getByText('export const roles = [1]', { exact: true }).waitFor()
  await tab('文件').click()
  await button('上一级目录').click()
  await button('打开文件 roles.ts').click()
  await panel.getByText('export const roles = []', { exact: true }).waitFor()
  assert.equal(await tab('src/roles.ts').innerText(), 'src/roles.ts')
  await tab('src/roles.ts').click()
  await panel.getByText('export const roles = [1]', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1100, height: 670 })
  await tab('消息板').click()
  const strip = panel.getByRole('tablist')
  await tab('roles.ts').hover()
  assert.ok(await strip.evaluate(el => el.scrollLeft > 0))
  await button('关闭roles.ts标签页').click()
  assert.equal(await tab('roles.ts').count(), 0)
  assert.equal(await tab('消息板').getAttribute('aria-selected'), 'true')
  assert.ok(await strip.evaluate(el => el.scrollLeft + el.clientWidth >= el.scrollWidth - 2),
    '在最右端关闭后台标签后，仍能看到其左边相邻的标签')
  assert.equal(await tab('src/roles.ts').innerText(), 'roles.ts')
  await panel.getByText('让报表在离线时也可用').waitFor()
  await button('收起右侧栏').click()
}
