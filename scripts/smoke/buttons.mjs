import assert from 'node:assert/strict'
import { checkButtonShapes } from '../check-surfaces.mjs'

export async function checkButtons({page,capture}) {
  const button = name => page.getByRole('button',{name,exact:true})
  await button('在拾光中新建聊天').click()
  const attachment = button('添加文件内容')
  const recipient = button('收件人 Antigravity')
  const approval = page.locator('.compose-routing .permission-picker')
  await recipient.waitFor()
  await page.getByRole('textbox',{name:'消息',exact:true}).fill('请核对这份清单')
  for (const colorScheme of ['light','dark']) {
    await page.emulateMedia({colorScheme})
    const heights = new Set()
    const colors = new Set()
    for (const [name,control] of [['attachment',attachment],['recipient',recipient],['approval',approval]]) {
      await control.hover()
      const hover = await control.evaluate(async el=>{
        await Promise.all(el.getAnimations().map(a=>a.finished))
        return [el.offsetHeight,getComputedStyle(el).backgroundColor]
      })
      heights.add(hover[0])
      colors.add(hover[1])
      assert.notEqual(hover[1],'rgba(0, 0, 0, 0)',name+' 悬停时应有反馈')
      await capture('hover-'+name+'-'+colorScheme)
    }
    assert.equal(colors.size,1,'附件、收件人和审批方式悬停时使用相同的底色')
    assert.equal(heights.size,1,'附件、收件人和审批方式的悬停高度一致')
  }
  const viewport = page.viewportSize()
  await page.setViewportSize({ width:520, height:viewport.height })
  await approval.hover()
  assert.equal(await approval.innerText(),'','窄屏收起审批文字，只显示图标')
  await capture('hover-approval-icon')
  await page.setViewportSize(viewport)
  await recipient.click()
  await page.getByRole('listbox').getByRole('option').first().hover()
  await checkButtonShapes(page)
  await page.keyboard.press('Escape')
  await approval.click()
  await page.getByRole('menuitemradio').first().waitFor()
  await checkButtonShapes(page)
  await page.keyboard.press('Escape')
  await button('打开右侧栏').click()
  await button('打开文件').click()
  await page.getByRole('tab').first().hover()
  await checkButtonShapes(page)
  await button('收起右侧栏').click()
  await button('拾光').hover()
  await checkButtonShapes(page)
  await button('拾光的项目菜单').click()
  await checkButtonShapes(page)
}
