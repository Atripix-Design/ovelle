import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const origin = 'http://127.0.0.1:4189'
const server = spawn('npm', ['run', 'preview', '-w', '@ovelle/web', '--', '--host', '127.0.0.1', '--port', '4189', '--strictPort'], { stdio: 'ignore', detached: true })
let browser
try {
  let ready = false
  for (let attempt = 0; attempt < 40; attempt++) {
    if (server.exitCode !== null) throw new Error('Preview server exited')
    try { ready = (await fetch(`${origin}/reference.html`)).ok } catch { /* Starting. */ }
    if (ready) break
    await delay(250)
  }
  assert.ok(ready, 'Preview server did not start')
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  const errors = []
  const external = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (!request.url().startsWith(origin+'/')) external.push(request.url()) })
  const response = await page.goto(`${origin}/reference.html`)
  assert.equal(response.status(), 200)
  await page.locator('.swagger-ui .info .title').waitFor()
  assert.match(await page.locator('.swagger-ui .info .title').innerText(), /Ovelle API reference/)
  assert.match(await page.locator('meta[name="robots"]').getAttribute('content'), /noindex/)
  for (const label of ['Website', 'Operations', 'Authentication', 'Application · browser', 'Application · native']) await page.getByText(label, { exact: true }).first().waitFor()
  await page.getByText('Website', { exact: true }).first().click()
  assert.ok(await page.getByText('/api/v1/releases', { exact: true }).count())
  assert.equal(await page.getByText('Try it out', { exact: true }).count(), 0)
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
  console.log('API reference rendered; routes, noindex and read-only local assets verified.')
} finally {
  await browser?.close()
  try { process.kill(-server.pid, 'SIGTERM') } catch { /* Already stopped. */ }
}
