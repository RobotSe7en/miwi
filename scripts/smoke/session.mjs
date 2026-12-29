import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { chromium } from 'playwright-core'
import { install } from '../../fixtures/native/install.mjs'
import { parseRequest } from '../../src/app/requests.ts'
import { selectionMenu } from '../../src/desktop/menu.ts'
import { DraftVault } from '../../src/desktop/drafts.ts'
import { PhoneServer } from '../../src/desktop/phone.ts'

const dist = process.env.WIM_APP
  ? resolve(dirname(process.env.WIM_APP),process.platform==='darwin'?'../Resources':'resources','app/dist')
  : resolve('dist')

// Keep the desktop and its user profile completely out of the background suite.
// Playwright's default headless target is chromium-headless-shell.
export const shell = () => chromium.launch({ headless:true, args:[
  '--disable-background-networking', '--disable-gpu', '--no-first-run',
] })

const hostScript = `
  const {parentPort,workerData}=require('node:worker_threads')
  process.parentPort = {
    on: (name,fn) => parentPort.on(name,data => fn({data})),
    postMessage: value => parentPort.postMessage(value),
  }
  process.argv[2] = workerData.db
  require(workerData.host)
`

// Run the actual preload on the built renderer, substituting only OS services.
const preloadScript = `
  (() => {
    const listeners = new Map()
    const process = {platform: '${process.platform}'}
    const ipcRenderer = {
      invoke: window.invokeHost,
      send(channel,value) {
        if (channel !== 'drafts:flushed') throw Error(channel)
        window.draftsFlushed = value
      },
      on(channel,fn) {
        if (!listeners.has(channel)) listeners.set(channel,new Set())
        listeners.get(channel).add(fn)
      },
      off(channel,fn) { listeners.get(channel)?.delete(fn) }
    }
    window.deliver = ([channel,data]) => listeners.get(channel)?.forEach(fn=>fn({},data))
    const contextBridge = { exposeInMainWorld: (key,value)=>{window[key]=value} }
    const require = key => {
      if (key !== 'electron') throw Error(key)
      return {ipcRenderer,contextBridge}
    }
    Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async text=>{window.copied=text}
    }})
`

