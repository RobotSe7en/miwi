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
  await tab('消息板').waitFor()
  assert.equal(await tab('工作区改动').count(), 0)
  assert.equal(await tab('文件').count(), 1)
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
  const context = page.getByLabel('群聊上下文')
  assert.equal(await context.evaluate((el) => el.offsetHeight), 35)
  assert.equal(await page.locator('.group-context + svg[aria-hidden=true]').count(), 1)
  await tab('方案').click()
  await tab('消息板').click()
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
  await context.selectOption('independent')
  const editor = page.getByRole('textbox', { name: '消息', exact: true })
  await editor.fill('先讨论这一要求，再给出建议')
  await editor.press('Enter')
  await page.locator('article[data-status=done]').first().waitFor()
  const state = await snapshot()
  assert.equal(state.entries.at(-1).post.context, 'independent')
  assert.deepEqual(state.entries.at(-1).post.boardRefs, ['R1'])
  assert.equal(state.rooms.find((r) => r.id === roomId).board.version, 3)
  await page.setViewportSize({ width: 830, height: 670 })
  assert.equal(await page.locator('aside .thread time').count(), 0)
  if (!(await panel.isVisible())) await toggle.click()
  await panel.getByRole('tab', { name: '方案', exact: true }).click()
  await panel.getByText('还没有发布方案').waitFor()
  await panel.getByRole('tab', { name: '任务', exact: true }).click()
  await panel.getByText('还没有实施任务').waitFor()
  assert(await panel.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
  await button('关闭任务标签页').click()
  assert.equal(await tab('任务').count(), 0)
  await button('打开标签页').click()
  await page.getByRole('menuitem', { name: '任务', exact: true }).click()
  assert.equal(await tab('任务').getAttribute('aria-selected'), 'true')
  await button('收起右侧栏').click()
  await toggle.click()
  await panel.getByText('还没有实施任务').waitFor()
  await mkdir(join(project, 'src'))
  await writeFile(join(project, 'src', 'roles.ts'), 'export const roles = [1]')
  await tab('文件').click()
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
  await tab('消息板').click()
  await panel.getByText('让报表在离线时也可用').waitFor()
  await button('收起右侧栏').click()
}
