import assert from 'node:assert/strict'
import { checkSurfaces } from '../check-surfaces.mjs'

export async function addProject(page, command) {
  await page.getByRole('button', { name: '添加项目', exact: true }).click()
  await page.getByRole('menuitem', { name: command + '…', exact: true }).click()
}

export async function checkProjectControls({ page, snapshot, capture, fileChoices, dispatch }) {
  const get = (role, name) => page.getByRole(role, { name, exact: true })
  const button = (name) => get('button', name)
  const add = button('添加项目')
  const menu = get('menu', '添加项目')
  const open = get('menuitem', '打开文件夹…')
  const create = get('menuitem', '新建项目…')
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
  const checkMenu = async () => {
    await menu.waitFor()
    await checkSurfaces(page, ['[role=menu]:popover-open'])
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), [
      '打开文件夹…',
      '新建项目…',
    ])
    const box = await menu.boundingBox()
    const trigger = await add.boundingBox()
    const { width, height } = page.viewportSize()
    assert.ok(
      box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height,
    )
    assert.ok(Math.abs(box.x + box.width - trigger.x - trigger.width) < 2, '菜单与按钮右侧对齐')
    assert.ok(
      box.y >= trigger.y + trigger.height || box.y + box.height <= trigger.y,
      '菜单不应遮挡触发按钮',
    )
  }
  await page.setViewportSize({ width: 1220, height: 788 })
  const projects = page.locator('.project-title').filter({ has: get('heading', '项目') })
  assert.equal(await projects.getByRole('button').count(), 1, '侧栏项目区只保留一个操作')
  const a = await button('新建助理').boundingBox()
  const p = await add.boundingBox()
  assert.equal(p.x + p.width / 2, a.x + a.width / 2)
  const visibleActions = () => page.locator('aside :is(.project-title,.project-row) > .icon')
    .evaluateAll(buttons=>buttons.filter(b=>getComputedStyle(b).opacity!=='0').map(b=>b.ariaLabel))
  await button('拾光').click()
  await page.mouse.move(520,80)
  assert.deepEqual(await visibleActions(),[],'只有一个项目或已选中时也隐藏操作')
  await get('heading','助理').hover()
  assert.deepEqual(await visibleActions(),['新建助理'])
  await get('heading','项目').hover()
  assert.deepEqual(await visibleActions(),['添加项目'])
  await button('拾光').hover()
  assert.deepEqual(await visibleActions(),['拾光的项目菜单','在拾光中新建聊天'])
  await page.mouse.move(520,80)
  assert.deepEqual(await visibleActions(),[])
  await capture('project-sidebar')
  await add.click()
  await checkMenu()
  await capture('project-menu')
  // The popover is visible before the browser delivers its toggle event.
  await menu.locator('[role="menuitem"]:focus').waitFor()
  assert.ok(await focused(open))
  await page.keyboard.press('ArrowUp')
  assert.ok(await focused(create))
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await focused(add))
  await add.press('ArrowDown')
  await open.waitFor()
  await checkMenu()
  await page.keyboard.press('End')
  assert.ok(await focused(create))
  await page.keyboard.press('Home')
  assert.ok(await focused(open))
  await page.getByRole('searchbox').click()
  assert.ok(await focused(page.getByRole('searchbox')))
  assert.equal(await menu.count(), 0)
  await add.click()
  await menu.waitFor()
  await page.evaluate(() => window.deliver(['room:shortcut', 'compose']))
  assert.equal(await menu.count(), 0, '键盘切换到输入框时收起添加菜单')
  assert.ok(await focused(get('textbox', '消息')))
  await addProject(page, '新建项目')
  await button('取消').click()
  await add.waitFor()
  assert.ok(await focused(add), '取消侧栏新建后回到添加入口')
  await button('设置').click()
  await button('项目').click()
  await add.click()
  await checkMenu()
  await page.keyboard.press('Escape')
  await add.waitFor()
  assert.ok(await focused(add), 'Esc 只收起项目菜单')
  await addProject(page, '新建项目')
  await button('取消').click()
  await add.waitFor()
  assert.ok(await focused(add), '在项目设置中取消新建后回到原入口')
  await button('返回聊天').click()
  await button('小维').click()
  await button('小维设置').click()
  const checkbox = get('checkbox', '协调 拾光')
  assert.ok((await checkbox.boundingBox()).height >= 24, '开关本身应容易点中')
  assert.equal(await checkbox.isChecked(), false)
  await checkPicker(page)
  const name = get('textbox', '称呼')
  await name.fill('小北')
  await page.setViewportSize({ width: 840, height: 600 })
  await capture('assistant-unchecked')
  await add.click()
  await checkMenu()
  await page.keyboard.press('Escape')
  assert.ok(await focused(add))
  assert.equal(await name.inputValue(), '小北')
  assert.equal(await get('alert', '未保存的更改').count(), 0)
  fileChoices.push('')
  await addProject(page, '打开文件夹')
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === '添加项目',
  )
  assert.equal(fileChoices.length, 0)
  assert.equal((await snapshot()).rooms.length, 2)
  await addProject(page, '新建项目')
  await button('取消').click()
  assert.ok(await focused(add))
  await checkbox.check()
  await capture('assistant-checked')
  await dispatch({ type: 'createRoom', name: '日程', leadId: 'installed-codex' })
  await get('checkbox', '协调 日程').waitFor()
  const filter = get('searchbox', '筛选项目')
  await filter.fill('找不到的项目')
  await page.getByText('没有匹配的项目').waitFor()
  await filter.fill('')
  assert.ok(await checkbox.isChecked())
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width: 1100, height: 766 })
    await checkPicker(page)
    await capture('assistant-scope-' + colorScheme)
    await add.click()
    await checkMenu()
    await capture('assistant-add-' + colorScheme)
    await page.keyboard.press('Escape')
    assert.ok(await focused(add))
    await page.setViewportSize({ width: 632, height: 530 })
    await checkPicker(page)
    assert.equal(await name.inputValue(), '小北')
    await capture('assistant-tight-' + colorScheme)
  }
}

export async function checkPicker(page) {
  const selects = page.locator('select:visible')
  const results = await selects.evaluateAll((nodes) =>
    nodes
      .filter((n) => getComputedStyle(n).opacity !== '0')
      .map((n) => {
        const s = getComputedStyle(n)
        const arrow = n.nextElementSibling
        const f = n.getBoundingClientRect()
        const b = arrow?.getBoundingClientRect()
        return {
          name: n.getAttribute('aria-label'),
          appearance: s.appearance,
          padding: parseFloat(s.paddingRight),
          inset: b && f.right - b.right,
          dy: b && Math.abs(f.y + f.height / 2 - b.y - b.height / 2),
          hit: b && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === n,
        }
      }),
  )
  assert.ok(results.length, '需要检查可见下拉框')
  for (const { name, appearance, padding, inset, dy, hit } of results) {
    assert.equal(appearance, 'none', name + ' 不应保留贴边的原生箭头')
    assert.ok(
      inset >= 9 && inset <= 13 && padding >= inset + 20 && dy < 1,
      name + ' 的箭头需要居中且不挤压文字',
    )
    assert.ok(hit, name + ' 的箭头区域应当直接点击原生选择框')
  }
}
