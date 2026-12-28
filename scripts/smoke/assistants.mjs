import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { addProject, checkPicker } from './project-controls.mjs'
import { checkSurfaces } from '../check-surfaces.mjs'

export async function checkAssistants({
  page,
  snapshot,
  capture,
  roomId,
  root,
  dispatch,
  beforeDispatch,
}) {
  const role = (kind, name) => page.getByRole(kind, { name, exact: true })
  const button = (name) => role('button', name)
  const click = (name) => button(name).click()
  const settings = role('region', '设置')
  const section = (name) => settings.getByRole('button', { name, exact: true }).click()
  const input = role('textbox', '消息')
  const name = role('textbox', '称呼')
  const selected = role('checkbox', '协调 拾光')
  await click('小维')
  await input.fill('小维的草稿')
  await click('小维设置')
  assert.equal(await page.locator('dialog[open]').count(), 0)
  await settings.waitFor()
  assert.ok(await button('保存设置').isDisabled())
  await selected.check()
  const hold = Promise.withResolvers()
  beforeDispatch.set('setScope', () => hold.promise)
  try {
    await click('保存设置')
    await button('保存中…').waitFor()
    await page.keyboard.press('Escape')
    assert.ok(await button('返回聊天').isDisabled())
    assert.ok(await button('供应商').isDisabled())
    assert.ok(await button('取消').isDisabled())
    assert.ok(await settings.isVisible())
  } finally {
    beforeDispatch.delete('setScope')
    hold.resolve()
  }
  await click('新建助理')
  await name.fill(' 小维 ')
  await page.getByText('已有同名助理，请换一个称呼').waitFor()
  assert.ok(await button('创建助理').isDisabled())
  await name.fill('小禾')
  assert.equal(await selected.isChecked(), false)
  await page.getByRole('combobox', { name: '角色' }).selectOption('installed-agy')
  await addProject(page, '打开文件夹')
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === '协调 拾光',
  )
  assert.equal(await selected.isChecked(), false, '只打开项目不能自动获得协调权限')
  await addProject(page, '新建项目')
  await click('选择目录')
  await click('选择已有项目')
  assert.equal(await selected.isChecked(), true, '明确选择后才勾选')
  assert.equal((await snapshot()).rooms.length, 2, '未提交助理设置前不写入协调范围')
  await addProject(page, '新建项目')
  await click('选择目录')
  await click('选择已有项目')
  assert.equal(await selected.isChecked(), true, '重复选择不取消已有勾选')
  await capture('assistant-create')
  await click('创建助理')
  await button('小禾设置').waitFor()
  assert.equal(await input.inputValue(), '')
  await input.fill('小禾的草稿')
  const assistants = async () => (await snapshot()).rooms.filter((r) => r.kind === 'coordinator')
  const all = await assistants()
  assert.deepEqual(
    all.map((r) => r.name),
    ['小维', '小禾'],
  )
  assert.deepEqual(
    all.map((r) => r.coordinated),
    [[roomId], [roomId]],
  )
  assert.equal(all[1].leadId, 'installed-agy')
  await click('小维')
  assert.equal(await input.inputValue(), '小维的草稿')
  await click('设置')
  await settings.waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  await checkSurfaces(page, ['.settings-shell', '.settings-navigation', '.settings-main'])
  assert.equal(await input.count(), 0)
  assert.equal(
    await settings.getByRole('navigation', { name: '设置分类' }).getByRole('button').count(),
    5,
  )
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+N' : 'Control+N')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
  assert.equal((await snapshot()).rooms.length, 3)
  await capture('settings-assistants')
  await section('编辑助理 小禾')
  const filter = role('searchbox', '筛选项目')
  assert.equal(await filter.count(), 0, '只有一个项目和一条聊天时无需搜索')
  await name.fill('小北')
  await section('角色库')
  await settings.getByRole('searchbox', { name: '搜索角色' }).waitFor()
  await section('返回聊天')
  const unsaved = role('alert', '未保存的更改')
  await unsaved.waitFor()
  assert.match(await unsaved.innerText(), /助理/)
  assert.ok(await button('继续编辑').evaluate((el) => el === document.activeElement))
  assert.ok(
    await page.locator('.settings-pages .library-search input:visible').evaluate((el) => {
      el.focus()
      return document.activeElement !== el
    }),
    '处理离开提示时下方表单应暂停交互',
  )
  assert.equal(await page.locator('dialog[open]').count(), 0)
  await capture('unsaved-assistant')
  assert.ok(
    await page.locator('.settings-pages[inert]').evaluate((el) => {
      const page = [...el.children].find((node) => node.getBoundingClientRect().height > 0)
      return page && +getComputedStyle(page).opacity < 0.8
    }),
    '放弃更改确认时，下层禁用的页面应当变淡',
  )
  await section('继续编辑')
  assert.equal(await name.inputValue(), '小北')
  await selected.uncheck()
  await click('保存设置')
  await settings.waitFor()
  assert.deepEqual(
    (await assistants()).map((r) => r.coordinated),
    [[roomId], []],
  )
  await section('角色库')
  await button('Antigravity 角色详情').waitFor()
  assert.match(await button('Antigravity 角色详情').innerText(), /Auto/)
  assert.match(await button('Codex 角色详情').innerText(), /帮我批准/)
  await capture('settings-library')
  await section('项目')
  await section('设置项目 拾光')
  await button('保存设置').waitFor()
  await click('取消')
  await section('手机连接')
  const mobileSettings = role('region', '手机连接')
  assert.equal(await mobileSettings.getByText('小维', { exact: true }).count(), 0)
  assert.equal(await mobileSettings.getByText('小北', { exact: true }).count(), 0)
  await mobileSettings.getByText('拾光', { exact: true }).first().waitFor()
  await click('连接手机 拾光')
  await click('返回上一级')
  assert.ok(await button('连接手机 拾光').evaluate((el) => el === document.activeElement))
  await section('助理')
  await page.setViewportSize({ width: 632, height: 530 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await capture('settings-assistants-narrow')
  assert.ok(
    await settings.evaluate(
      (d) => d.clientWidth >= d.scrollWidth && d.clientHeight >= d.scrollHeight,
    ),
  )
  await section('返回聊天')
  await page.getByRole('searchbox').fill('小北')
  await page.getByRole('searchbox').press('Enter')
  await button('小北设置').waitFor()
  assert.equal(await input.inputValue(), '小禾的草稿')
  await page.setViewportSize({ width: 1100, height: 766 })
  const mode = page.locator('.permission-picker .truncate')
  assert.equal(await mode.innerText(), 'Auto')
  assert.ok(
    await mode.evaluate((el) => el.clientWidth >= el.scrollWidth),
    '宽屏要显示完整的批准方式',
  )
  await capture('assistants-dark')
  await click('收起侧栏')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
  await settings.waitFor()
  await section('新建助理')
  await name.fill('小南')
  await selected.check()
  const assignee = role('combobox', '角色')
  await assignee.selectOption('installed-codex')
  await assignee.selectOption(':create')
  const roleName = role('textbox', '角色名称')
  await roleName.waitFor()
  assert.ok(await button('创建角色').isDisabled())
  assert.equal(await roleName.getAttribute('aria-invalid'), 'false', '首次打开时不应报错')
  await roleName.fill('架构师')
  await role('textbox', '职责').fill('负责技术评估')
  await checkPicker(page)
  await role('combobox', '审批方式').selectOption('user')
  await click('创建角色')
  await name.waitFor()
  assert.equal(await name.inputValue(), '小南')
  assert.ok(await selected.isChecked())
  const architect = (await snapshot()).members.find((m) => m.name === '架构师')
  assert.equal(architect.persona.approval, 'user')
  assert.equal(await assignee.inputValue(), architect.id)
  await capture('assistant-role')
  await click('创建助理')
  await button('小南设置').waitFor()
  await button('执行权限 架构师 请求批准').waitFor()
  assert.equal((await assistants()).at(-1).leadId, architect.id)
  assert.equal((await assistants()).length, 3)
  await click('小南设置')
  await click('删除助理')
  await click('取消')
  await click('删除助理')
  await click('确认删除')
  await button('展开侧栏').click()
  await button('小南').waitFor({ state: 'hidden' })
  assert.equal((await assistants()).length, 2)
  await click('小北')
  assert.equal(await input.inputValue(), '小禾的草稿')
  await click('设置')
  await section('角色库')
  await button('架构师 角色详情').waitFor()
  await section('返回聊天')
  await click('小维')
  assert.equal(await input.inputValue(), '小维的草稿')

  // Searching a long list must reveal the active assistant, even after
  // the search results replace the navigation. Returning from an edit
  // should preserve the settings selection and the conversation.
  for (let i = 1; i <= 9; i++)
    await dispatch({
      type: 'createCoordinator',
      name: '助理 ' + i,
      leadId: 'installed-codex',
      projects: [],
    })
  const search = page.getByRole('searchbox')
  await search.fill('助理 9')
  await search.press('Enter')
  await button('助理 9设置').waitFor()
  const inView = async (selector) =>
    page.locator(selector).evaluate((item) => {
      const list = item.parentElement.getBoundingClientRect(),
        box = item.getBoundingClientRect()
      return box.top >= list.top - 1 && box.bottom <= list.bottom + 1
    })
  assert.ok(await inView('.assistant-list [aria-current]'), '应显示搜索选中的助理')
  await page.setViewportSize({ width: 840, height: 540 })
  await click('设置')
  const rows = settings.locator('.settings-rows:visible')
  const openLast = async () => {
    const item = rows.locator('[data-row-id]').last()
    await item.scrollIntoViewIfNeeded()
    const pos = await rows.evaluate((el) => el.scrollTop)
    assert.ok(pos > 0, '必须真正滚动列表才能验证返回位置')
    const id = await item.getAttribute('data-row-id')
    await item.click()
    return async () => {
      await rows.waitFor()
      const row = rows.locator('[data-row-id="' + id + '"]')
      assert.ok(Math.abs((await rows.evaluate((el) => el.scrollTop)) - pos) <= 1)
      assert.ok(
        await row.evaluate((el) => {
          const box = el.getBoundingClientRect()
          const clip = el.closest('.settings-rows').getBoundingClientRect()
          return (
            document.activeElement === el &&
            box.top >= clip.top - 1 &&
            box.bottom <= clip.bottom + 1
          )
        }),
        '返回时原来的条目应完整可见且获得焦点',
      )
    }
  }
  const afterCancel = await openLast()
  await name.waitFor()
  await page.keyboard.press('Escape')
  await afterCancel()
  const afterButton = await openLast()
  await click('取消')
  await afterButton()
  const afterEdit = await openLast()
  await name.fill('日程助理')
  await click('保存设置')
  await afterEdit()
  await button('编辑助理 日程助理').waitFor()
  await capture('settings-return')
  const focusedLabel = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'))
  await click('编辑助理 助理 4')
  await click('删除助理')
  await click('确认删除')
  await rows.waitFor()
  assert.equal(await focusedLabel(), '编辑助理 助理 5', '删除后选中接替原位置的助理')
  await page.keyboard.press('Enter')
  assert.equal(await name.inputValue(), '助理 5')
  await click('取消')
  for (let i = 1; i <= 10; i++) {
    await dispatch({
      type: 'savePersona',
      version: 0,
      memberId: 'installed-codex',
      mode: 'create',
      name: '审阅人 ' + i,
      instructions: '核对需求和改动',
    })
    const path = join(root, '方案 ' + i)
    await mkdir(path)
    await dispatch({ type: 'createRoom', name: '方案 ' + i, path, leadId: 'installed-agy' })
  }
  await section('角色库')
  const afterRole = await openLast()
  await click('返回上一级')
  await afterRole()
  const afterRoleSave = await openLast()
  await click('编辑角色')
  await role('textbox', '职责').fill('检查改动和验证记录')
  await click('保存角色')
  await afterRoleSave()
  const filterRole = role('searchbox', '搜索角色')
  await filterRole.fill('审阅人 10')
  await click('审阅人 10 角色详情')
  await click('编辑角色')
  await roleName.fill('质量负责人')
  await click('保存角色')
  await button('质量负责人 角色详情').waitFor()
  // The original account name remains searchable. A subsequent rename can
  // actually fall out of the current result set and must clear the filter.
  assert.equal(await filterRole.inputValue(), '审阅人 10')
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
    '质量负责人 角色详情',
  )
  await filterRole.fill('质量负责人')
  await click('质量负责人 角色详情')
  await click('编辑角色')
  await roleName.fill('测试负责人')
  await click('保存角色')
  await button('测试负责人 角色详情').waitFor()
  assert.equal(await filterRole.inputValue(), '')
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
    '测试负责人 角色详情',
  )
  const removeLast = async () => {
    const items = rows.locator('[data-row-id]')
    const next = await items.nth((await items.count()) - 2).getAttribute('aria-label')
    await items.last().click()
    await click('归档角色')
    await click('确认归档')
    await rows.waitFor()
    assert.ok(next)
    assert.equal(await focusedLabel(), next, '归档最后一个匹配项时回到上一项')
  }
  await filterRole.fill('审阅人')
  await removeLast()
  assert.equal(await filterRole.inputValue(), '审阅人')
  await filterRole.fill('架构师')
  await click('架构师 角色详情')
  await click('归档角色')
  await click('确认归档')
  await rows.waitFor()
  assert.equal(await filterRole.inputValue(), '架构师')
  assert.equal(await focusedLabel(), '搜索角色', '没有匹配项时应能直接改写搜索词')
  await section('项目')
  const afterProject = await openLast()
  await click('取消')
  await afterProject()
  const renamedProject = await openLast()
  const projectName = role('textbox', '项目名称')
  const folder = await projectName.inputValue()
  await projectName.fill('验证工程')
  await click('保存设置')
  await renamedProject()
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute('aria-label')),
    '设置项目 验证工程',
  )
  await click('设置项目 验证工程')
  assert.equal(await projectName.inputValue(), '验证工程')
  assert.ok(
    (await page.locator('.project-root:visible').getAttribute('title')).endsWith('/' + folder),
  )
  await projectName.fill('尚未保存')
  await page.keyboard.press('Escape')
  await unsaved.waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await projectName.inputValue(), '尚未保存')
  await click('返回上一级')
  await unsaved.waitFor()
  await click('放弃更改')
  await button('设置项目 验证工程').waitFor()
  await click('设置项目 验证工程')
  await projectName.fill('新的名称')
  await projectName.fill('验证工程')
  await click('返回上一级')
  assert.equal(await unsaved.count(), 0, '撤回更改后直接返回')
  await section('返回聊天')
  await button('日程助理设置').waitFor()
  await input.fill('检查今天的安排')
  await click('发送')
  await page.locator('article[data-status=done]').first().waitFor()
  const helper = await dispatch({
    type: 'savePersona',
    version: 0,
    mode: 'create',
    memberId: 'installed-codex',
    name: '临时助理',
    instructions: '整理项目动态',
  })
  await click('设置')
  await click('编辑助理 日程助理')
  await name.fill('我的日程')
  await assignee.selectOption(helper)
  await click('保存设置')
  await role('checkbox', '附带交接摘要').check()
  const summary = role('textbox', '交接摘要')
  await summary.fill('保留我手写的摘要')
  await page.keyboard.press('Escape')
  await unsaved.waitFor()
  await click('继续编辑')
  assert.equal(await summary.inputValue(), '保留我手写的摘要')
  await section('角色库')
  await click('临时助理 角色详情')
  await click('归档角色')
  await click('确认归档')
  await section('助理')
  assert.equal(await button('不再指定').count(), 0, '失效的角色不能默认为取消指定')
  assert.equal(await summary.inputValue(), '保留我手写的摘要')
  assert.ok(await button('更换并发送摘要').isDisabled())
  await click('取消')
  assert.equal(await name.inputValue(), '我的日程')
  assert.ok(await button('保存设置').isDisabled())
  assert.ok(await settings.getByText(/角色已归档/).isVisible())
  await assignee.selectOption('installed-codex')
  assert.ok(await button('保存设置').isEnabled())
  await click('取消')
  await click('新建助理')
  await name.fill('项目草稿')
  const kept = (await snapshot()).rooms.find(
    (r) => r.kind !== 'coordinator' && r.name !== '验证工程',
  )
  const keep = role('checkbox', '协调 ' + kept.name)
  await keep.check()
  const retiring = role('checkbox', '协调 验证工程')
  await retiring.check()
  await section('项目')
  await click('设置项目 验证工程')
  await click('移除项目')
  await click('确认移除')
  await section('助理')
  assert.equal(await name.inputValue(), '项目草稿')
  assert.ok(await keep.isChecked())
  assert.equal(await retiring.count(), 0)
  assert.match(await settings.locator('.scope-filter:visible').innerText(), /已选 1 个/)
  await click('创建助理')
  await button('项目草稿设置').waitFor()
  assert.deepEqual((await assistants()).at(-1).coordinated, [kept.id])
  await dispatch({
    type: 'savePersona',
    version: 0,
    mode: 'create',
    memberId: 'installed-codex',
    name: '临时成员',
    instructions: '整理项目动态',
  })
  await click('设置')
  await section('项目')
  await click('设置项目 ' + kept.name)
  await projectName.fill('保留名称')
  await click('添加项目成员')
  await click('加入 临时成员')
  await click('加入 1 人')
  await click('设为项目负责人')
  await section('角色库')
  await click('临时成员 角色详情')
  await click('归档角色')
  await click('确认归档')
  await section('项目')
  assert.ok(await button('保存设置').isDisabled())
  await click('移除失效选择')
  assert.equal(await projectName.inputValue(), '保留名称')
  assert.ok(await button('保存设置').isEnabled())
  await click('保存设置')
  const updated = (await snapshot()).rooms.find((r) => r.id === kept.id)
  assert.equal(updated.leadId, kept.leadId, '临时项目负责人失效后保留原分工')
  assert.deepEqual(updated.team, kept.team)
}
