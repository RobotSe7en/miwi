import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { install } from '../../fixtures/native/install.mjs'
import { addProject, checkPicker } from './project-controls.mjs'
import { checkSurfaces } from '../check-surfaces.mjs'

async function projectBackground(folder) {
  return folder.evaluate(async name => {
    const row = name.closest('.project-row')
    const color = el => getComputedStyle(el).backgroundColor
    await Promise.all(row.getAnimations({subtree:true})
      .filter(animation => animation instanceof CSSTransition)
      .map(animation => animation.finished))
    const base = color(row.closest('aside'))
    const fill = color(row)
    const children = Array.from(row.querySelectorAll(':scope > button'), color)
    return {
      fill,
      highlighted: fill !== base && fill !== 'rgba(0, 0, 0, 0)',
      overlays: children.filter(c => c !== 'rgba(0, 0, 0, 0)'),
    }
  })
}

async function checkRowGaps(list) {
  const touching = await list.evaluate(el => {
    const rows = [...el.children].filter(row => row.getClientRects().length)
    return rows.slice(1).filter((row,i) =>
      row.getBoundingClientRect().top - rows[i].getBoundingClientRect().bottom < 2
    ).map(row => row.className)
  })
  assert.deepEqual(touching, [], '相邻行的悬停与选中背景之间留出空隙')
}

export async function checkManualConnection({ page, bin, snapshot, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await install(bin, 'pi')
  await button('重新扫描').click()
  await page.getByText('在项目中使用 Pi', { exact: true }).waitFor()
  assert.equal(await button('发送').count(), 0, '不支持协调的工具不展示发不出去的输入框')
  await capture('project-only')
  await button('选择项目文件夹').click()
  await button('收件人 Pi').waitFor()
  await button('小维').click()
  await button('接入供应商').click()
  await install(bin, 'codex')
  const program = page.getByRole('textbox', { name: '可执行文件' })
  await program.fill(join(bin, 'codex'))
  const save = button('接入并用于小维')
  assert.equal(await save.count(), 1, '首次手动接入要明确告知将用于当前助理')
  await capture('manual-connection')
  await save.click()
  await page.locator('.composer').waitFor()
  const { rooms, members, entries } = await snapshot()
  assert.equal(rooms[0].leadId, members.find((m) => m.driver === 'codex').id)
  assert.equal(rooms[1].leadId, members.find((m) => m.driver === 'pi').id)
  assert.equal(entries.length, 0)
  assert.equal(await page.locator('.recipient').innerText(), 'Codex')
  await page.getByRole('textbox', { name: '消息', exact: true }).fill('现在可以直接发送')
  assert.ok(await button('发送').isEnabled())
}

export async function checkWelcome({ page, bin, snapshot, capture }) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.getByText('未找到本机编程工具').waitFor()
  assert.equal(await page.locator('article').count(), 0)
  assert.equal(await button('发送').count(), 0)
  await button('接入供应商').click()
  await button('接入并用于小维').waitFor()
  await button('取消').click()
  await install(bin, 'codex')
  await button('重新扫描').click()
  await page.locator('.composer').waitFor()
  assert.equal(await page.locator('.recipient').innerText(), 'Codex')
  await page.emulateMedia({ colorScheme: 'dark' })
  await capture('welcome-dark')
  await install(bin, 'agy')
  await page.reload()
  await button('设置').click()
  await button('角色库').click()
  await button('Antigravity 角色详情').waitFor()
  const { entries, members } = await snapshot()
  assert.equal(entries.length, 0)
  assert.deepEqual(
    members.map((m) => m.name),
    ['Codex', 'Antigravity'],
  )
  await button('项目').click()
  await addProject(page, '打开文件夹')
  const item = button('设置项目 拾光')
  await item.waitFor()
  const focused = (locator) => locator.evaluate((el) => document.activeElement === el)
  assert.ok(await focused(item), '新打开的目录应获得焦点')
  await addProject(page, '打开文件夹')
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === '设置项目 拾光',
  )
  assert.equal((await snapshot()).rooms.length, 2, '再次打开已有目录不增加聊天')
  await item.click()
  await button('移除项目').click()
  const confirmation = page.getByRole('region', { name: '移除项目' })
  assert.match(await confirmation.innerText(), /拾光.*聊天.*项目文件会保留/)
  await button('取消').click()
  assert.equal((await snapshot()).rooms.length, 2)
  await button('移除项目').click()
  await button('确认移除').click()
  await page.getByText('暂无项目', { exact: true }).waitFor()
  assert.ok(await focused(button('添加项目')), '空列表的焦点应落在添加项目')
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '打开文件夹…' }).waitFor()
  assert.ok(await focused(page.getByRole('menuitem',{name:'打开文件夹…'})), '按回车打开菜单就能直接选择首项')
  await page.keyboard.press('Enter')
  await item.waitFor()
  assert.ok(await focused(item))
  await button('返回聊天').click()
  await button('小维设置').waitFor()
}

