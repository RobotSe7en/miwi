import { checkButtonShapes, checkJump, checkSurfaces } from '../check-surfaces.mjs'
import { checkMentionGap } from './mentions.mjs'
import { chatRemoval } from '../../src/app/public.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { devices } from 'playwright-core'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
async function settle(locator) {
  await locator.evaluate(async el => {
    const animations = el.getAnimations({ subtree: true })
      .filter(a => a.effect?.getComputedTiming().endTime !== Infinity)
    // Focus and touch can replace a transition before it finishes.
    await Promise.all(animations.map(a => a.finished.catch(error=>{
      if (error.name !== 'AbortError') throw error
    })))
  })
}
async function capture(page, name) {
  if (name !== 'phone-failure') await checkButtonShapes(page)
  if (!process.env.WIM_SHOTS) return
  await settle(page.locator('body'))
  await page.screenshot({ path: join(process.env.WIM_SHOTS, name + '.png'),scale:'css' })
}
async function checkTouchTargets(page, names, role = 'button') {
  for (const name of names) {
    const target = page.getByRole(role, { name, exact: true })
    const [width, height] = await target.evaluate((el) => [el.offsetWidth, el.offsetHeight])
    assert.ok(width >= 44 && height >= 44, name + ' 的触控区域只有 ' + width + ' × ' + height)
  }
}

