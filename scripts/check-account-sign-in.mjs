import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'
const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import SignIn from './apps/web/src/AccountSignInPage'; createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode,null,React.createElement(SignIn)));`, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' }, write: false })
const browser = await chromium.launch({ headless: true }), csrf = 't'.repeat(43)
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  let invalid = true, posts = 0, prelogins = 0
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin === 'https://challenges.cloudflare.com') return route.fulfill({ status: 200, contentType: 'text/javascript', body: `window.turnstile={render:(element,options)=>{window.verificationRenders=(window.verificationRenders||0)+1;window.verificationAction=options.action;window.verificationAppearance=options.appearance;window.finishVerification=options.callback;return 'widget'},remove:()=>{},reset:()=>{}}` })
    if (url.origin === 'https://login.microsoftonline.com') return route.fulfill({ status: 200, body: 'Provider fixture' })
    if (url.origin === 'https://idp.example.test') return route.fulfill({ status: 200, body: 'SSO fixture' })
    if (url.origin !== 'https://dev.ovelle.org') return route.abort()
    if (url.pathname === '/account/sign-in') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><div id="root"></div><script type="module" src="/fixture.js"></script>' })
    if (url.pathname === '/fixture.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    if (url.pathname === '/api/v1/auth/prelogin') { prelogins++; return route.fulfill({ status: 200, json: { csrfToken: csrf, siteKey: 'public-test-key' } }) }
    if (url.pathname === '/api/v1/auth/oidc/microsoft/start') {
      posts++; assert.equal(request.headers()['x-csrf-token'], csrf); assert.deepEqual(request.postDataJSON(), { turnstileToken: 'fixture-token' })
      return route.fulfill({ status: 200, json: { authorizationUrl: invalid ? 'https://evil.example/steal' : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?state=fixture' } })
    }
    if (url.pathname === '/api/v1/auth/saml/start') {
      assert.equal(request.headers()['x-csrf-token'], csrf)
      assert.deepEqual(request.postDataJSON(), { email: 'person@example.test', turnstileToken: 'saml-token' })
      return route.fulfill({ status: 200, json: { authorizationUrl: 'https://idp.example.test/sso?SAMLRequest=fixture' } })
    }
    return route.abort()
  })
  const page = await context.newPage()
  await page.goto('https://dev.ovelle.org/account/sign-in')
  const microsoft = page.getByRole('button', { name: 'Continue with Microsoft' })
  await page.waitForFunction(() => typeof window.finishVerification === 'function')
  assert.equal(await page.evaluate(() => window.verificationAppearance), 'interaction-only')
  await page.getByRole('button', { name: 'Sign up' }).click()
  await page.getByRole('heading', { name: 'Create your Ovelle account' }).waitFor()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('heading', { name: 'Sign in to Ovelle' }).waitFor()
  assert.equal(await microsoft.isDisabled(), true)
  assert.equal(prelogins, 1, 'Strict Mode must not create racing prelogin cookies')
  const renders = await page.evaluate(() => window.verificationRenders)
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await page.waitForFunction(previous => window.verificationRenders > previous, renders)
  assert.equal(prelogins, 2, 'Back-forward restoration must acquire a fresh prelogin')
  assert.equal(await microsoft.isDisabled(), true, 'A restored page must require a fresh challenge')
  await page.evaluate(() => window.finishVerification('fixture-token'))
  await microsoft.click()
  await page.getByRole('alert').waitFor()
  assert.equal(new URL(page.url()).origin, 'https://dev.ovelle.org')
  assert.equal(posts, 1)
  invalid = false
  await page.waitForFunction(() => typeof window.finishVerification === 'function')
  await page.evaluate(() => window.finishVerification('fixture-token'))
  await microsoft.click()
  await page.getByText('Provider fixture').waitFor()
  assert.equal(posts, 2)
  const sso = await context.newPage()
  await sso.goto('https://dev.ovelle.org/account/sign-in')
  await sso.waitForFunction(() => window.verificationAction === 'oidc_login')
  await sso.getByRole('button', { name: 'Continue with organization SSO' }).click()
  await sso.waitForFunction(() => window.verificationAction === 'saml_login')
  await sso.getByLabel('Work email').fill('person@example.test')
  await sso.evaluate(() => window.finishVerification('saml-token'))
  await sso.getByRole('button', { name: 'Continue with SSO' }).click()
  await sso.getByText('SSO fixture').waitFor()
  console.log('Account sign-in page: single prelogin, verification gate, CSRF and fixed provider redirects passed with simulated widget and HTTP.')
} finally { await browser.close() }
