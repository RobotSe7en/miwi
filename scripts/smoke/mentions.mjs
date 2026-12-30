import assert from 'node:assert/strict'

// The inline boxes can have a gap while their shadows still touch. Sample the
// rendered space between two names, at CSS resolution even on a Retina screen.
export async function checkMentionGap(page, selector = '.mention-mirror') {
  const { clip, background, gap } = await page
    .locator(selector + ' mark')
    .evaluateAll(([first, second]) => {
      const a = first.getBoundingClientRect()
      const b = second.getBoundingClientRect()
      const x = Math.floor(a.right)
      const surface = first.closest('.composer,.body-text')
      return {
        clip: {
          x,
          y: Math.floor((a.y + a.bottom) / 2) - 1,
          width: Math.ceil(b.left) - x,
          height: 3,
        },
        gap: b.left - a.right,
        background: getComputedStyle(surface).backgroundColor.match(/\d+/g).slice(0, 3).map(Number),
      }
    })
  assert.ok(gap > 2 && gap < 10, '两个点名之间保留一个空格')
  const bytes = await page.screenshot({ clip, scale: 'css', animations: 'disabled' })
  const clear = await page.evaluate(
    async ({ png, background }) => {
      const image = await createImageBitmap(
        new Blob([Uint8Array.fromBase64(png)], { type: 'image/png' }),
      )
      const canvas = new OffscreenCanvas(image.width, image.height)
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      const { data, width, height } = context.getImageData(0, 0, image.width, image.height)
      image.close()
      let columns = 0
      for (let x = 0; x < width; x++) {
        let clean = true
        for (let y = 0; y < height; y++) {
          if (background.some((c, i) => Math.abs(data[4 * (y * width + x) + i] - c) > 2))
            clean = false
        }
        if (clean) columns++
      }
      return columns
    },
    { png: bytes.toString('base64'), background },
  )
  assert.ok(
    clear >= Math.floor(gap) - 1 && clear >= 2,
    selector + ' 的点名高亮实际间距只有 ' + clear + 'px',
  )
}

export async function checkMentionLayout({ page, capture, snapshot, roomId }) {
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const mark = page.locator('.mention-mirror mark')
  const pick = async (prefix) => {
    await input.pressSequentially('@' + prefix)
    await input.press('Tab')
  }
  await button('拾光').click()
  await button('收件人 Antigravity').waitFor()
  const state = await snapshot()
  const room = state.rooms.find((r) => r.id === roomId)
  room.chat = {memberId:room.leadId,version:1}
  const result = [
    '### 需要用户决定的事项',
    '1. **下一步优先切入方向**：确定下一阶段先推进项目设置的交互调整、数据源连接器的设计，还是先改进协作流程和消息的阅读体验。',
    '2. **ORM 选型**：核对两种方案。',
    '3. **遗留静态原型处置**：确认根目录中遗留的静态页面是否仍有用途，再决定哪些文件可以清理。',
  ].join('\n')
  // Replay a formatted reply in this isolated renderer. Nothing is dispatched.
  state.entries.push({
    id: 'opinion',
    memberId: room.leadId,
    roomId: room.id,
    status: 'done',
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    text: '还有哪些事情需要我决定？',
    result,
    error: '',
  })
  state.revision++
  await page.evaluate((s) => window.deliver(['room:changed', s]), state)
  await page.locator('.reply-prose').waitFor()
  const items = page.locator('.reply-prose ol li')
  assert.equal(await items.count(), 3, '连续编号项应按列表显示')
  const selected = await items.evaluateAll((rows) => {
    const range = document.createRange()
    range.setStartBefore(rows[0])
    range.setEndAfter(rows.at(-1))
    const selection = getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const selected = selection.toString().trim().replace(/\s+/gu, ' ')
    selection.removeAllRanges()
    return selected
  })
  assert.equal(selected, result.split('\n').slice(1).join(' ').replaceAll('**', ''))
  await pick('An')
  await pick('Co')
  assert.equal(await input.inputValue(), '@Antigravity @Codex ')
  await capture('mentions-light')
  await checkMentionGap(page)
  await page.emulateMedia({ colorScheme: 'dark' })
  await pick('An')
  await page.keyboard.insertText('请看这段代码')
  assert.deepEqual(await mark.allTextContents(), ['@Antigravity', '@Codex', '@Antigravity'])
  await capture('mentions-dark')
  await checkMentionGap(page)
  await page.setViewportSize({ width: 632, height: 530 })
  const starts = await items.first().evaluate((el) => {
    const range = new Range()
    range.selectNodeContents(el.lastElementChild)
    const left = new Map()
    for (const r of range.getClientRects()) left.set(r.y, Math.min(left.get(r.y) ?? Infinity, r.x))
    return [...left.values()]
  })
  assert.ok(
    starts.length > 1 && Math.max(...starts) - Math.min(...starts) < 2,
    '换行对齐正文，避开序号',
  )
  await input.press('Home')
  await page.keyboard.insertText('请一起评估设置中的这次交接，'.repeat(2))
  await input.press('End')
  await page.keyboard.insertText('\n' + '第二行\n'.repeat(10))
  // Let the first scroll finish before inserting another mark. A late scroll
  // event would otherwise correct the mirror and hide an independent shift.
  await page.waitForFunction(() => {
    const t = document.querySelector('.message-input textarea')
    const mirror = document.querySelector('.mention-mirror')
    return t.scrollTop > 0 && t.scrollTop === mirror.scrollTop
  })
  await pick('Co')
  await input.press('Backspace')
  await page.keyboard.insertText('检查结果')
  assert.equal(
    await page.locator('.mention-list').count(),
    0,
    '直接接中文时，点名不能盖住消息或拦截发送',
  )
  assert.ok(await input.evaluate((el) => el.scrollTop > 0), '确认点名后仍显示长草稿的末尾')
  await capture('mentions-scrolled')
  const clipped = await input.evaluate((el) => {
    const height = parseFloat(getComputedStyle(el).lineHeight)
    return Math.abs(el.clientHeight - Math.round(el.clientHeight / height) * height)
  })
  assert.ok(clipped < 1, '自动滚到底部时，首行不应只露出一截，差值 ' + clipped + 'px')
  const geometry = async () => {
    const dimensions = await page.locator('.message-input').evaluate((el) => {
      const measure = (selector) => {
        const n = el.querySelector(selector)
        return [n.clientWidth, n.scrollHeight, n.scrollTop]
      }
      return [measure('textarea'), measure('.mention-mirror')]
    })
    assert.deepEqual(...dimensions)
  }
  await geometry()
  assert.equal(await mark.count(), 4)
  await button('展开编辑器').click()
  await geometry()
  await button('收起编辑器').click()
  await input.evaluate((el) => (el.scrollTop = 0))
  await page.waitForFunction(() => !document.querySelector('.mention-mirror').scrollTop)
  await geometry()
  await capture('mentions-wrapped')
}