export async function checkPhone({page:desktop, browser, roomId, dispatch:send, snapshot, project,root, fileChoices},device='iPhone 13',engine=browser) {
  const cert=join(root,'cert.pem'), key=join(root,'key.pem')
  const ios=device.startsWith('iPhone')
  const errors=[]
  const track=page=>{
    page.setDefaultTimeout(7500)
    page.on('pageerror',err=>errors.push(err.message))
  }
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  const temp = createServer()
  temp.listen(0, '127.0.0.1')
  await once(temp, 'listening')
  const origin = 'https://127.0.0.1:' + temp.address().port
  temp.close()
  await once(temp, 'close')

  fileChoices.push(cert,key)
  const privateId=await send({
    type:'chat',roomId:'coordinator',memberId:'installed-codex',text:'仅原项目可见',
  })
  await button(desktop,'拾光').click()
  const dm=await send({type:'createRoom',fromRoomId:roomId,name:'拾光',path:project,memberId:'installed-codex',dm:true})
  await send({type:'createRoom',fromRoomId:roomId,name:'拾光',path:project,memberId:'installed-agy',dm:true})

  await field(desktop,'消息').fill('只在桌面的私稿')
  await button(desktop,'连接手机').first().click()
  const ctx=await engine.newContext({...devices[device],ignoreHTTPSErrors:true,
    colorScheme:ios?'light':'dark'})
  let page=await ctx.newPage()
  try {
    track(page)
    await field(desktop, '公网地址').fill(origin)
    await button(desktop, '选择证书链').click()
    await button(desktop, '选择私钥').click()
    await button(desktop, '开启连接').click()
    const url = await field(desktop, '手机连接地址').inputValue()
    assert.equal(new URL(url).origin, origin)
    const get = (route) => ctx.request.get(origin + route, { timeout: 3000 })
    const post = (route, data) =>
      ctx.request.post(origin + route, { headers: { Origin: origin }, data })
    assert.equal((await get('/api/events')).status(), 403)
    assert.equal((await get('/api/status')).status(), 403)
    assert.equal((await get('/index.html')).status(), 404)
    for (const route of ['/icon-192.png', '/icon-512.png', '/sw.js'])
      assert.equal((await get(route)).status(), 200)
    const response = await get('/app.webmanifest')
    assert.equal(response.status(), 200)
    const manifest = await response.json()
    assert.equal(manifest.name, 'wim')
    assert.equal(manifest.short_name, 'wim')
    await page.goto(origin)
    await button(page, '连接电脑').waitFor()
    await checkButtonShapes(page)
    await page.goto(url)
    // Opening the invite from the manual form changes the hash and reloads the page.
    await page
      .locator('#pin')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor()
    assert.equal(await page.title(), 'wim')
    assert.equal(await page.getByRole('heading').innerText(), 'wim')
    assert.equal(page.url(), origin + '/')
    assert.equal(
      await page.locator('#pin').textContent(),
      await desktop.locator('.pair-code').textContent(),
    )
    assert.equal((await get('/api/events')).status(), 403)
    assert.equal((await post('/api/pair', { invite: new URL(url).hash.slice(1) })).status(), 403)
    const cookie = (await ctx.cookies()).find((c) => c.name === 'wim')
    assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict')
    const shareContacts=desktop.getByRole('checkbox',{name:'同时共享成员单聊'})
    assert.equal(await shareContacts.isChecked(),false)
    await shareContacts.check()
    await button(desktop, '允许配对').click()
    await field(page, '消息').waitFor()
    const previous = page
    page = await ctx.newPage()
    track(page)
    await page.goto(origin)
    await field(page, '消息').waitFor()
    await previous.getByText(/此项目已在另一个窗口打开/).waitFor()
    await previous.close()

    const input = field(page,'消息')
    const menu = name => page.getByRole('option',{name,exact:true})
    const click = name=>button(page,name).click()
    const select = async name=>{
      await click('展开侧栏')
      await click(name)
    }
    const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)
    const outgoing=[]
    page.on('request',r=>{if(r.postData())outgoing.push(r.postData())})
    assert.ok(await fits())
    await checkTouchTargets(page,['发送','展开侧栏'])
    assert.equal(await input.inputValue(),'')
    assert.doesNotMatch(await page.locator('body').innerText(),/只在桌面的私稿/)
    await input.fill('手机项目负责人私稿')
    await select('@Codex')
    await input.fill('手机开发私稿')
    await click('收件人 Codex')
    await menu('Antigravity').click()
    assert.equal(await input.inputValue(),'')
    await select('@Codex')
    assert.equal(await input.inputValue(),'手机开发私稿')
    await click('展开侧栏')
    await checkSurfaces(page,['aside','.composer','main'])
    assert.equal(await page.locator('aside .app-mark').evaluate(el=>getComputedStyle(el).filter),
      'none','深浅主题都保留 wim 图标的原色')
    assert.equal(await page.locator('aside').getByRole('button',{name:'断开连接'}).count(),1,
      '断开连接放在手机菜单里，避免在聊天顶栏误触')
    await checkTouchTargets(page,['断开连接'])
    assert.equal(await page.locator('aside .projects').count(),0)
    if (ios) await capture(page,'phone-sidebar')
    const projectChat = button(page,'项目聊天')
    const folder = await projectChat.locator('svg').boundingBox()
    const avatar = await page.locator('aside .member-line .avatar').first().boundingBox()
    assert.ok(Math.abs((folder.x + folder.width/2) - (avatar.x + avatar.width/2)) < 3,
      '项目聊天图标应与成员头像沿同一中轴对齐')
    await click('项目聊天')
    assert.equal(await input.inputValue(),'手机项目负责人私稿')
    assert.doesNotMatch(outgoing.join(''), /手机.*私稿/)
    assert.doesNotMatch(await desktop.locator('body').innerText(), /手机.*私稿/)
    await field(page, '消息').fill('切换后保留')
    if (await button(page, '收起键盘').isVisible()) await button(page, '收起键盘').click()
    assert.equal(await field(page, '消息').inputValue(), '切换后保留')
    assert.ok(await fits())
    // The recipient, send and navigation controls must stay reachable after rotation.
    if (ios) {
      const original = page.viewportSize()
      for (const viewport of [
        { width: 320, height: 568 },
        { width: 568, height: 320 },
      ]) {
        await page.setViewportSize(viewport)
        await page.waitForFunction(() => {
          const main = document.querySelector('main')
          return main.getBoundingClientRect().bottom <= innerHeight + 1
        })
        for (const name of ['收件人 Antigravity', '发送']) {
          const target = button(page, name)
          await target.waitFor()
          const box = await target.boundingBox()
          assert.ok(
            box.x >= 0 &&
              box.y >= 0 &&
              box.x + box.width <= viewport.width + 1 &&
              box.y + box.height <= viewport.height + 1,
            name + ' 超出屏幕',
          )
        }
        assert.ok(await fits())
      }
      await page.setViewportSize(original)
    }
    for (const command of [
      { type: 'createRoom', name: 'unexpected' },
      { type:'setScope', roomId, projects:[roomId] },
      { type: 'chat', memberId: 'installed-codex', roomId: 'coordinator', text: 'forbidden' },
      { type: 'setLead', roomId, memberId: 'installed-agy' },
      { type:'deleteChat',roomId,version:0 },
      { type:'deleteProject',roomId,revision:0 },
    ]) {
      assert.equal(
        (await post('/api/dispatch', { requestId: crypto.randomUUID(), command })).status(),
        403,
      )
    }
    assert.equal(await page.getByText('仅原项目可见', { exact: true }).count(), 0)
    assert.equal((await post('/api/steps', { entryId: privateId })).status(), 403)
    assert.equal(
      (
        await post('/api/answer', {
          entryId: privateId,
          requestId: crypto.randomUUID(),
          allow: true,
        })
      ).status(),
      403,
    )

    await send({type:'setChat',roomId,memberId:'installed-agy',participants:['installed-agy','installed-codex'],version:0})
    await input.fill('先讨论权限矩阵')
    await click('发送')
    const done=page.locator('article[data-status=done]')
    await done.first().waitFor()
    const replyText=page.locator('[data-quote-part=result]').first()
    const selectQuote = () => replyText.evaluate(el=>{
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
      let node
      while ((node=walker.nextNode()) && !node.textContent.includes('查看、编辑')) {}
      const start=node.textContent.indexOf('查看、编辑')
      const range=document.createRange()
      range.setStart(node,start)
      range.setEnd(node,start+5)
      getSelection().removeAllRanges()
      getSelection().addRange(range)
    })
    // A scripted selection can leave WebKit focused on the editor without a caret.
    await input.blur()
    await selectQuote()
    await click('引用所选内容')
    assert.match(await page.locator('.quote summary').innerText(),/查看、编辑/)
    assert.ok(await input.evaluate(el=>el===document.activeElement),'引用后焦点应回到消息输入框')
    await input.pressSequentially('@Co')
    await menu('Codex').click()
    await page.keyboard.insertText('检查这个范围，等待中止')
    assert.equal(await input.inputValue(),'@Codex 检查这个范围，等待中止')
    const recipient=page.locator('.compose-routing .recipient')
    assert.match(await recipient.innerText(),/Codex/)
    assert.equal(await recipient.locator('.avatar').getAttribute('data-brand'),'codex')
    assert.equal(await button(page,'收件人 Antigravity').count(),0)
    assert.equal(await page.getByLabel('群聊上下文').count(),0)
    assert.equal(await page.locator('.composer').evaluate(el=>getComputedStyle(el).borderRadius),'20px')
    await capture(page,ios?'iphone':'android')
    await click('发送')
    const active=page.locator('article[data-status=running]')
    const tool=active.locator('.step-toggle').filter({hasText:'node --test'})
    assert.ok((await tool.boundingBox()).height>=44)
    await tool.click()
    await active.getByText('准备检查权限').waitFor()
    await checkTouchTargets(page,['停止','复制命令'])
    assert.match(await button(page,'停止').innerText(), /Codex/,'停止对象与下次收件人不同，应显示正在执行的角色')
    await capture(page,ios?'iphone-active':'android-active')
    if (ios) {
      const original = page.viewportSize()
      await page.setViewportSize({width:320,height:568})
      for (const [prefix,name] of [['An','Antigravity'],['Co','Codex']]) {
        await input.pressSequentially('@'+prefix)
        await menu(name).click()
      }
      await page.keyboard.insertText('请分别回答')
      // A touch browser in headless mode has no OS keyboard. Reproduce the
      // visual viewport height change using the same event as the device.
      await page.evaluate(()=>{
        Object.defineProperty(visualViewport,'height',{value:332,configurable:true})
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await checkTouchTargets(page,['停止','排队发送','收起键盘'])
      await capture(page,'iphone-tight-busy')
      const space=await recipient.locator('.truncate').boundingBox()
      const buttons=await page.locator('.compose-submit').boundingBox()
      assert.ok(space.width>=48 && (space.y+space.height<=buttons.y || space.x+space.width<=buttons.x),
        '窄屏打字时群负责人仍可辨认，不能与操作按钮重叠，当前可用宽度 '+space.width)
      await selectQuote()
      await click('引用所选内容')
      await input.focus()
      await input.press('End')
      await page.keyboard.insertText('，请依次说明边界、支持事实和仍需核实的部分。'.repeat(10))
      const log=page.locator('.conversation')
      await log.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
      await log.evaluate(el=>{el.scrollTop=0})
      await button(page,'回到最新消息').waitFor()
      for (const expanded of [false,true]) {
        if(expanded) await page.locator('.quote summary').click()
        await capture(page,expanded?'iphone-tight-preview':'iphone-tight-quote')
        const height=(await log.boundingBox())?.height??0
        assert.ok(height>=60,'键盘、长草稿、引用与停止并存时保留至少两行历史记录，当前 '+height)
        await checkTouchTargets(page,['停止','回到最新消息','收起键盘','移除引用'])
        await checkJump(page)
        const copy=log.locator('.copy-reply').first()
        await copy.evaluate(el=>el.scrollIntoView({block:'center'}))
        assert.ok(await copy.evaluate(el=>{
          const box=el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
        }),'回到最新消息不能遮住复制按钮')
        assert.ok(await button(page,'回到最新消息').evaluate(el=>{
          const box=el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
        }))
        await log.evaluate(el=>{el.scrollTop=0})
      }
      await click('回到最新消息')
      await click('移除引用')
      await input.fill('先讨论后续安排')
      await checkTouchTargets(page,['停止','排队发送','收起键盘'])
      await page.evaluate(()=>{
        delete visualViewport.height
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await page.setViewportSize(original)
    }
    await input.fill('先讨论后续安排')
    await button(page,'排队发送').waitFor()
    const stop = await button(page,'停止').boundingBox()
    const queue = await button(page,'排队发送').boundingBox()
    assert.ok(queue.x-stop.x-stop.width>=8,'避免在停止时误触排队')
    if (ios) {
      const failure = '停止请求未送达，请检查电脑连接后重试。'
      // Keep the service worker active. Fail a single request before the network.
      await page.evaluate((error) => {
        const send = window.fetch
        window.fetch = (url, init) => {
          if (url !== '/api/dispatch') return send(url, init)
          window.fetch = send
          return Promise.resolve(new Response(JSON.stringify({ error }), { status: 503 }))
        }
      }, failure)
      await button(page, '停止').click()
      const notice = page.getByText(failure, { exact: true })
      await notice.waitFor()
      const box = await notice.boundingBox()
      assert.ok(
        box.y + box.height <= (await page.locator('.composer').boundingBox()).y + 1,
        '停止失败应在输入框上方说明，不能挤走收件人、停止或发送',
      )
      assert.equal(await field(page, '消息').inputValue(), '先讨论后续安排')
      await checkTouchTargets(page, ['停止', '排队发送'])
      await capture(page, 'iphone-retry')
    }
    await button(page, '停止').click()

    await page.locator('article[data-status=stopped]').waitFor()
    assert.equal(await input.inputValue(),'先讨论后续安排')
    assert.equal(await button(page,'收件人 Antigravity').count(),0)
    await click('发送')
    await done.nth(1).waitFor()
    const chat=(await snapshot()).entries.filter(e=>e.roomId===roomId)
    assert.deepEqual(chat.map(e=>e.memberId),['installed-agy','installed-codex','installed-agy'])
    assert.equal(chat[1].quote.text,'查看、编辑')
    assert.ok(chat.every(e=>e.paired==='all'))
    await input.fill('仅留在手机本页的草稿')
    await page.reload()
    const stopped=page.locator('article[data-status=stopped]')
    await stopped.waitFor()
    assert.equal(await input.inputValue(),'')
    await stopped.locator('.progress-line').click()
    await stopped.locator('.step-toggle').filter({hasText:'node --test'}).click()
    await stopped.getByText('准备检查权限').waitFor()
    await input.fill('先讨论离线授权检查')
    await click('发送')
    await button(page,'仅允许本次').waitFor()
    await page.reload()
    await checkTouchTargets(page,['仅允许本次','拒绝'])
    await click('拒绝')
    await done.nth(2).waitFor()
    for(const [prefix,name] of [['Co','Codex'],['An','Antigravity']]){
      await input.pressSequentially('@'+prefix)
      await menu(name).click()
    }
    await checkMentionGap(page)
    await page.keyboard.insertText('先讨论完整方案，形成一个结论')
    await click('发送')
    await done.nth(4).waitFor()
    const rounds=async()=>(await snapshot()).entries.filter(e=>e.roomId===roomId&&e.blindBatchId)
    const group=await rounds()
    assert.deepEqual(group.map(e=>e.memberId),['installed-codex','installed-agy'])
    assert.ok(group.every(e=>e.readOnly&&e.paired==='all'))
    await page.reload()
    await done.nth(4).waitFor()
    assert.deepEqual((await rounds()).map(e=>e.id),group.map(e=>e.id))
    await capture(page,ios?'iphone-group':'android-group')
    await send({type:'updateNote',roomId,baseVersion:0,locked:'保留 '+project+'/roles.ts',body:'手机端查看共享目标'})
    await click('打开右侧栏')
    const panel=page.getByRole('region',{name:'右侧栏'})
    const start=panel.getByRole('group',{name:'选择要打开的内容'})
    await start.waitFor()
    assert.equal(await panel.getByRole('tab').count(),0)
    assert.deepEqual(await start.getByRole('button').allTextContents(),['打开置顶笔记'])
    await checkTouchTargets(page,['打开置顶笔记'])
    await capture(page,ios?'iphone-inspector-start':'android-inspector-start')
    await click('打开置顶笔记')
    assert.equal(await field(page,'目标与共识').inputValue(),'手机端查看共享目标')
    assert.equal(await field(page,'用户红线').isEditable(),false)
    assert.ok(!(await field(page,'用户红线').inputValue()).includes(project))
    assert.equal(await button(page,'保存笔记').count(),0)
    await checkTouchTargets(page,['关闭置顶笔记标签页'])
    await click('关闭置顶笔记标签页')
    await click('收起右侧栏')
    assert.equal(await field(desktop,'消息').inputValue(),'只在桌面的私稿')
    await input.fill('单独确认冻结日期')
    await click('发送')
    const question = page.getByRole('form',{name:'回复Antigravity'})
    await question.waitFor()
    const asking=(await snapshot()).entries.at(-1)
    await page.reload()
    await question.waitFor()
    if(ios) {
      await field(page,'答复').fill('周五冻结')
      await click('答复并继续')
    } else {
      await input.fill('周五冻结')
      await click('发送')
    }
    await page.getByText('已确认周五冻结。',{exact:true}).waitFor()
    const answer=(await snapshot()).entries.at(-1)
    assert.equal(answer.id,asking.id)
    assert.equal(answer.paired,'all')
    assert.equal(answer.sessionKey,asking.sessionKey)
    assert.equal(answer.inputs[0].answer,'周五冻结')
    await input.fill('先讨论 Markdown 预览')
    await click('发送')
    const md = page.locator('.reply-prose').filter({ has:page.locator('h1', {hasText:'版本摘要'}) })
    await md.waitFor()
    assert.equal(await md.locator('blockquote input:checked').count(),1)
    assert.equal(await md.locator('td').first().innerText(),'a|b')
    assert.equal(await md.locator('.file-link,img').count(),0)
    assert.ok(await md.evaluate(el=>el.scrollWidth<=el.clientWidth),'手机回复不撑开消息列')
    await md.getByRole('link',{name:'验收',exact:true}).click()
    await md.locator('h2:focus').waitFor()
    await capture(page,ios?'iphone-markdown':'android-markdown')
    for(const [prefix,name] of [['An','Antigravity'],['Co','Codex']]){
      await input.pressSequentially('@'+prefix)
      await menu(name).click()
    }
    await page.keyboard.insertText('先讨论下一步。'.repeat(16))
    if(ios){
      const size=page.viewportSize()
      await page.setViewportSize({width:320,height:568})
      await selectQuote()
      await click('引用所选内容')
      await input.focus()
      await page.evaluate(()=>{
        Object.defineProperty(visualViewport,'height',{value:332,configurable:true})
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await page.locator('.quote summary').click()
      await input.focus()
      await capture(page,'iphone-group-quote')
      const singleLine=await page.locator('article[data-status=done] .entry-heading').last().evaluate(el=>{
        const name=el.querySelector('strong').getBoundingClientRect()
        const copy=el.querySelector('.copy-reply').getBoundingClientRect()
        return Math.abs(name.y+name.height/2-copy.y-copy.height/2)<2 && copy.width>=44
      })
      assert.ok(singleLine,'窄屏复制按钮应始终和结论作者在同一行')
      const height=(await page.locator('.conversation').boundingBox()).height
      assert.ok(height>=60,'点名和引用同时出现时仍能查看上下文，高度 '+height)
      await checkTouchTargets(page,['移除引用','发送','收起键盘'])
      await page.evaluate(()=>{
        delete visualViewport.height
        visualViewport.dispatchEvent(new Event('resize'))
      })
      await page.setViewportSize(size)
      await click('移除引用')
    }
    await checkTouchTargets(page,['发送'])
    await capture(page,ios?'iphone-group-draft':'android-group-draft')
    await input.fill('手机未发的意见')
    await click('展开侧栏')
    await click('断开连接')
    await page.getByText(/草稿会丢失/).waitFor()
    await checkTouchTargets(page,['取消','确认断开'])
    await capture(page,ios ? 'iphone-disconnect':'android-disconnect')
    await click('取消')
    await click('收起侧栏')
    assert.equal(await input.inputValue(),'手机未发的意见')
    if (ios) await button(desktop,'停止共享').click()
    else {
      await click('展开侧栏')
      await click('断开连接')
      await page.evaluate(()=>{
        const send=window.fetch
        window.fetch=(url,init)=>{
          if(url!=='/api/disconnect')return send(url,init)
          window.fetch=send
          return Promise.reject(new TypeError('Failed to fetch'))
        }
      })
      await click('确认断开')
      await page.getByText('未能断开，请检查连接后重试。').waitFor()
      await click('取消')
      await click('收起侧栏')
      assert.equal(await input.inputValue(),'手机未发的意见')
      await click('展开侧栏')
      await click('断开连接')
      await click('确认断开')
    }
    await page.getByText(/连接已结束/).waitFor()
    await button(desktop,'开启连接').waitFor()
    await assert.rejects(get('/api/status'))
    if (ios) {
      const hidden=await send({type:'chat',roomId:dm,memberId:'installed-codex',text:'请单独核对桌面内容'})
      await button(desktop,'开启连接').click()
      const next=await field(desktop,'手机连接地址').inputValue()
      await page.goto(next)
      await shareContacts.waitFor()
      assert.equal(await shareContacts.isChecked(),false,'上次分享范围不能沿用到另一部手机')
      await capture(desktop,'phone-scope')
      await button(desktop,'允许配对').click()
      await input.waitFor()
      await page.locator('#entry-'+group[0].id).waitFor()
      assert.equal((await get('/api/status')).status(),200)
      assert.equal((await post('/api/steps',{entryId:hidden})).status(),403)
      await click('展开侧栏')
      await page.locator('aside h2').filter({hasText:'点名群成员'}).waitFor()
      await click('@Codex')
      assert.equal(await input.inputValue(),'@Codex ')
      await input.fill('')
      assert.equal(await page.locator('#entry-'+hidden).count(),0)
      await page.locator('#entry-'+group[0].id).waitFor()
      const previous = await snapshot()
      const room = previous.rooms.find(r=>r.id===roomId)
      await send(chatRemoval(room,previous.entries))
      await page.getByText(/连接已结束/).waitFor()
      await assert.rejects(get('/api/status'))
      assert.ok((await snapshot()).entries.some(e=>e.id===hidden),'未分享的私聊只在电脑保留')
    }
    assert.deepEqual(errors,[])
  } catch(error) {
    await capture(page,'phone-failure')
    throw error
  } finally {
    await ctx.close()
  }
}
