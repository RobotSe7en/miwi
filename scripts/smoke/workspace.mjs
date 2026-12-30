import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { addProject } from './project-controls.mjs'
import { checkSurfaces } from '../check-surfaces.mjs'

const leadId='installed-agy', coder='installed-codex'

function controls(page) {
  const button = name=>page.getByRole('button',{name,exact:true})
  const input = page.getByLabel('消息',{exact:true})
  return {button,input,click:name=>button(name).click()}
}

export async function checkWorkspace({page, root, roomId, dispatch, snapshot, capture, fileChoices}) {
  const {input,click,button}=controls(page)
  const dock = await page.evaluate(async () => {
    const icon = new Image()
    icon.src = '/icon-512.png'
    await icon.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')
    ctx.drawImage(icon,0,0,64,64)
    const alpha = (x,y) => ctx.getImageData(x,y,1,1).data[3]
    return {
      size:[icon.naturalWidth,icon.naturalHeight],
      edges:[alpha(2,32),alpha(61,32),alpha(32,2),alpha(32,61)],
      center:alpha(32,32),
    }
  })
  assert.deepEqual(dock,{size:[512,512],edges:[0,0,0,0],center:255},'源码启动的 Dock 图标应有透明的四周留白')
  await click('小维')
  await click('设置')
  await click('角色库')
  assert.equal(await page.title(),'wim')
  for (const [name, brand] of [
    ['Codex', 'codex'],
    ['Antigravity', 'agy'],
  ]) {
    const icon = page.getByRole('button', { name: name + ' 角色详情' }).locator('.avatar')
    assert.equal(await icon.getAttribute('data-brand'), brand)
    assert.equal(await icon.innerText(), '')
    assert.match(
      await icon.evaluate((el) => getComputedStyle(el, '::before').backgroundImage),
      /data:image/,
    )
  }
  await click('返回聊天')
  assert.equal(await page.locator('.recipient .avatar').getAttribute('data-brand'), 'codex')
  const whites = await page.locator('.recipient .avatar').evaluate(async (el) => {
    const icon = new Image()
    icon.src = getComputedStyle(el, '::before').backgroundImage.slice(5, -2)
    await icon.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 192
    const ctx = canvas.getContext('2d')
    ctx.drawImage(icon, 0, 0, 192, 192)
    const pixels = ctx.getImageData(0, 0, 192, 192).data
    let edge = 0,
      center = 0
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.min(...pixels.subarray(i, i + 4)) < 243) continue
      const x = (i / 4) % 192,
        y = Math.floor(i / 768)
      if (Math.hypot(x - 96, y - 96) > 54) edge++
      else center++
    }
    return { edge, center }
  })
  assert.equal(whites.edge, 0, 'Codex 的云朵外沿不能有白底或白色光圈')
  assert.ok(whites.center > 80, '深浅色都要保留中间白色的终端标记')

  for(const colorScheme of ['dark','light']){
    await page.emulateMedia({colorScheme})
    await checkSurfaces(page,['html','.workspace','aside','main','.composer','.master-link'])
    await click('小维设置')
    await checkSurfaces(page,['.settings-pane','.scope-list'])
    assert.equal(await page.locator('.scope-list input:checked').count(),0)
    await click('返回聊天')
  }
  await input.fill('留在小维的草稿')
  await page.setViewportSize({width:790,height:620})
  await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+k')
  const search = page.getByRole('searchbox')
  assert.ok(await search.evaluate(el=>el===document.activeElement))
  await search.fill('Antigravity')
  await page.getByRole('option').filter({hasText:'拾光'}).first().click()
  await button('收件人 Antigravity').waitFor()
  await input.fill('单独写给产品经理')
  await click('小维')
  assert.equal(await input.inputValue(),'留在小维的草稿')
  await click('拾光')
  await input.fill('先讨论离线授权检查')
  await click('发送')
  await page.locator('.permission').waitFor()
  assert.equal(await page.locator('.project-person .draft-dot').count(),1)
  assert.equal(await page.locator('.thread[data-target=true] .draft-flag').count(),0)
  assert.equal(await input.inputValue(),'')
  await capture('permission')
  await click('拒绝')
  await page.locator('article[data-status=done]').waitFor()
  assert.equal(await page.locator('.permission').count(),0)
  await page.getByRole('combobox',{name:'项目负责人',exact:true}).selectOption(coder)
  const handover = page.getByRole('dialog',{name:'更换项目负责人'})
  await handover.getByRole('checkbox',{name:'附带交接摘要'}).check()
  const summary = handover.getByRole('textbox',{name:'交接摘要'})
  await summary.fill('我手写的交接要点')
  await summary.press('Escape')
  const unsaved=handover.getByRole('alert',{name:'未保存的更改'})
  assert.ok(await unsaved.isVisible(), '快捷更换负责人也应保护手写的交接摘要')
  await unsaved.getByRole('button',{name:'继续编辑'}).click()
  assert.equal(await summary.inputValue(),'我手写的交接要点')
  assert.ok(await summary.evaluate(el=>el===document.activeElement))
  await handover.getByRole('button',{name:'关闭'}).click()
  await unsaved.getByRole('button',{name:'放弃更改'}).click()
  assert.equal(await handover.count(),0)
  assert.equal((await snapshot()).rooms.find(r=>r.id===roomId).leadId,leadId)
  assert.equal(await page.locator('header .team-settings').count(),0)
  await click('拾光的项目菜单')
  await page.getByRole('menuitem',{name:'设置',exact:true}).click()
  await page.getByRole('region',{name:'项目设置'}).waitFor()
  await checkSurfaces(page,['.settings-pane'])
  assert.equal(await page.getByRole('textbox',{name:'项目名称'}).inputValue(),'拾光')
  assert.equal(await page.getByRole('textbox',{name:'项目名称'}).evaluate(el=>el===document.activeElement),false)
  await capture('project-settings')
  const privacy=page.locator('summary').filter({hasText:'数据与隐私'})
  await privacy.click()
  const access=await page.locator('.settings-pane .metadata').innerText()
  assert.match(access,/聊天查阅（含单聊）/)
  assert.match(access,/Antigravity、小维/)
  await capture('project-privacy')
  await privacy.click()
  assert.ok(await page.getByRole('button',{name:'修改项目名称',exact:true}).isVisible())
  await click('修改项目名称')
  assert.ok(await page.getByRole('textbox',{name:'项目名称'}).evaluate(el=>
    el===document.activeElement && el.selectionStart===0 && el.selectionEnd===el.value.length))
  await page.keyboard.press('Tab')
  assert.match(await page.locator('.settings-pane').innerText(),/项目负责人/)
  await click('返回聊天')

  const path=join(root,'账本')
  await mkdir(path)
  const git=(...args)=>execFileSync('git',['-c','user.name=Example','-c','user.email=example@localhost',
    '-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null',...args],{cwd:path,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null'}})
  git('init','-q')
  await writeFile(join(path,'roles.ts'),"export const roles = []\n")
  git('add','roles.ts')
  git('commit','-qm','base')
  await writeFile(join(path,'roles.ts'),"export const roles = ['admin']\n")
  fileChoices.push(path)
  await addProject(page, '打开文件夹')
  await page.locator('header h1').filter({hasText:'账本'}).waitFor()
  await click('打开右侧栏')
  const panel = page.getByRole('region',{name:'右侧栏'})
  const tab = name => panel.getByRole('tab',{name,exact:true})
  const start = panel.getByRole('group',{name:'选择要打开的内容'})
  await start.waitFor()
  assert.deepEqual(await start.getByRole('button').allTextContents(), ['打开工作区改动','打开文件'])
  assert.equal(await panel.getByRole('tab').count(),0)
  assert.equal(await panel.locator('.change-panel,.project-files').count(),0)
  await click('打开工作区改动')
  await tab('工作区改动').waitFor()
  assert.equal(await tab('消息板').count(),0)
  const toolbar = page.locator('.diff-toolbar')
  const noPosition = async () => {
    assert.doesNotMatch(await toolbar.innerText(), /\d+\s*\/\s*\d+/)
    assert.equal(await toolbar.locator('[aria-label="上一个文件"],[aria-label="下一个文件"]').count(), 0)
  }
  await page.locator('.diff').waitFor()
  assert.equal(await page.locator('.diff-files,.diff-fold').count(), 0)
  assert.equal(await page.locator('.diff-view .diff-total').count(), 1)
  assert.match(await toolbar.innerText(), /roles.ts\s*\+1\s*−1/)
  await noPosition()
  assert.match(await page.locator('.diff').innerText(), /admin/)
  assert.doesNotMatch(await page.locator('.diff').innerText(), /diff --git|index [a-f0-9]+\.\./)
  assert.equal(await page.locator('.inserted').first().getAttribute('data-number'), '1')
  await click('显示原始补丁')
  assert.match(await page.locator('.diff').innerText(), /diff --git/)
  await click('按文件查看')
  await writeFile(join(path, 'roles.ts'), "export const roles = ['reader']\n")
  await click('刷新改动')
  await page.locator('.diff').filter({ hasText: 'reader' }).waitFor()
  await capture('changes')

  await writeFile(join(path,'untouched.ts'),'export const report = true')
  await click('刷新改动')
  await page.getByLabel('下一个文件',{exact:true}).first().click()
  await page.locator('.diff').filter({hasText:'report'}).waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'hidden'})
  await page.setViewportSize({width:1280,height:760})
  await click('打开右侧栏')
  const inspector=panel
  await start.waitFor()
  assert.equal(await inspector.getByRole('tabpanel').count(),0)
  await tab('工作区改动').click()
  await inspector.locator('.diff').waitFor()
  await click('打开文件 untouched.ts')
  await tab('untouched.ts').waitFor()
  assert.equal(await tab('文件').count(),0)
  await click('打开标签页')
  await page.getByRole('menuitem',{name:'文件',exact:true}).click()
  await click('打开文件 roles.ts')
  await panel.getByText("export const roles = ['reader']",{exact:true}).waitFor()
  await tab('untouched.ts').click()
  await panel.getByText('export const report = true',{exact:true}).waitFor()
  await tab('文件').click()
  await click('打开文件 roles.ts')
  assert.equal(await tab('roles.ts').count(),1)
  await capture('right-tabs')
  await writeFile(join(path, 'roles.ts'), "export const roles = ['owner']\n")
  await tab('工作区改动').click()
  await inspector.getByRole('button',{name:'跳到 roles.ts'}).click()
  await inspector.locator('.diff').filter({hasText:'owner'}).waitFor()
  await tab('roles.ts').click()
  await panel.getByText("export const roles = ['owner']",{exact:true}).waitFor()
  await click('查看 roles.ts 的改动')
  await inspector.locator('.diff').filter({hasText:'owner'}).waitFor()
  await tab('roles.ts').click()
  await tab('roles.ts').press('Delete')
  assert.equal(await tab('roles.ts').count(),0)
  await tab('工作区改动').click()
  await page.keyboard.press('Escape')
  assert.equal(await inspector.count(),0,'宽窗口打开文件改动后可直接按 Esc 关闭')
  assert.ok(await button('打开右侧栏').evaluate(el=>document.activeElement===el))
  assert.equal((await snapshot()).rooms.find(r=>r.id===roomId).leadId,leadId)
}