export async function checkMemberPicker({ page, dispatch, capture }) {
  const get = (role, name) => page.getByRole(role, { name, exact: true })
  const input = get('textbox', '消息')
  await page.setViewportSize({ width: 840, height: 600 })
  await get('button', '在拾光中新建聊天').click()
  for (let i = 1; i <= 14; i++) {
    await dispatch({
      type: 'savePersona',
      version: 0,
      memberId: 'installed-codex',
      mode: 'create',
      name: '界面设计 ' + i,
      instructions: '核对界面',
    })
  }
  const list = page.locator('.mention-list')
  const last = list.getByRole('option').last()
  const selected = list.getByRole('option', { selected: true })
  const visible = () =>
    selected.evaluate((el) => {
      const b = el.getBoundingClientRect()
      const clip = el.closest('[role=listbox]').getBoundingClientRect()
      return b.top >= clip.top - 1 && b.bottom <= clip.bottom + 1
    })
  await get('button', '收件人 Antigravity').click()
  await get('option', '界面设计 14').waitFor()
  const name = await last.getAttribute('aria-label')
  await last.click()
  await get('button', '收件人 ' + name).click()
  await capture('picker-current')
  const header = await page.locator('main > header').boundingBox()
  const bounds = await list.boundingBox()
  assert.ok(bounds.y >= header.y + header.height, '可用空间足够时，人员菜单不覆盖标题栏')
  assert.equal(await selected.getAttribute('aria-label'), name)
  assert.ok(await visible(), '再次打开列表时当前收件人必须可见')
  const item = await selected.boundingBox()
  assert.ok(bounds.y + bounds.height - item.y - item.height >= 4, '末项高亮也要避开列表圆角')
  await input.press('Escape')
  await input.pressSequentially('@')
  await input.press('ArrowUp')
  assert.ok(await visible())
  await page.keyboard.insertText('界')
  assert.ok(await visible(), '继续筛选后，不能按回车选到看不见的人')
  const first = await selected.getAttribute('aria-label')
  await input.press('Enter')
  assert.equal(await input.inputValue(), '@' + first + ' ')
  await capture('picker-filtered')
}