export async function checkNavigation({
  page,
  root,
  project,
  roomId,
  dispatch,
  capture,
  snapshot,
  fileChoices,
}) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const input = page.getByLabel('消息', { exact: true })
  const departments = [
    '甲组/同名应用',
    '乙组/同名应用',
    '星云实验室',
    ...Array.from({ length: 20 }, (_, i) => '项目' + i),
  ]
  for (const label of departments) {
    const path = join(root, label)
    await mkdir(path, { recursive: true })
    await dispatch({
      type: 'createRoom',
      name: label.split('/').at(-1),
      path,
      leadId: 'installed-codex',
    })
  }
  for (let i = 0; i < 12; i++) {
    const id = await dispatch({ type: 'createRoom', name: '协作' + i, path: project, fromRoomId: roomId })
    await dispatch({ type: 'renameChat', roomId:id, from:'', title:'协作' })
  }
  await button('小维').click()
  const repos = page.locator('.repo-name')
  assert.equal(await repos.count(), 24)
  assert.equal(await page.locator('.repo-toggle').count(), 0)
  assert.equal(await page.locator('.project-row > .repo-name + .project-settings ~ .new-chat').count(), 24)
  const projectSettings = button('星云实验室的项目菜单')
  const previousTitle=await page.locator('header h1').innerText()
  await projectSettings.click()
  await page.getByRole('menuitem',{name:'设置',exact:true}).click()
  await page.getByRole('region',{name:'项目设置'}).waitFor()
  assert.equal(await page.getByRole('textbox',{name:'项目名称'}).inputValue(),'星云实验室')
  await button('返回聊天').click()
  assert.equal(await page.locator('header h1').innerText(), previousTitle)
  assert.ok(await projectSettings.evaluate(el=>document.activeElement===el))
  const pens = page.locator('.project-row .new-chat')
  if (await page.evaluate(() => matchMedia('(hover:hover) and (pointer:fine)').matches)) {
    await page.mouse.move(510,40)
    assert.ok(await pens.evaluateAll(nodes=>nodes.filter(el=>getComputedStyle(el).opacity==='1').length<=1),
      '多项目列表默认不重复展示一列写字按钮')
    await page.locator('.project-row .project-settings').first().focus()
    await page.keyboard.press('Tab')
    assert.ok(await pens.first().evaluate(el=>el===document.activeElement),'键盘可直接访问新聊天')
    assert.equal(await pens.first().evaluate(el=>getComputedStyle(el).opacity),'1')
  }
  const projectButton = button('星云实验室')
  assert.equal(await projectButton.getAttribute('aria-expanded'), 'false')
  const folderIcon = () => projectButton.locator(':scope > svg').first().evaluate(el => {
    const { x, y, width, height } = el.getBBox()
    return {
      shape: el.innerHTML,
      bounds: [x, y, width, height].map(value => Math.round(value * 10) / 10),
      stroke: el.getAttribute('stroke-width'),
    }
  })
  const closedFolder = await folderIcon()
  const align = async (selector) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => el.getBoundingClientRect().x)
  assert.equal(await align('.repo-name > svg'), await align('.master-link > .avatar'))
  assert.equal(await align('.repo-name .truncate'), await align('.master-link .truncate'))
  await page.setViewportSize({ width: 790, height: 620 })
  for (const name of departments.slice(0, 3)) {
    const label = button(name).locator('.truncate')
    assert.ok(await label.evaluate((el) => el.scrollWidth <= el.clientWidth), name)
  }
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme })
    await checkSurfaces(page, ['aside', 'main', '.composer'])
    assert.ok(await page.locator('aside').evaluate((el) => el.scrollWidth <= el.clientWidth))
    const tiny = await page
      .locator('aside button:visible')
      .evaluateAll((rows) =>
        rows.filter((el) => el.offsetWidth < 24 || el.offsetHeight < 24).map((el) => el.className),
      )
    assert.deepEqual(tiny, [])
    await capture('projects-' + colorScheme)
  }
  await button('星云实验室').press('ArrowRight')
  assert.equal(await projectButton.getAttribute('aria-expanded'), 'true')
  const openFolder = await folderIcon()
  assert.notEqual(openFolder.shape, closedFolder.shape, '展开项目时显示打开的文件夹')
  assert.deepEqual(openFolder.bounds, closedFolder.bounds, '开合时图标轮廓的大小和位置保持一致')
  assert.equal(openFolder.stroke, closedFolder.stroke)
  await button('星云实验室').press('ArrowLeft')
  assert.equal(await projectButton.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await folderIcon(), closedFolder)
  const actions = [projectButton, projectSettings, button('在星云实验室中新建聊天')]
  const backgrounds = async () => {
    const fills = new Set()
    for (const action of actions) {
      await action.hover()
      const { fill, highlighted, overlays } = await projectBackground(projectButton)
      assert.ok(highlighted, '悬停在文件夹或右侧按钮时，整行高亮')
      assert.deepEqual(overlays, [], '项目名、设置和新聊天共用同一层背景')
      fills.add(fill)
    }
    assert.equal(fills.size, 1, '移动到行尾的操作按钮时，背景保持一致')
    return [...fills][0]
  }
  const hover = await backgrounds()
  await projectButton.click()
  assert.equal(await projectButton.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await folderIcon(), openFolder)
  await capture('project-folders')
  await projectButton.click()
  assert.equal(await projectButton.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await folderIcon(), closedFolder, '当前项目收起后也显示合上的文件夹')
  await page.mouse.move(510,40)
  const selectedRow = await projectBackground(projectButton)
  assert.ok(selectedRow.highlighted)
  assert.notEqual(selectedRow.fill, hover, '选中和悬停易于区分')
  assert.equal(await backgrounds(), selectedRow.fill, '悬停在已选项目上保留整行选中色')
  await projectButton.click()
  assert.equal(await projectButton.getAttribute('aria-expanded'), 'true')
  const search = page.getByRole('searchbox')
  await search.fill('同名应用')
  const results = page.getByRole('listbox', { name: '搜索结果' })
  assert.equal(await results.getByRole('option').count(), 2)
  await checkRowGaps(results)
  assert.equal(await page.locator('aside h2').innerText(), '搜索结果')
  assert.equal(await button('添加项目').count(), 0)
  await search.press('ArrowDown')
  const selected = await results.locator('[aria-selected=true]').getAttribute('aria-label')
  await button('设置').click()
  await button('返回聊天').click()
  assert.equal(await search.inputValue(), '同名应用')
  assert.equal(await results.locator('[aria-selected=true]').getAttribute('aria-label'), selected)
  await search.press('Enter')
  assert.ok(selected.includes(await page.locator('.repo-name[aria-current] .truncate').innerText()))
  await input.fill('独立的项目草稿')
  await button('小维').click()
  assert.equal(await input.inputValue(), '')
  await button('拾光').click()
  assert.equal(await button('拾光').getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('.project-person').filter({ hasText: 'Antigravity' }).count(), 1)
  const lead = page.locator('.project-person').filter({ hasText: 'Antigravity' })
  const activeGroup = page.locator('.thread-group').filter({has:lead})
  await checkRowGaps(activeGroup)
  await lead.hover()
  assert.equal((await projectBackground(button('拾光'))).highlighted, false, '选中子项时不重复选中父文件夹')
  assert.equal(await lead.locator('small').innerText(), '项目负责人')
  assert.ok(await lead.locator('small').evaluate((el) => el.scrollWidth <= el.clientWidth))
  const ordinals=await page.locator('.thread .thread-number').evaluateAll(nodes=>nodes
    .filter(n=>/^#\d+$/.test(n.innerText)).map(n=>{
      const title=n.closest('.thread').querySelector('span.truncate').getBoundingClientRect()
      const tag=n.getBoundingClientRect()
      return Math.abs(title.top+title.height/2-tag.top-tag.height/2)
    }))
  assert.ok(ordinals.length && ordinals.every(distance=>distance<2),'短编号与标题应在同一行')
  await capture('project-lead-narrow')
  const list = page.locator('nav.projects')
  const pos = await list.evaluate((el) => {
    el.scrollTop = Math.round(el.scrollHeight / 3)
    return el.scrollTop
  })
  assert.ok(pos > 0)
  await button('设置').click()
  await button('返回聊天').click()
  assert.equal(await list.evaluate((el) => el.scrollTop), pos)
  await button('在拾光中新建聊天').click()
  await button('收件人 Antigravity').waitFor()
  assert.equal(await input.inputValue(), '')
  await addProject(page, '新建项目')
  const field = page.getByRole('textbox', { name: '项目名称' })
  await checkPicker(page)
  await field.fill('规划')
  await button('创建项目').click()
  await button('在规划中新建聊天').click()
  await page.locator('header h1').filter({hasText:'新聊天'}).waitFor()
  assert.doesNotMatch(await page.locator('.head-title').innerText(), /#\d+/, '空项目不占用聊天序号')
  const history = page.locator('.thread-group').filter({has:button('规划')}).locator('.thread')
  assert.equal(await history.count(),0,'空白新聊天不占历史行')
  const before = (await snapshot()).rooms.length
  await button('在规划中新建聊天').click()
  assert.equal((await snapshot()).rooms.length, before, '重复点击不产生多条空聊天')
  await input.fill('先放在这里的想法')
  await button('在规划中新建聊天').click()
  await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === '')
  assert.equal((await snapshot()).rooms.length, before,'另开聊天时旧草稿只留在内存')
  assert.equal(await history.count(),1)
  assert.match(await history.innerText(),/草稿/)
  assert.equal(await button('规划').count(), 1)
  assert.equal(await repos.count(), 25)
  const folder = join(root, 'nested-app')
  await mkdir(folder)
  fileChoices.push(folder)
  await addProject(page, '新建项目')
  await button('选择目录').click()
  await page.waitForFunction(
    () => document.querySelector('[aria-label="项目名称"]')?.value === 'nested-app',
  )
  await field.fill('小维文档')
  await button('创建项目').click()
  await button('小维文档').waitFor()
  const roomCount = (await snapshot()).rooms.length
  fileChoices.push(folder)
  await addProject(page, '新建项目')
  await field.fill('这个名字不应该被忽略')
  await button('选择目录').click()
  const openExisting = button('打开已有项目')
  await openExisting.waitFor()
  const settings = page.getByRole('region', { name: '设置' })
  assert.ok(await settings.getByText('小维文档', { exact: true }).isVisible())
  assert.equal(await field.count(), 0)
  assert.equal(await settings.getByRole('combobox', { name: '项目负责人' }).count(), 0)
  await button('取消选择').click()
  assert.equal(await field.inputValue(), '这个名字不应该被忽略')
  fileChoices.push(folder)
  await button('选择目录').click()
  // Focus search as soon as the sidebar becomes available, before the next frame.
  await page.evaluate(()=>{
    const observer = new MutationObserver(()=>{
      const search = document.querySelector('aside input[type=search]')
      if (!search?.getClientRects().length) return
      observer.disconnect()
      search.focus()
    })
    observer.observe(document.body,{childList:true,attributes:true,subtree:true})
  })
  await openExisting.click()
  await input.waitFor()
  assert.equal(await search.evaluate(async el=>{
    await new Promise(resolve=>requestAnimationFrame(resolve))
    return document.activeElement === el
  }),true,'回到项目后输入框不能抢走侧栏搜索的焦点')
  assert.equal((await snapshot()).rooms.length, roomCount)
  assert.equal(await button('小维文档').count(), 1)
  await search.fill('小维')
  await search.press('Enter')
  await button('小维设置').waitFor()
}
