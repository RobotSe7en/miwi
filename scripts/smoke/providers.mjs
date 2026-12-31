import assert from 'node:assert/strict'
import { join } from 'node:path'
import { checkPicker } from './project-controls.mjs'

export async function checkRoleCatalog({ page, snapshot, dispatch, capture }) {
  const button = name => page.getByRole('button', { name, exact: true })
  await dispatch({
    type: 'savePersona', mode: 'create', memberId: 'installed-codex', version: 0,
    name: '审阅人', instructions: '核对方案', model: 'fixture',
  })
  await page.evaluate(() => {
    const models = window.room.models
    window.reads = 0
    window.room.models = async id => {
      window.reads++
      await new Promise(resolve => { window.finishRead = resolve })
      return models(id)
    }
  })
  await button('设置').click()
  await button('角色库').click()
  await button('审阅人 角色详情').click()
  await page.waitForFunction(() => window.reads === 1)
  const effort = page.getByRole('combobox', { name: '思考强度', exact: true })
  assert.ok(await effort.isVisible())
  assert.ok(await effort.isDisabled())
  await page.getByLabel('职责', { exact: true }).fill('核对文档')
  await capture('role-loading')
  assert.ok(await button('保存角色').isEnabled(), '只改职责无需等供应商返回目录')
  await button('保存角色').click()
  await button('Codex 角色详情').click()
  await page.evaluate(() => window.finishRead())
  await effort.selectOption('xhigh')
  assert.equal(await page.evaluate(() => window.reads), 1)
  const saved = (await snapshot()).members.find(m => m.name === '审阅人')
  assert.equal(saved.persona.instructions, '核对文档')
  assert.equal(saved.model, 'fixture')
  assert.equal(saved.persona.effort, undefined)
  assert.equal(saved.persona.approval, undefined)
}