export async function inProject(browser,test,{empty=false}={}) {
  const root = await realpath(await mkdtemp(join(tmpdir(),'wim-render-')))
  const bin = join(root,'bin')
  const project = join(root,'拾光')
  const errors = []
  const context = await browser.newContext({ viewport:{width:1100,height:766}, locale:'zh-CN' })
  let worker, phone
  const fileChoices = []
  const beforeDispatch = new Map()
  try {
    await mkdir(project)
    await writeFile(join(project,'roles.ts'),'export const roles = []\n')
    await mkdir(bin)
    if (!empty) for (const tool of ['codex','agy']) await install(bin,tool)
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    page.on('pageerror',error=>errors.push(error.message))
    page.on('console',msg=>{if (msg.type()==='error') errors.push(msg.text())})
    const origin = 'https://wim.invalid'
    await page.route('**/*',route=>{
      const url = new URL(route.request().url())
      if (url.origin !== origin || !/^\/(?:index\.html|assets\/[\w.-]+)$/.test(url.pathname))
        return route.abort()
      return route.fulfill({path:join(dist,'ui',url.pathname)})
    })
    const pending = new Map()
    let seq = 0
    worker = new Worker(hostScript,{
      eval:true,
      workerData:{db:join(root,'rooms.sqlite'),host:join(dist,'host/main.cjs')},
      env:{...process.env, WIM_AGENT_PATH:bin, HOME:root},
    })
    worker.on('error',err=>{
      errors.push(err.message)
      for (const {reject} of pending.values()) reject(err)
    })
    const deliver = data => page.evaluate(args=>window.deliver(args),data).catch(error=>{
      if (!page.isClosed() && !/context was destroyed/.test(error.message)) errors.push(error.message)
    })
    worker.on('message',event=>{
      if ('seq' in event) {
        const listener=pending.get(event.seq)
        pending.delete(event.seq)
        if (event.error) listener.reject(Error(event.error))
        else listener.resolve(event.value)
      } else if (event.live) {
        phone?.live(event.live)
        if (page.url().startsWith(origin)) void deliver(['room:live',event.live])
      } else {
        phone?.update(event.state)
        if (page.url().startsWith(origin)) void deliver(['room:changed',event.state])
      }
    })
    const request = action => new Promise((resolve,reject)=>{
      pending.set(++seq,{resolve,reject})
      worker.postMessage({seq,action})
    })
    const dispatch = async command => {
      const requestId=randomUUID()
      await request({type:'dispatch',request:parseRequest({requestId,command})})
      return requestId
    }
    const snapshot = () => request({type:'snapshot'})
    phone = new PhoneServer(join(dist,'ui'),request,state=>void deliver(['phone:state',state]))
    const catalog=await request({type:'discover'})
    assert.deepEqual(catalog.filter(item=>item.executable).map(item=>item.key),empty?[]:['codex','agy'])
    const leadId='installed-agy'
    const team=[{memberId:leadId},{memberId:'installed-codex'}]
    const roomId=empty?undefined:await dispatch({type:'createRoom',name:'拾光',path:project,leadId})
    if (roomId) await dispatch({type:'setTeam',roomId,leadId,team})
    const keys = new Map()
    const vault = new DraftVault(join(root,'drafts'),{
      isAsyncEncryptionAvailable:async()=>true,
      encryptStringAsync:async text=>{
        const id=randomUUID()
        keys.set(id,text)
        return Buffer.from(id)
      },
      decryptStringAsync:async bytes=>({result:keys.get(bytes.toString())}),
    })
    await page.exposeFunction('invokeHost',async (channel,a,b,c)=>{
      switch(channel) {
        case 'drafts:load': return {seq:vault.sequence,...await vault.load()}
        case 'drafts:save': return vault.save(a,b)
        case 'phone:control':
          if (a.type==='start' && new URL(a.origin).hostname!=='127.0.0.1') throw Error('Loopback only')
          return phone.control(a)
        case 'room:selection': {
          let selected=false
          const menu=selectionMenu(()=>{selected=true})
          menu.find(item=>item.label==='引用所选内容').click()
          return selected
        }
        case 'room:dispatch': {
          const parsed=parseRequest(a)
          await beforeDispatch.get(parsed.command.type)?.()
          return request({type:'dispatch',request:parsed})
        }
        case 'room:choose': return fileChoices.shift() ?? project
        case 'room:inspect': return request({type:'inspect',path:a})
        case 'room:load': return request({type:'load'})
        case 'room:refresh': return request({type:'refresh',roomId:a})
        case 'room:discover': return request({type:'discover'})
        case 'room:groupVersion': return request({type:'groupVersion',roomId:a,kind:b,version:c})
        case 'room:steps': return request({type:'steps',entryId:a})
        case 'room:projectItem': return request({type:'projectItem', roomId:a, path:b})
        case 'room:changes': return request({type:'changes',roomId:a,file:b})
        case 'room:models': return request({type:'models',memberId:a})
        case 'room:probe': return request({type:'probe',memberId:a})
        case 'room:answer': return request({type:'answer',entryId:a,allow:b,requestId:c})
        default: throw Error('Unexpected IPC channel '+channel)
      }
    })
    await page.addInitScript({content:preloadScript+await readFile(join(dist,'desktop/preload.cjs'),'utf8')+'\n})()'})
    await page.goto(origin+'/index.html')
    const capture=async name=>{
      if (process.env.WIM_SHOTS) await page.screenshot({
        path:join(process.env.WIM_SHOTS,name+'.png'),animations:'disabled',
      })
    }
    try {
      await page.locator('.brand').waitFor()
      await test({browser,page,root,bin,project,roomId,request,dispatch,snapshot,capture,fileChoices,beforeDispatch})
    } catch(error) {
      await capture('failure')
      if (errors.length) console.error(errors)
      throw error
    }
    assert.deepEqual(errors,[])
  } finally {
    phone?.stop()
    await context.close()
    await worker?.terminate()
    await rm(root,{recursive:true,force:true})
  }
}
