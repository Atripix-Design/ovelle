import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const urls = [process.env.OVELLE_PREVIEW_URL || 'http://127.0.0.1:5184/components', process.env.OVELLE_DESKTOP_PREVIEW_URL || 'http://127.0.0.1:5175/?components']
const browser = await chromium.launch()
try {
  for (const url of urls) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
    await page.goto(url)
    const specimen = page.locator('[data-specimen="File upload"]')
    const live = specimen.locator('.preview-live'), loading = specimen.locator('.preview-skeleton')
    const input = live.getByLabel('Example cover image')
    await input.waitFor({ state: 'attached' })
    assert.equal(await loading.getAttribute('inert'), '')
    await input.focus()
    assert.equal(await input.evaluate(element => document.activeElement === element), true)
    await input.setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from('image') })
    await live.getByText('cover.png', { exact: true }).waitFor()
    await page.getByLabel('Dark theme').check()
    await page.getByLabel('Liquid Glass').check()
    await page.getByLabel('Reduce transparency').check()
    assert.equal(await live.locator('.ov-file-upload').getAttribute('data-material'), 'liquid-glass')
    assert.equal(await live.locator('.ov-file-upload').getAttribute('data-reduce-transparency'), 'true')
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.close()
  }
  console.log('File upload: keyboard input, selected state, loading inertness, dark/glass/reduced transparency and narrow layout passed in both consumers.')
} finally { await browser.close() }
