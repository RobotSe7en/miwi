// Explicit native integration test, separate from the background renderer suite.
// All checks share one temporary profile and the same BrowserWindow.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import { install } from '../../fixtures/native/install.mjs'

const root=await mkdtemp(join(tmpdir(),'wim-window-'))
const project=join(root,'应用')
const bin=join(root,'bin')
const profile=join(root,'profile')
const oldDraft=join(profile,'drafts.bin')
let app
try {
  await mkdir(project)
  await writeFile(join(project,'roles.ts'), 'export const roles = []')
  await mkdir(profile)
  await writeFile(oldDraft, '旧版本留下的不可读草稿')
  for (const name of ['codex','agy']) await install(bin,name)
  app=await _electron.launch({
    env:{...process.env,WIM_AGENT_PATH:bin},
    executablePath:process.env.WIM_APP || electron,
    args:[
      ...(process.platform==='linux'?['--ozone-platform=headless','--disable-gpu']:[]),
      '--disable-background-networking',
      ...(process.platform==='darwin'?['--use-mock-keychain']:[]),
      '--user-data-dir='+profile,
      ...(process.env.WIM_APP?[]:['.']),
    ],
    timeout:20000,
  })
  const page=await app.firstWindow()
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(12000)
  const input=page.getByLabel('消息',{exact:true})
  const shortcut=id=>app.evaluate(({Menu,BrowserWindow},id)=>{
    const item=Menu.getApplicationMenu()?.getMenuItemById(id)
    if(!item?.accelerator) throw Error('未注册快捷键 '+id)
    const [win]=BrowserWindow.getAllWindows()
    item.click({},win,win.webContents)
  },id)
  await page.locator('span.recipient').waitFor()
  assert.equal(await app.evaluate(({app})=>app.getName()),'wim')
  assert.equal(await page.title(),'wim')
  assert.equal(await page.locator('header h1').innerText(),'小维')
  assert.equal(await page.evaluate(() => 'drafts' in window.room),false)
  assert.equal(await page.getByText(/无法读取草稿/).count(),0)
  await app.evaluate(({dialog},path)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]})
  },project)
  await shortcut('openProject')
  await page.getByRole('button',{name:'在应用中新建聊天'}).waitFor()
  await shortcut('newThread')
  await page.locator('header h1').filter({hasText:'新聊天'}).waitFor()
  await shortcut('search')
  await page.locator('.sidebar-search input:focus').waitFor()
  await shortcut('compose')
  await page.locator('textarea[aria-label=消息]:focus').waitFor()
  await app.evaluate(({shell}) => {
    globalThis.openedLinks = []
    shell.openExternal = async url => { globalThis.openedLinks.push(url) }
  })
  await input.fill('先讨论 Markdown 预览')
  await input.press('Enter')
  await page.locator('article[data-status=done]').waitFor()
  const opened = () => app.evaluate(() => globalThis.openedLinks)
  assert.deepEqual(await opened(), [])
  await page.getByRole('link', { name:'文档', exact:true }).click()
  assert.deepEqual(await opened(), ['https://example.org/docs'])
  assert.equal(app.windows().length, 1)
  const button = name => page.getByRole('button',{name,exact:true})
  const panel = page.getByRole('region',{name:'右侧栏'})
  await button('打开右侧栏').click()
  await panel.getByRole('group',{name:'选择要打开的内容'}).waitFor()
  assert.equal(await panel.getByRole('tab').count(),0)
  await button('打开文件').click()
  await panel.getByRole('button',{name:'打开文件 roles.ts'}).click()
  await panel.getByText('export const roles = []',{exact:true}).waitFor()
  const filesTab = panel.getByRole('tab',{name:'文件',exact:true})
  // Headless Electron can report no hover. Only the active tab then has a close button.
  if (await page.evaluate(() => matchMedia('(hover:hover)').matches)) await filesTab.hover()
  else await filesTab.click()
  await button('关闭文件标签页').click()
  assert.equal(await filesTab.count(),0)
  assert.equal(await panel.getByRole('tab',{name:'roles.ts'}).getAttribute('aria-selected'),'true')
  await button('收起右侧栏').click()
  await app.evaluate(({Menu})=>{
    // Use Electron's own menu items and the real main-process IPC handler.
    const popup=Menu.prototype.popup
    Menu.prototype.popup=function(options) {
      Menu.prototype.popup=popup
      const quote=this.items.find(item=>item.label==='引用所选内容')
      if(!quote) throw Error('未注册选区菜单')
      quote.click()
      options.callback?.()
    }
  })
  const region=page.locator('[data-quote-part=text]').first()
  await region.scrollIntoViewIfNeeded()
  const point=await region.evaluate(el=>{
    const range=document.createRange()
    range.selectNodeContents(el)
    const selection=getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const rect=range.getClientRects()[0]
    return [rect.x+2,rect.y+rect.height/2]
  })
  await page.mouse.click(...point,{button:'right'})
  await page.locator('.quote summary').waitFor()
  await input.fill('未发送的草稿')
  await page.reload()
  await page.locator('article[data-status=done]').waitFor()
  await page.getByRole('link',{name:'文档',exact:true}).waitFor()
  assert.equal(await input.inputValue(),'')
  assert.equal(await page.locator('.quote').count(),0)
  await button('发起群聊').click()
  const members = page.getByRole('dialog', {name:'发起群聊'})
  const chair = members.getByRole('checkbox',{disabled:true})
  const name = await chair.getAttribute('aria-label')
  assert.ok(await chair.isChecked())
  await members.getByRole('checkbox',{disabled:false}).check()
  assert.equal(await members.getByRole('combobox', {name:'群负责人'}).count(),0)
  await members.getByRole('button', {name:'发起群聊'}).click()
  await button('群聊成员').waitFor()
  assert.equal(await button('群负责人 '+name).count(),0)
  await page.reload()
  await button('群聊成员').waitFor()
  assert.equal(await button('群聊成员').getAttribute('aria-description'), '群负责人 '+name)
  await button('应用的项目菜单').click()
  await page.getByRole('menuitem',{name:'置顶',exact:true}).click()
  await page.locator('.repo-name .project-pin').waitFor()
  const active = page.locator('.chat-row:has(.thread[aria-current])')
  await active.hover()
  await active.getByRole('button',{name:/的群聊菜单$/}).click()
  await page.getByRole('menuitem',{name:'删除',exact:true}).click()
  const remove = page.getByRole('dialog',{name:'删除群聊'})
  await remove.getByRole('button',{name:'确认删除'}).click()
  await remove.waitFor({state:'hidden'})
  await page.reload()
  await page.locator('.repo-name .project-pin').waitFor()
  assert.equal(await button('群聊成员').count(),0)
  assert.equal(await page.locator('article').count(),0)
  assert.equal(await readFile(join(project,'roles.ts'),'utf8'),'export const roles = []')
  assert.deepEqual(errors,[])
  assert.equal(app.windows().length,1)
  await input.fill('关闭时丢弃')
  await app.close()
  app=undefined
  assert.equal(await readFile(oldDraft,'utf8'),'旧版本留下的不可读草稿')
  console.log('原生菜单、窗口、右侧栏、群负责人锁定、项目置顶、删除群聊、Markdown 链接与内存草稿检查通过')
} finally {
  await app?.close()
  await rm(root,{recursive:true,force:true})
}
