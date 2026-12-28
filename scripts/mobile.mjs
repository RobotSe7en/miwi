import { webkit } from 'playwright-core'
import { inProject, shell } from './smoke/session.mjs'
import { checkPhone } from './smoke/phone.mjs'

// A single invisible desktop renderer, a fresh temporary profile per device,
// and a real paired loopback connection to wim's phone server.
const browser=await shell()
let safari
try {
  if (process.env.WIM_WEBKIT) safari=await webkit.launch({headless:true})
  for (const device of ['iPhone 13','Pixel 7']) {
    const engine=device.startsWith('iPhone') && safari ? safari : browser
    await inProject(browser,ctx=>checkPhone(ctx,device,engine))
    console.log('通过',device,engine.browserType().name(),'本机 HTTPS 配对、引用、群聊、执行与重连')
  }
} finally {
  await safari?.close()
  await browser.close()
}