export async function checkCollaboration({page,roomId,dispatch,capture,snapshot}) {
  const {input,click,button}=controls(page)
  const create=(name,effort)=>dispatch({type:'savePersona',version:0,mode:'create',memberId:coder,
    name,instructions:'核对角色管理',effort,model:'fixture'})
  const dev=await create('开发','high')
  await dispatch({type:'setTeam',roomId,leadId,team:[{memberId:leadId},{memberId:dev}]})
  await click('拾光')
  const reviewerField=page.getByRole('combobox',{name:'复核人',exact:true})
  assert.equal(await page.locator('header .team-settings').count(),0)
  await click('拾光的项目菜单')
  await page.getByRole('menuitem',{name:'设置',exact:true}).click()
  await click('配置 开发')
  assert.equal(await reviewerField.count(),0)
  await page.getByLabel('项目分工',{exact:true}).fill('开发功能')
  await click('设为项目负责人')
  assert.equal(await reviewerField.count(),0)
  await capture('project-duty')
  await click('取消项目负责人')
  assert.equal(await page.getByLabel('项目分工',{exact:true}).inputValue(),'开发功能')
  await click('取消')
  assert.equal((await snapshot()).rooms.find(r=>r.id===roomId).leadId,leadId)
  for (const human of [false,true]){
    if (human) {
      const previous = (await snapshot()).rooms.length
      await click('在拾光中新建聊天')
      await page.locator('header h1').filter({hasText:'新聊天'}).waitFor()
      assert.ok(await input.isEnabled(),'在本地打开空白编辑区后可以直接输入')
      assert.equal((await snapshot()).rooms.length,previous)
      assert.equal(await input.inputValue(),'')
    }
    await button('收件人 Antigravity').waitFor()
    await input.fill(human?'协作回归，交由用户决定':'协作回归，项目负责人决定')
    await click('发送')
    if (human) {
      await button('回复开发').waitFor()
      await page.reload()
      await page.getByRole('img',{name:'待回复'}).first().waitFor()
      await input.fill('未发送的私有草稿')
      await click('回复开发')
      const reply = page.getByLabel('答复', { exact: true })
      await reply.fill('保留版本号')
      await capture('help-user')
      await click('关闭')
      await click('回复开发')
      assert.equal(await reply.inputValue(), '保留版本号')
      await click('答复并继续')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      assert.equal(await input.inputValue(), '未发送的私有草稿')
    }
    await page.waitForFunction(
      () =>
        document.querySelectorAll('article[data-status=done]').length === 5 ||
        document.querySelector('.failure'),
    )
    assert.equal(await page.locator('.failure').count(), 0, await page.locator('main').innerText())
    assert.deepEqual(await page.locator('.entry-heading strong').allTextContents(), [
      'Antigravity',
      '开发',
      'Antigravity',
      '开发',
      'Antigravity',
    ])
    assert.equal(await page.getByRole('button', { name: '回复开发' }).count(), 0)
    assert.equal(await page.getByRole('img', { name: '待回复' }).count(), 0)
    assert.match(await page.locator('article').last().innerText(), /已汇总开发结果/)
    await click('本轮协作记录')
    const trail = page.getByRole('navigation', { name: '本轮协作' })
    assert.equal(await trail.locator('button').count(), 5)
    assert.match(await trail.innerText(), /处理求助[\s\S]*继续执行[\s\S]*回传/)
    await capture(human ? 'resolved-trail' : 'full-trail')
    await trail.locator('button').nth(1).click()

    const phases=(await snapshot()).entries.slice(-4).map(e=>e.cooperation?.phase)
    assert.deepEqual(phases,['work','help','resume','return'])
  }
}

