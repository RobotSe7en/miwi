// Explicit native integration test, separate from the background renderer suite.
// All checks share one temporary profile and the same BrowserWindow.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import { install } from '../../fixtures/native/install.mjs'

const root=await mkdtemp(join(tmpdir(),'wim-window-'))
const project=join(root,'应用')
const bin=join(root,'bin')
let app
try {
  await mkdir(project)
  for (const name of ['codex','agy']) await install(bin,name)
  app=await _electron.launch({
    env:{...process.env,WIM_AGENT_PATH:bin},
    executablePath:process.env.WIM_APP || electron,
    args:[
      ...(process.platform==='linux'?['--ozone-platform=headless','--disable-gpu']:[]),
      '--disable-background-networking',
      ...(process.platform==='darwin'?['--use-mock-keychain']:[]),
      '--user-data-dir='+join(root,'profile'),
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
  await input.fill('核对权限')
  await input.press('Enter')
  await page.locator('article[data-status=done]').waitFor()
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
  // A keychain can be unavailable on CI. The vault must report that outcome.
  const saved=await app.evaluate(({BrowserWindow,ipcMain})=>new Promise(resolve=>{
    const [win]=BrowserWindow.getAllWindows()
    ipcMain.once('drafts:flushed',(_,ok)=>resolve(ok))
    win.webContents.send('drafts:flush')
  }))
  const vault=await page.evaluate(()=>window.room.drafts.load())
  if(saved){
    assert.ok(Object.values(vault.data).some(d=>d.text==='未发送的草稿'))
    await page.reload()
    await page.locator('.quote summary').waitFor()
    assert.equal(await input.inputValue(),'未发送的草稿')
  }
  await input.fill('')
  await page.getByRole('button',{name:'移除引用',exact:true}).click()
  assert.deepEqual(errors,[])
  assert.equal(app.windows().length,1)
  console.log('原生菜单、窗口、IPC 与独立配置检查通过')
} finally {
  await app?.close()
  await rm(root,{recursive:true,force:true})
}
