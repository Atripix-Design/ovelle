import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import App from './apps/web/src/App'; import '@ovelle/ui/styles.css'; import './apps/web/src/index.css'; createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(App)));`, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic', define: { 'import.meta.env.VITE_APP_ENV': JSON.stringify('development') }, outdir: 'fixture', loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl', '.jpg': 'dataurl' }, write: false })
const state = 's'.repeat(43), code = 'c'.repeat(43), csrf = 't'.repeat(43)
const browser = await chromium.launch({ headless: true })
const loopbackCalls = []
const listener = createServer((request, response) => {
  loopbackCalls.push(request.url)
  response.end('Connected fixture')
})
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
const loopback = `http://127.0.0.1:${listener.address().port}`
const otp = '042619'
const captures = process.env.OVELLE_AUTH_CAPTURES
if (captures) await mkdir(captures, { recursive: true })
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  let signedIn = false, posts = 0, starts = 0, passwordEnabled = false, confirmed = 0
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin === 'https://challenges.cloudflare.com') return route.fulfill({ status: 200, contentType: 'text/javascript', body: `window.turnstile={render:(element,options)=>{window.finishVerification=options.callback;return 'widget'},remove:()=>{},reset:()=>{}}` })
    if (['https://accounts.google.com', 'https://login.microsoftonline.com'].includes(url.origin)) { signedIn = true; return route.fulfill({status:200,contentType:'text/html',body:'<script>location.href="https://dev.ovelle.org/account"</script>'}) }
    if (url.origin === loopback && url.pathname === '/ovelle-auth/callback') return route.continue()
    if (url.origin !== 'https://dev.ovelle.org') return route.abort()
    if (['/desktop/authorize', '/account', '/account/verify-contact', '/account/password'].includes(url.pathname)) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>' })
    if (url.pathname === '/fixture.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: bundle.outputFiles.find(file => file.path.endsWith('.js')).text })
    if (url.pathname === '/fixture.css') return route.fulfill({ status: 200, contentType: 'text/css', body: bundle.outputFiles.find(file => file.path.endsWith('.css')).text })
    if (url.pathname === '/api/v1/auth/prelogin') return route.fulfill({ status: 200, json: { csrfToken: csrf, siteKey: 'public-test-key', passwordEnabled } })
    if (url.pathname === '/api/v1/auth/oidc/google/start') { starts++; assert.equal(req.headers()['x-csrf-token'], csrf); return route.fulfill({status:200,json:{authorizationUrl:'https://accounts.google.com/o/oauth2/v2/auth?state=fixture'}}) }
    if (url.pathname === '/api/v1/auth/oidc/microsoft/start') { starts++; return route.fulfill({ status: 200, json: { authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=fixture' } }) }
    if (url.pathname === '/api/v1/auth/password/signup/start') {
      assert.equal(req.postDataJSON().delivery, 'code')
      return route.fulfill({ status: 202, json: {} })
    }
    if (url.pathname === '/api/v1/auth/password/signup/status') return route.fulfill({ status: 200, json: { csrfToken: csrf } })
    if (url.pathname === '/api/v1/auth/password/signup/confirm') {
      if (req.postDataJSON().contact === '000000') return route.fulfill({ status: 401, json: { error: 'unauthenticated' } })
      assert.deepEqual(req.postDataJSON(), { contact: otp })
      assert.equal(req.headers()['x-csrf-token'], csrf)
      confirmed++
      return route.fulfill({ status: 204 })
    }
    if (url.pathname === '/api/v1/me') return route.fulfill(signedIn ? { status: 200, json: { account: { displayName: 'Owner', email: 'owner@example.test' }, csrfToken: csrf } } : { status: 401, json: { error: 'unauthenticated' } })
    if (url.pathname === '/api/v1/auth/desktop/approve') {
      posts++
      assert.equal(req.headers()['x-csrf-token'], csrf)
      assert.deepEqual(req.postDataJSON(), { requestId: 'request-1', state, confirmation: true })
      return route.fulfill({ status: 200, json: { callbackUrl: `${loopback}/ovelle-auth/callback?code=${code}&state=${state}` } })
    }
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => console.error('Page error:', error.message))
  await page.goto(`https://dev.ovelle.org/desktop/authorize#requestId=request-1&state=${state}`)
  await page.waitForFunction(() => typeof window.finishVerification === 'function')
  assert.equal(new URL(page.url()).hash, '')
  assert.equal(await page.getByRole('link', { name: /open sign-in/i }).count(), 0)
  await page.getByRole('button', { name: 'Sign up' }).click()
  await page.getByRole('heading', { name: 'Create your Ovelle account' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Continue with Google' }).isDisabled(), true)
  await page.evaluate(() => window.finishVerification('fixture-token'))
  await page.getByRole('button', { name: 'Continue with Google' }).click()
  await page.getByText('owner@example.test').waitFor()
  assert.equal(new URL(page.url()).pathname, '/desktop/authorize')
  assert.equal(context.pages().length, 1)
  assert.equal(starts, 1); assert.equal(posts, 0)
  for (const width of [1280, 456, 320]) {
    await page.setViewportSize({ width, height: 900 })
    const retry = page.getByRole('button', { name: 'Check sign-in again' })
    assert.equal(await retry.locator('.ov-action-surface').evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode())
      return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size
    }), 1, `Retry label should stay on one line at ${width}px`)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    if (captures && width !== 456) await page.screenshot({ path: join(captures, `ovelle-approval-${width}.png`) })
  }
  await page.getByRole('button', { name: 'Approve device' }).click()
  await page.getByText('Connected fixture').waitFor()
  assert.equal(posts, 1)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('ovelle.desktop-handoff.v1')), null)
  signedIn = false
  const cancelled = await context.newPage()
  await cancelled.goto(`https://dev.ovelle.org/desktop/authorize#requestId=request-1&state=${state}`)
  await cancelled.getByRole('button', { name: 'Cancel' }).click()
  await cancelled.getByText('Request cancelled.', { exact: false }).waitFor()
  assert.equal(posts, 1)
  const invalid = await context.newPage()
  await invalid.goto(`https://dev.ovelle.org/desktop/authorize#requestId=request-1&state=${state}&state=${state}`)
  await invalid.getByRole('alert').waitFor()
  assert.equal(new URL(invalid.url()).hash, '')
  assert.equal(await invalid.getByRole('button', { name: 'Approve device' }).count(), 0)
  const microsoft = await context.newPage()
  await microsoft.goto(`https://dev.ovelle.org/desktop/authorize#requestId=request-1&state=${state}`)
  await microsoft.waitForFunction(() => typeof window.finishVerification === 'function')
  await microsoft.evaluate(() => window.finishVerification('fixture-token'))
  await microsoft.getByRole('button', { name: 'Continue with Microsoft' }).click()
  await microsoft.getByRole('button', { name: 'Approve device' }).click()
  await microsoft.getByText('Connected fixture').waitFor()
  assert.equal(starts, 2)
  assert.equal(posts, 2)
  assert.deepEqual(loopbackCalls, Array(2).fill(`/ovelle-auth/callback?code=${code}&state=${state}`))
  signedIn = false
  passwordEnabled = true
  const embedded = await context.newPage()
  await embedded.setViewportSize({ width: 456, height: 690 })
  await embedded.goto(`https://dev.ovelle.org/desktop/authorize?window=create#requestId=request-1&state=${state}`)
  await embedded.getByRole('heading', { name: 'Create your Ovelle account' }).waitFor()
  await embedded.getByRole('button', { name: 'Continue with Google or Microsoft in your browser' }).waitFor()
  assert.equal(await embedded.getByRole('button', { name: 'Continue with Google', exact: true }).count(), 0)
  assert.equal(await embedded.getByRole('button', { name: 'Continue with Google or Microsoft in your browser' }).locator('svg').count(), 2)
  await embedded.getByLabel('Name', { exact: true }).fill('Sample Account')
  await embedded.getByLabel('Email address').fill('sample@example.test')
  await embedded.waitForFunction(() => typeof window.finishVerification === 'function')
  await embedded.evaluate(() => window.finishVerification('fixture-token'))
  await embedded.getByRole('button', { name: 'Continue with email' }).click()
  await embedded.getByRole('heading', { name: 'Check your email' }).waitFor()
  const input = embedded.getByLabel('Verification code')
  assert.equal(await input.getAttribute('autocomplete'), 'one-time-code')
  await input.and(embedded.locator(':focus')).waitFor()
  assert.equal(await embedded.getByRole('button', { name: /Google or Microsoft/ }).count(), 0)
  const verify = embedded.getByRole('button', { name: 'Verify email' })
  assert.equal(await verify.isDisabled(), true)
  if (captures) await embedded.screenshot({ path: join(captures, 'ovelle-email-code.png') })
  await embedded.setViewportSize({ width: 320, height: 560 })
  assert.deepEqual(await embedded.evaluate(() => [...document.querySelectorAll('main *')].filter(element => element.getBoundingClientRect().right > innerWidth).map(element => element.className)), [])
  assert.equal(await embedded.evaluate(() => document.documentElement.scrollWidth), 320)
  await input.fill('000000')
  await input.press('Enter')
  await embedded.getByRole('alert').waitFor()
  await input.fill('042-61')
  assert.equal(await input.inputValue(), '04261')
  assert.equal(await verify.isDisabled(), true)
  await input.press('9')
  assert.equal(await input.inputValue(), otp)
  if (captures) await embedded.screenshot({ path: join(captures, 'ovelle-email-code-narrow.png') })
  await verify.click()
  await embedded.getByRole('heading', { name: 'Create a password' }).waitFor()
  assert.equal(new URL(embedded.url()).searchParams.get('window'), 'create')
  assert.equal(confirmed, 1)
  console.log('Desktop approval: Google and Microsoft returned to device approval, both reached a real loopback listener, and in-window six-digit verification passed with fixture provider and Worker responses.')
} finally { await browser.close(); listener.close() }
