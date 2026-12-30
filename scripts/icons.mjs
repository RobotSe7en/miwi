// Regenerate the checked-in assets from the same SVG used by the mobile sidebar.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const source = await readFile('src/ui/wim.svg', 'base64')
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const images = await page.evaluate(async (source) => {
    const icon = new Image()
    icon.src = 'data:image/svg+xml;base64,' + source
    await icon.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    const images = {}
    for (const size of [16, 32, 64, 128, 192, 256, 512, 1024]) {
      canvas.width = canvas.height = size
      // The touch icon gets its mask from the OS. Desktop icons need transparent margins.
      const inset = size === 192 ? 0 : Math.round(size * 100 / 1024)
      ctx.drawImage(icon, inset, inset, size - 2 * inset, size - 2 * inset)
      if (size === 192) {
        const [r, g, b] = ctx.getImageData(size / 2, 1, 1, 1).data
        ctx.fillStyle = `rgb(${r} ${g} ${b})`
        ctx.globalCompositeOperation = 'destination-over'
        ctx.fillRect(0, 0, size, size)
      }
      images[size] = canvas.toDataURL().split(',')[1]
    }
    return images
  }, source)
  const png = (file, size) => writeFile(file, Buffer.from(images[size], 'base64'))
  for (const size of [192, 512]) await png(`public/icon-${size}.png`, size)
  if (process.platform === 'darwin') {
    const dir = await mkdtemp(join(tmpdir(), 'wim-icon-'))
    try {
      const set = join(dir, 'wim.iconset')
      await mkdir(set)
      for (const size of [16, 32, 128, 256, 512]) {
        await png(join(set, `icon_${size}x${size}.png`), size)
        await png(join(set, `icon_${size}x${size}@2x.png`), size * 2)
      }
      execFileSync('iconutil', ['-c', 'icns', set, '-o', 'resources/wim.icns'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
} finally {
  await browser.close()
}