export async function checkProviders({ page, bin, root, snapshot, capture }) {
  const by = (kind, name) => page.getByRole(kind, { name, exact: true })
  const click = (name) => by('button', name).click()
  const field = (name) => by('textbox', name)
  const select = (name) => by('combobox', name)
  const dialog = page.locator('dialog[open]')
  const agents = async () => (await snapshot()).members
  await click('设置')
  await click('供应商')
  const list = by('region', '供应商')
  await list.waitFor()
  assert.equal(await dialog.count(), 0)
  for (const [name, brand] of [
    ['Codex', 'codex'],
    ['Antigravity', 'agy'],
    ['Claude Code', 'claude'],
    ['DeepSeek Harness', 'dsh'],
    ['Pi', 'pi'],
  ]) {
    const row = list.getByRole('button', { name, exact: true })
    assert.equal(await row.locator('.avatar').getAttribute('data-brand'), brand)
    if (['codex', 'agy'].includes(brand)) assert.match(await row.innerText(), /已接入/)
    else {
      assert.equal((await row.innerText()).trim(), name)
      assert.equal(await row.getAttribute('aria-description'), '接入供应商')
    }
  }
  await capture('settings-providers')
  await click('重新扫描')
  await list.getByRole('status').waitFor()
  assert.equal((await agents()).length, 2)
  await click('DeepSeek Harness')
  assert.ok(await by('button', '接入供应商').isDisabled())
  assert.equal(await field('启动参数').inputValue(), '--profile\nacp')
  await capture('provider-dsh')
  await page.keyboard.press('Escape')
  await click('Antigravity')
  await click('添加账号')
  assert.equal(
    await field('启动参数').inputValue(),
    'acp\n--process-per-session\n--disable-telemetry',
  )
  await click('取消')
  await click('返回上一级')
  await click('Codex')
  assert.equal(await page.locator('.provider-account strong').innerText(), '默认账号')
  await click('检测连接')
  await by('region', 'Codex').getByRole('status').waitFor()
  await capture('provider-codex')
  await click('移除配置')
  assert.equal(await by('button', '确认移除').count(), 0)
  await by('button', '调整助理 小维').waitFor()
  await by('button', '调整项目 拾光').waitFor()
  assert.match(await by('region', '移除配置').innerText(), /Codex · 默认账号/)
  assert.match(await by('button', '调整项目 拾光').innerText(), /Codex/)
  await capture('provider-in-use')
  await click('调整项目 拾光')
  await by('region', '项目设置').waitFor()
  await click('返回上一级')
  await by('button', '调整项目 拾光').waitFor()
  await click('取消')
  await click('Codex 角色详情')
  assert.equal(await field('角色名称').inputValue(), 'Codex')
  assert.equal(await by('button', '编辑角色').count(), 0)
  assert.equal(await by('button', '新建角色').count(), 0)
  await click('检测连接')
  await by('region', '编辑角色').getByRole('status').waitFor()
  await click('归档角色')
  assert.equal(await by('button', '确认归档').count(), 0)
  await click('调整助理 小维')
  await field('称呼').waitFor()
  await click('取消')
  await by('button', '调整助理 小维').waitFor()
  await click('取消')
  await click('返回上一级')
  await click('新建角色')
  await field('角色名称').fill('测试工程师')
  await field('职责').fill('验证产品行为')
  await click('创建角色')
  await by('button', '测试工程师 角色详情').waitFor()
  const activeRow = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'))
  assert.equal(await activeRow(), '测试工程师 角色详情', '新角色可以直接继续编辑')
  await page.keyboard.press('Enter')
  await click('返回上一级')
  assert.equal(await activeRow(), '测试工程师 角色详情')
  await click('新建角色')
  await field('角色名称').fill('临时审阅人')
  await field('职责').fill('查看测试记录')
  await click('创建角色')
  await click('临时审阅人 角色详情')
  await click('归档角色')
  await click('确认归档')
  await by('button', '测试工程师 角色详情').waitFor()
  assert.equal(await activeRow(), '测试工程师 角色详情', '从供应商页归档最后一行回到相邻角色')
  await click('返回上一级')
  assert.equal(await list.getByRole('button', { name: 'Codex', exact: true }).count(), 1)
  await click('Codex')
  await click('添加账号')
  await field('角色名称').fill('个人账号')
  await field('配置目录').fill(join(root, 'personal'))
  await click('接入供应商')
  await select('账号').waitFor()
  const personal = (await agents()).find((m) => m.name === '个人账号')
  assert.equal(personal.home, join(root, 'personal'))
  assert.equal(personal.executable, join(bin, 'codex'))
  assert.equal(await select('账号').inputValue(), personal.id)
  await select('账号').selectOption('installed-codex')
  await page.setViewportSize({ width: 840, height: 600 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await checkPicker(page)
  await capture('provider-accounts')
  await click('修改配置')
  assert.equal(
    await page.locator('.settings-form:visible .identity strong').innerText(),
    'Codex · 默认账号',
  )
  await field('配置目录').fill(join(root, 'work'))
  const homeId = await field('配置目录').getAttribute('id')
  await click('返回聊天')
  await by('alert', '未保存的更改').waitFor()
  const resumed = await by('button', '继续编辑').evaluate((button, id) => {
    return new Promise((resolve) => {
      requestAnimationFrame(() => resolve(document.activeElement?.id === id))
      button.click()
    })
  }, homeId)
  assert.ok(resumed, '继续编辑应在下次绘制前还原光标，避免抢走用户刚切换的焦点')
  assert.equal(await field('配置目录').inputValue(), join(root, 'work'))
  await field('配置目录').blur()
  for (const [label, value] of [
    ['配置目录', join(root, 'work')],
    ['可执行文件', join(bin, 'codex')],
  ]) {
    const control = field(label)
    assert.equal(await control.getAttribute('title'), value)
    assert.equal(await control.inputValue(), value)
    const preview = control.locator('..').locator('span[aria-hidden=true]')
    assert.equal(await preview.count(), 1, '长路径需要明确标出省略的位置')
    assert.equal(await preview.innerText(), value)
    await control.fill('/' + '很长的本机目录/'.repeat(10) + 'bin/codex')
    await control.blur()
    assert.ok(
      await preview.evaluate((el) => {
        const style = getComputedStyle(el)
        return (
          style.direction === 'rtl' &&
          style.textOverflow === 'ellipsis' &&
          el.firstElementChild.dir === 'ltr' &&
          el.scrollWidth > el.clientWidth
        )
      }),
      '省略路径开头，保持文件名与斜杠的顺序',
    )
    await control.focus()
    assert.ok(await preview.isHidden())
    await control.fill(value)
    await control.blur()
    assert.ok(await preview.isVisible())
  }
  await capture('provider-config')
  await click('保存配置')
  await by('button', '修改配置').waitFor()
  const people = await agents()
  assert.equal(people.find((m) => m.name === '测试工程师').home, join(root, 'work'))
  assert.equal(people.find((m) => m.name === 'Codex').home, join(root, 'work'))
  assert.equal(people.find((m) => m.name === '个人账号').home, join(root, 'personal'))
  await select('账号').selectOption(personal.id)
  await click('移除配置')
  await click('取消')
  await click('移除配置')
  await click('确认移除')
  await list.waitFor()
  assert.equal((await agents()).find((m) => m.name === '个人账号').archived, true)
  await capture('providers-dark')
  await click('角色库')
  assert.equal(await select('选择新角色的供应商').locator('option:enabled').count(), 2)
  await click('测试工程师 角色详情')
  assert.equal(await field('职责').inputValue(), '验证产品行为')
  assert.equal(await by('button', '编辑角色').count(), 0)
  assert.equal(await by('button', '新建角色').count(), 0)
  await select('思考强度').locator('option[value="high"]').waitFor({ state: 'attached' })
  await capture('role-editor')
  await field('职责').fill('未保存的旧草稿')
  await field('职责').evaluate((el) => el.setSelectionRange(2, 5))
  await click('供应商')
  await click('返回聊天')
  assert.match(await by('alert', '未保存的更改').innerText(), /角色库/)
  await click('继续编辑')
  assert.equal(await field('职责').inputValue(), '未保存的旧草稿')
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.ok(
    await field('职责').evaluate(
      (el) => document.activeElement === el && el.selectionStart === 2 && el.selectionEnd === 5,
    ),
    '继续编辑应把光标放回原来的文字选区',
  )
  await click('供应商')
  await click('Codex')
  await click('测试工程师 角色详情')
  await field('职责').fill('已经更新')
  await select('审批方式').selectOption('user')
  await click('保存角色')
  await by('button', '测试工程师 角色详情').waitFor()
  assert.equal(await activeRow(), '测试工程师 角色详情', '保存角色以后应回到之前的入口')
  await click('角色库')
  await by('button', '重新载入').waitFor()
  const unobstructed = async () =>
    assert.ok(
      await by('button', '重新载入').evaluate((el) => {
        const b = el.getBoundingClientRect()
        return (
          b.y >= 0 &&
          b.bottom <= innerHeight &&
          el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
        )
      }),
      '重新载入入口不能被底部操作遮挡',
    )
  await unobstructed()
  assert.ok(await by('button', '保存角色').isDisabled())
  assert.equal(await field('职责').inputValue(), '未保存的旧草稿')
  await click('重新载入')
  assert.equal(await field('职责').inputValue(), '已经更新')
  await page.keyboard.press('Escape')
  await by('button', '测试工程师 角色详情').waitFor()
  assert.equal(await activeRow(), '测试工程师 角色详情')
  await click('测试工程师 角色详情')
  assert.equal(await select('审批方式').inputValue(), 'user')
  await field('职责').fill('保留编辑草稿')
  await click('归档角色')
  await page.keyboard.press('Escape')
  assert.equal(await field('职责').inputValue(), '保留编辑草稿')
  await click('取消')
  await by('button', '测试工程师 角色详情').waitFor()
  assert.equal(await activeRow(), '测试工程师 角色详情')
  await click('返回聊天')
  await by('textbox', '消息').waitFor()

  // The same assignment is accessible from the project and from an account.
  // A dirty form in a different section must not silently overwrite a newer save.
  await click('设置')
  await click('项目')
  await click('设置项目 拾光')
  await click('配置 Codex')
  await field('项目分工').fill('尚未保存的分工')
  await click('供应商')
  await click('Codex')
  await click('移除配置')
  await click('调整项目 拾光')
  await click('配置 Codex')
  await field('项目分工').fill('实施与测试')
  await click('保存设置')
  await by('button', '调整项目 拾光').waitFor()
  await click('项目')
  assert.equal(await field('项目分工').inputValue(), '尚未保存的分工')
  assert.ok(await by('button', '保存设置').isDisabled(), '不能覆盖另一个入口保存的新分工')
  await unobstructed()
  await capture('stale-team')
  await click('重新载入')
  assert.equal(await field('项目分工').inputValue(), '实施与测试')
  await click('供应商')
  await click('调整项目 拾光')
  await click('配置 Codex')
  await field('项目分工').fill('编写测试')
  await click('保存设置')
  await by('button', '调整项目 拾光').waitFor()
  await click('项目')
  assert.equal(await field('项目分工').inputValue(), '编写测试', '未修改的表单自动同步')
  assert.equal(await by('button', '重新载入').count(), 0)
  await click('助理')
  await click('编辑助理 小维')
  await field('称呼').fill('本地未保存')
  await click('供应商')
  await click('调整助理 小维')
  await field('称呼').fill('小安')
  await click('保存设置')
  await by('button', '调整助理 小安').waitFor()
  await click('助理')
  assert.equal(await field('称呼').inputValue(), '本地未保存')
  assert.ok(await by('button', '保存设置').isDisabled(), '旧的助理设置不能覆盖改名')
  await unobstructed()
  await click('重新载入')
  assert.equal(await field('称呼').inputValue(), '小安')
  await click('供应商')
  await click('调整助理 小安')
  await field('称呼').fill('雨声')
  await click('保存设置')
  await by('button', '调整助理 雨声').waitFor()
  await click('助理')
  assert.equal(await field('称呼').inputValue(), '雨声')
  assert.ok(await by('button', '保存设置').isDisabled())
  await click('返回聊天')
  await by('textbox', '消息').waitFor()
}
