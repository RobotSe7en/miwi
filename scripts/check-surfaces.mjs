import assert from 'node:assert/strict'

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