export async function checkRelay({page,roomId,dispatch,capture,snapshot}) {
  const {input,click}=controls(page)
  await click('小维')
  await click('小维设置')
  await page.getByLabel('协调 拾光',{exact:true}).check()
  await click('保存设置')
  await page.getByRole('region',{name:'设置',exact:true}).waitFor({state:'hidden'})
  assert.deepEqual((await snapshot()).rooms.find(r=>r.id==='coordinator').coordinated,[roomId])
  assert.equal(await page.locator('.repo-name .linked').count(),0)
  await input.fill('跨项目回传验证')
  await click('发送')
  await page.locator('article[data-status=done]').nth(1).waitFor()
  await page.emulateMedia({colorScheme:'dark'})
  const line=page.locator('.relay-line').last()
  assert.match(await line.innerText(), /拾光 · 点名 Codex\s*已汇总/)
  await checkSurfaces(page,['.master-link','.relay-line'])
  await capture('hub-delivery')
  await line.click()
  await page.locator('article:has(.incoming)').last().waitFor()
  assert.equal(await page.locator('article[data-role=review]').count(),0)
  await capture('hub-delivery-target')
  await click('返回 小维')
  await page.reload()
  await page.locator('.relay-line').waitFor()
  assert.equal(await page.locator('article[data-status=done]').count(),2)
}
