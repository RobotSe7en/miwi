import assert from 'node:assert/strict'

// Use the visible label and glyphs, so missing icon classes and responsive
// controls that hide their label are checked too. The phone scrim fills the screen.
export async function checkButtonShapes(page) {
  const issues = await page.locator('button:visible:not(.overlay)').evaluateAll(buttons=>{
    return buttons.flatMap(el=>{
      const style = getComputedStyle(el)
      const glyphs = el.querySelectorAll(':scope > svg, :scope > .avatar')
      const icon = glyphs.length === 1 && (!el.innerText.trim() || style.fontSize === '0px')
      const corners = [style.borderTopLeftRadius,style.borderTopRightRadius,
        style.borderBottomRightRadius,style.borderBottomLeftRadius]
      const expected = icon ? '50%' : '8px'
      if (corners.every(r=>r === expected) && (!icon || el.offsetWidth === el.offsetHeight)) return []
      return [{
        button:el.ariaLabel || el.title || el.className || el.innerText.slice(0,24),
        size:[el.offsetWidth,el.offsetHeight], radius:style.borderRadius, expected,
      }]
    })
  })
  assert.deepEqual(issues,[],'单图标按钮应为正圆，带文字或多个图标的按钮统一使用标准圆角')
}

export async function checkJump(page) {
  const jump = page.getByRole('button',{name:'回到最新消息',exact:true})
  await checkSurfaces(page, ['.icon.jump'])
  const {size, radius, offset, inside, gap, sides, clickable} = await jump.evaluate(el=>{
    const box = el.getBoundingClientRect()
    const log = document.querySelector('.conversation')
    const view = log.getBoundingClientRect()
    const composer = document.querySelector('.composer').getBoundingClientRect()
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    return {
      size:[box.width,box.height], radius:getComputedStyle(el).borderRadius,
      offset:x - (composer.left + composer.width / 2),
      inside:box.top >= view.top && box.bottom <= view.bottom,
      gap:composer.top - box.bottom,
      sides:[box.left - 4, box.right + 4].every(px=>log.contains(document.elementFromPoint(px,y))),
      clickable:el.contains(document.elementFromPoint(x,y)),
    }
  })
  assert.equal(size[0],size[1])
  assert.equal(radius,'50%','回到最新消息为圆形')
  assert.ok(Math.abs(offset) < 1,'箭头应对准输入框中心，当前偏移 '+offset+'px')
  assert.ok(inside && gap >= 0 && gap <= 20,'箭头悬浮在消息区内，贴近输入框上沿')
  assert.ok(sides,'圆形按钮两侧仍是可交互的消息内容，不能有整行遮罩')
  assert.ok(clickable,'点击圆形按钮可以回到最新消息')
}

export async function checkSurfaces(page, selectors) {
  for (const selector of selectors) {
    const styles = await page.locator(selector).evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        fill: style.backgroundColor,
        image: style.backgroundImage,
        filter: style.backdropFilter || style.webkitBackdropFilter || 'none',
        opacity: style.opacity,
      }
    })
    assert.match(styles.fill, /^rgb\(/, selector + ' 应使用不透明底色')
    assert.equal(styles.image, 'none', selector)
    assert.equal(styles.filter, 'none', selector)
    assert.equal(styles.opacity, '1', selector)
  }
}
