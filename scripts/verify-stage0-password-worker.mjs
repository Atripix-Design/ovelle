import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createHash, randomBytes } from 'node:crypto'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { chromium } from 'playwright'
import { verifyProductionDesktopLifecycle } from './verify-stage0-desktop-lifecycle.mjs'

// Exercise a chosen hosted Worker bundle with synthetic D1 and mail only.
const directory = process.argv[2]
if (!directory) throw new Error('Supply the Wrangler dry-run output directory')
const environment = process.argv[3] ?? 'development'
if (!['development', 'production'].includes(environment)) throw new Error('Invalid hosted environment')
const hostname = environment === 'production' ? 'ovelle.org' : 'dev.ovelle.org'
const origin = `https://${hostname}`
const emailFrom = environment === 'production' ? 'accounts@mail.ovelle.org' : 'accounts@dev.mail.ovelle.org'
const escapedOrigin = origin.replaceAll('.', '\\.')
const files = await readdir(directory), wasmName = files.find(name => name.endsWith('-opaque_bg.wasm'))
if (!wasmName) throw new Error('Worker WASM module missing')
const opaque = createRequire(import.meta.url)('@serenity-kit/opaque')
await opaque.ready
const setup = opaque.server.createSetup(), password = 'fixture-password-123', stretching = { 'argon2id-custom': { memory: 19456, iterations: 2, parallelism: 1 } }
const entry = `import app from './app.mjs';
let inbox='';
export default { async fetch(request, env) {
  if(new URL(request.url).pathname==='/fixture-inbox') return Response.json({message:inbox});
  const edge = new Request(request); Object.defineProperty(edge,'cf',{value:{colo:'TST'}});
  const mode=request.headers.get('X-Fixture-Mode');
  const settings = {...env,APP_ENV:${JSON.stringify(environment)},AUTH_ORIGIN:${JSON.stringify(origin)},AUTH_RP_ID:${JSON.stringify(hostname)},AUTH_EMAIL_FROM:${JSON.stringify(emailFrom)},
    TURNSTILE_SITE_KEY:'fixture',TURNSTILE_SECRET_KEY:'fixture',AUTH_ADMISSION_KEY:'HR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0',AUTH_PASSWORD_ENABLED:mode==='disabled'?'false':'true',
    AUTH_OPAQUE_SETUP_ID:'fixture',AUTH_OPAQUE_SETUP:env.SETUP,AUTH_OPAQUE_TICKET_KEY:mode==='bad-key'?'invalid':mode==='same-key'?'HR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0':'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
    GIVING_STRIPE_VAULT_KEY:mode==='same-provider-key'?'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc':undefined,
    AUTH_EMAIL:{send:async message=>{inbox=message.text;return {messageId:'fixture-mail'}}}, ASSETS:{fetch:async()=>new Response('asset')}};
  const background=[];
  const response=await app.fetch(edge,settings,mode==='no-lifetime'?undefined:{waitUntil:work=>background.push(work),passThroughOnException:()=>{}});
  await Promise.all(background); return response;
}};`
const runtime = new Miniflare(convertV4MiniflareOptions({ compatibilityDate: '2026-10-06', compatibilityFlags: ['nodejs_compat'], modules: [
  { type: 'ESModule', path: 'entry.mjs', contents: entry },
  { type: 'ESModule', path: 'app.mjs', contents: await readFile(`${directory}/worker-${environment}.js`, 'utf8') },
  { type: 'CompiledWasm', path: wasmName, contents: await readFile(`${directory}/${wasmName}`) },
], d1Databases: ['DB'], bindings: { SETUP: setup }, outboundService: async request => {
  const body = new URLSearchParams(await request.text())
  return Response.json({ success: true, hostname, action: body.get('response'), challenge_ts: new Date().toISOString() })
} }))
try {
  const db = await runtime.getD1Database('DB')
  const migrations = await readD1Migrations('./migrations')
  assert.deepEqual(migrations.slice(19, 27).map(migration => migration.name), ['0020_password_credential_records.sql','0021_password_registration_transactions.sql','0022_password_login_transactions.sql','0023_password_signup_transactions.sql','0024_password_reset_transactions.sql','0025_giving_records.sql','0026_invitation_volunteer_grants.sql','0027_account_usernames.sql'])
  for (const migration of migrations.slice(0,19)) await db.batch(migration.queries.map(query => db.prepare(query)))
  const now = Date.now()
  await db.batch([
    db.prepare("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('preserved-account','preserved@example.test','Preserved',?,?)").bind(now,now),
    db.prepare("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('preserved-org','Preserved','preserved-account','preserved-account',?)").bind(now),
    db.prepare("INSERT INTO programs(id,organization_id,name) VALUES('preserved-program','preserved-org','Preserved Program')"),
    db.prepare("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('private-account','private@example.test','Private owner',?,?)").bind(now,now),
    db.prepare("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('preserved-private-org','Private fixture','private-account','private-account',?)").bind(now),
  ])
  const snapshots = async () => Promise.all(['accounts','organizations','organization_memberships','programs'].map(async table => (await db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results))
  const before = await snapshots()
  for (const migration of migrations.slice(19, 27)) await db.batch(migration.queries.map(query => db.prepare(query)))
  assert.deepEqual(await snapshots(), before, 'Existing synthetic identity data must survive the password migration set')
  assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length,0)
  const jar = new Map()
  const call = async (path, body, csrf, extra = {}) => {
    const headers = { 'CF-Connecting-IP': '192.0.2.9', Cookie: [...jar].map(([k,v])=>`${k}=${v}`).join('; '), ...extra }
    if (body) Object.assign(headers, { Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf })
    const response = await runtime.dispatchFetch(`${origin}${path}`, { method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}) })
    for (const line of response.headers.getSetCookie()) { const part=line.split(';')[0], index=part.indexOf('='); if(line.includes('Max-Age=0')) jar.delete(part.slice(0,index)); else jar.set(part.slice(0,index),part.slice(index+1)) }
    return response
  }
  assert.equal((await (await call('/api/v1/auth/prelogin',null,null,{'X-Fixture-Mode':'disabled'})).json()).passwordEnabled,undefined)
  assert.equal((await (await call('/api/v1/auth/prelogin',null,null,{'X-Fixture-Mode':'bad-key'})).json()).passwordEnabled,undefined)
  assert.equal((await (await call('/api/v1/auth/prelogin',null,null,{'X-Fixture-Mode':'same-key'})).json()).passwordEnabled,undefined)
  assert.equal((await (await call('/api/v1/auth/prelogin',null,null,{'X-Fixture-Mode':'no-lifetime'})).json()).passwordEnabled,undefined)
  if (environment === 'production') assert.equal((await (await call('/api/v1/auth/prelogin',null,null,{'X-Fixture-Mode':'same-provider-key'})).json()).passwordEnabled,undefined)
  const pre = await (await call('/api/v1/auth/prelogin')).json()
  assert.equal(pre.passwordEnabled, true)
  const started = await call('/api/v1/auth/password/signup/start', { email: 'fixture@example.test', displayName: 'Fixture', turnstileToken: 'password_signup' }, pre.csrfToken)
  assert.equal(started.status,202)
  const signup = await started.json(), inbox = await (await call('/fixture-inbox')).json()
  const link = inbox.message.match(new RegExp(escapedOrigin + '/account/verify-contact#token=[A-Za-z0-9_-]+&flow=password'))
  assert.ok(link)
  const contact = new URLSearchParams(new URL(link[0]).hash.slice(1)).get('token')
  assert.equal((await call('/api/v1/auth/password/signup/confirm',{contact},signup.csrfToken)).status,204)
  const registration=opaque.client.startRegistration({password})
  const answer=await (await call('/api/v1/auth/password/signup/registration',{request:registration.registrationRequest},signup.csrfToken)).json()
  const record=opaque.client.finishRegistration({password,clientRegistrationState:registration.clientRegistrationState,registrationResponse:answer.response,keyStretching:stretching}).registrationRecord
  const proofClient=opaque.client.startLogin({password})
  const proof=await (await call('/api/v1/auth/password/signup/proof',{record,request:proofClient.startLoginRequest},signup.csrfToken)).json()
  const completed=opaque.client.finishLogin({password,clientLoginState:proofClient.clientLoginState,loginResponse:proof.response,keyStretching:stretching})
  assert.equal((await call('/api/v1/auth/password/signup/finish',{record,ticket:proof.ticket,request:completed.finishLoginRequest,username:'fixture.user'},signup.csrfToken)).status,200)
  assert.ok(jar.has('__Host-ovelle_session'))
  assert.equal((await call('/api/v1/native/me',null,null,{Cookie:'',Authorization:`Bearer ${jar.get('__Host-ovelle_session')}`})).status,401)
  const next = await (await call('/api/v1/auth/prelogin')).json(), login=opaque.client.startLogin({password})
  const challenge=await (await call('/api/v1/auth/password/login/start',{email:'fixture.user',request:login.startLoginRequest,turnstileToken:'password_login'},next.csrfToken)).json()
  const loginFinish=opaque.client.finishLogin({password,clientLoginState:login.clientLoginState,loginResponse:challenge.response,keyStretching:stretching})
  assert.equal((await call('/api/v1/auth/password/login/finish',{ticket:challenge.ticket,request:loginFinish.finishLoginRequest},challenge.csrfToken)).status,200)
  assert.equal((await call('/api/v1/me')).status,200)
  const resetPre = await (await call('/api/v1/auth/prelogin')).json()
  const resetStart = await call('/api/v1/auth/password/reset/start',{email:'fixture@example.test',turnstileToken:'password_reset'},resetPre.csrfToken)
  assert.equal(resetStart.status,202)
  const reset = await resetStart.json(), resetInbox = await (await call('/fixture-inbox')).json()
  const resetLink = resetInbox.message.match(new RegExp(escapedOrigin + '/account/verify-contact#token=[A-Za-z0-9_-]+&flow=password-reset'))
  assert.ok(resetLink)
  const resetContact = new URLSearchParams(new URL(resetLink[0]).hash.slice(1)).get('token')
  assert.equal((await call('/api/v1/auth/password/reset/confirm',{contact:resetContact},reset.csrfToken)).status,204)
  const nextPassword='fixture-new-password-456', resetRegistration=opaque.client.startRegistration({password:nextPassword})
  const resetResponse=await (await call('/api/v1/auth/password/reset/registration',{request:resetRegistration.registrationRequest},reset.csrfToken)).json()
  const nextRecord=opaque.client.finishRegistration({password:nextPassword,clientRegistrationState:resetRegistration.clientRegistrationState,registrationResponse:resetResponse.response,keyStretching:stretching}).registrationRecord
  const resetClient=opaque.client.startLogin({password:nextPassword})
  const resetProof=await (await call('/api/v1/auth/password/reset/proof',{record:nextRecord,request:resetClient.startLoginRequest},reset.csrfToken)).json()
  const resetFinish=opaque.client.finishLogin({password:nextPassword,clientLoginState:resetClient.clientLoginState,loginResponse:resetProof.response,keyStretching:stretching})
  assert.equal((await call('/api/v1/auth/password/reset/finish',{record:nextRecord,ticket:resetProof.ticket,request:resetFinish.finishLoginRequest},reset.csrfToken)).status,204)
  assert.equal((await call('/api/v1/me')).status,401)
  const finalPre=await (await call('/api/v1/auth/prelogin')).json(), oldLogin=opaque.client.startLogin({password})
  const oldChallenge=await (await call('/api/v1/auth/password/login/start',{email:'fixture@example.test',request:oldLogin.startLoginRequest,turnstileToken:'password_login'},finalPre.csrfToken)).json()
  assert.equal(opaque.client.finishLogin({password,clientLoginState:oldLogin.clientLoginState,loginResponse:oldChallenge.response,keyStretching:stretching}),undefined)
  const newPre=await (await call('/api/v1/auth/prelogin')).json(), newLogin=opaque.client.startLogin({password:nextPassword})
  const newChallenge=await (await call('/api/v1/auth/password/login/start',{email:'fixture@example.test',request:newLogin.startLoginRequest,turnstileToken:'password_login'},newPre.csrfToken)).json()
  const newFinish=opaque.client.finishLogin({password:nextPassword,clientLoginState:newLogin.clientLoginState,loginResponse:newChallenge.response,keyStretching:stretching})
  assert.equal((await call('/api/v1/auth/password/login/finish',{ticket:newChallenge.ticket,request:newFinish.finishLoginRequest},newChallenge.csrfToken)).status,200)
  // Create a scoped invitation with a synthetic native owner session in the
  // isolated database. The recipient below uses the real browser signup flow.
  const ownerToken=randomBytes(32).toString('base64url'),ownerDigest=createHash('sha256').update(ownerToken).digest('hex'),issuedAt=Date.now()
  await db.batch([
    db.prepare("INSERT INTO locations(id,organization_id,name) VALUES('preserved-location','preserved-org','Preserved Location')"),
    db.prepare("INSERT INTO sessions(id,account_id,token_digest,transport,method,assurance,account_security_version,created_at,authenticated_at,passkey_verified_at,expires_at) VALUES('fixture-owner-session','preserved-account',?,'desktop','passkey','passkey',1,?,?,?,?)").bind(ownerDigest,issuedAt,issuedAt,issuedAt,issuedAt+3600000),
  ])
  const inviteResponse=await runtime.dispatchFetch(`${origin}/api/v1/native/organizations/preserved-org/invitations`,{method:'POST',headers:{'CF-Connecting-IP':'192.0.2.11',Authorization:`Bearer ${ownerToken}`,'Content-Type':'application/json','Idempotency-Key':'bundled-staff-invitation-0001'},body:JSON.stringify({email:'browser-fixture@example.test',preset:'coordinator',grants:[{action:'program.read',scope:{kind:'program_location',programId:'preserved-program'}}],volunteerGrants:[{action:'assignment.manage',programId:'preserved-program',locationId:'preserved-location'}]})})
  assert.equal(inviteResponse.status,201,'Synthetic owner must be able to issue a scoped invitation')
  const inviteInbox=await (await call('/fixture-inbox')).json()
  const invitationLink=inviteInbox.message.match(new RegExp(escapedOrigin + '/account/staff-invitation#token=[A-Za-z0-9_-]+'))
  assert.ok(invitationLink,'Fixture mail must contain the invitation link')
  // Browser UI + actual bundled Worker: the route bridge provides a synthetic
  // edge IP and copies independent Set-Cookie headers into Chromium's jar.
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } })
    const leaked = [], passwordValue = 'Browser fixture password 789!', replacement = 'Browser replacement password 123!'
    await context.route('**/*', async route => {
      const request=route.request(), url=new URL(request.url())
      if (url.origin==='https://challenges.cloudflare.com' && url.pathname==='/turnstile/v0/api.js') {
        return route.fulfill({status:200,contentType:'text/javascript',body:'{const w=new Map();window.turnstile={render:(e,o)=>{const id="fixture-"+Math.random();w.set(id,o);queueMicrotask(()=>o.callback(o.action));return id},remove:id=>w.delete(id),reset:id=>{const o=w.get(id);if(o)queueMicrotask(()=>o.callback(o.action))}}}'})
      }
      if (environment === 'production' && url.origin.startsWith('http://127.0.0.1:') && url.pathname === '/ovelle-auth/callback') return route.continue()
      if (url.origin!==origin) return route.abort()
      if (url.pathname.startsWith('/api/')) {
        const headers=await request.allHeaders(); headers['cf-connecting-ip']='192.0.2.10'
        const requestBody=request.postDataBuffer()
        if ([passwordValue,replacement].some(value=>requestBody?.toString().includes(value))) leaked.push(url.pathname)
        const response=await runtime.dispatchFetch(url.href,{method:request.method(),headers,redirect:'manual',...(requestBody ? {body:requestBody} : {})})
        let responseBody
        try { responseBody=Buffer.from(await response.arrayBuffer()) } catch { throw new Error(`Fixture response body unavailable at ${url.pathname}`) }
        for (const line of response.headers.getSetCookie()) {
          const pair=line.split(';')[0], split=pair.indexOf('='), name=pair.slice(0,split), value=pair.slice(split+1)
          if (line.includes('Max-Age=0')) await context.clearCookies({name})
          else await context.addCookies([{name,value,url:origin + '/',secure:true,httpOnly:true,sameSite:'Strict'}])
        }
        const outputHeaders=Object.fromEntries([...response.headers].filter(([name])=>name!=='set-cookie' && name!=='content-length' && name!=='content-encoding'))
        return route.fulfill({status:response.status,headers:outputHeaders,body:responseBody})
      }
      const file=url.pathname.startsWith('/assets/') ? `apps/web/dist${url.pathname}` : 'apps/web/dist/index.html'
      const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.woff2')?'font/woff2':file.endsWith('.woff')?'font/woff':file.endsWith('.html')?'text/html':'application/octet-stream'
      try { return route.fulfill({status:200,contentType:type,body:await readFile(file)}) } catch { return route.fulfill({status:404,body:''}) }
    })
    const page=await context.newPage(); page.setDefaultTimeout(15_000)
    const cdp=await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}})
    await page.goto(`${origin}/account/sign-in`)
    await page.getByRole('button',{name:'Sign up'}).click()
    await page.getByLabel('Name',{exact:true}).fill('Browser Fixture')
    await page.getByLabel('Email address').fill('browser-fixture@example.test')
    await page.getByRole('button',{name:'Continue with email'}).click()
    await page.getByRole('status').filter({hasText:'check your email'}).waitFor()
    const browserInbox=await (await call('/fixture-inbox')).json()
    const browserLink=browserInbox.message.match(new RegExp(escapedOrigin + '/account/verify-contact#token=[A-Za-z0-9_-]+&flow=password'))
    assert.ok(browserLink)
    await page.goto(browserLink[0]); await page.getByRole('button',{name:'Confirm email'}).click()
    await page.waitForURL('**/account/password?flow=signup')
    await page.getByLabel('Username').fill('browser.fixture')
    await page.getByLabel('Password',{exact:true}).fill(passwordValue)
    await page.getByLabel('Confirm password').fill(passwordValue)
    await page.getByRole('button',{name:'Continue',exact:true}).click()
    await page.waitForURL('**/volunteer')
    const invitationPage=await context.newPage();invitationPage.setDefaultTimeout(15_000)
    await invitationPage.goto(invitationLink[0])
    await invitationPage.getByText('This access requires two-factor verification with a passkey.').waitFor()
    assert.equal(await invitationPage.getByRole('button',{name:'Accept invitation'}).count(),0)
    await page.getByRole('radio', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Manage passkeys' }).click()
    const passkey = page.getByRole('dialog', { name: 'Manage passkeys' })
    await passkey.getByText('No passkeys added yet.').waitFor()
    await passkey.getByRole('button', { name: 'Add a passkey' }).click()
    await passkey.getByRole('status').getByText('Passkey added.').waitFor()
    await passkey.getByRole('button', { name: 'Close', exact: true }).click()
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/v1/me')).json()).session.assurance), 'passkey')
    await invitationPage.getByRole('button',{name:'Check verification'}).click()
    await invitationPage.getByRole('button',{name:'Accept invitation'}).click()
    await invitationPage.getByRole('status').filter({hasText:'Invitation accepted'}).waitFor()
    assert.equal((await db.prepare("SELECT count(*) AS n FROM volunteer_grants WHERE organization_id='preserved-org' AND action='assignment.manage' AND program_id='preserved-program' AND location_id='preserved-location'").first()).n,1)
    await invitationPage.close()
    await context.clearCookies({name:'__Host-ovelle_session'})
    await page.goto(`${origin}/account/sign-in`)
    await page.getByLabel('Email or username').fill('browser.fixture')
    await page.getByLabel('Password',{exact:true}).fill('wrong fixture password')
    await page.getByRole('button',{name:'Continue with email'}).click()
    await page.getByRole('alert').filter({hasText:'could not be completed'}).waitFor()
    await page.getByLabel('Password',{exact:true}).fill(passwordValue)
    await page.getByRole('button',{name:'Continue with email'}).click()
    await page.waitForURL('**/volunteer')
    await page.goto(`${origin}/account/sign-in`)
    await page.getByRole('button',{name:'Forgot password?'}).click()
    await page.getByLabel('Email address').fill('browser-fixture@example.test')
    await page.getByRole('button',{name:'Send reset link'}).click()
    await page.getByRole('status').filter({hasText:'check your email'}).waitFor()
    const browserResetInbox=await (await call('/fixture-inbox')).json()
    const browserResetLink=browserResetInbox.message.match(new RegExp(escapedOrigin + '/account/verify-contact#token=[A-Za-z0-9_-]+&flow=password-reset'))
    assert.ok(browserResetLink)
    await page.goto(browserResetLink[0]); await page.getByRole('button',{name:'Confirm email'}).click()
    await page.waitForURL('**/account/password?flow=reset')
    await page.getByLabel('Password',{exact:true}).fill(replacement)
    await page.getByLabel('Confirm password').fill(replacement)
    await page.getByRole('button',{name:'Continue',exact:true}).click()
    await page.getByText('Your password has been updated. Sign in with your new password.').waitFor()
    await page.getByRole('link',{name:'Return to sign in'}).click()
    await page.getByLabel('Email or username').fill('browser.fixture')
    await page.getByLabel('Password',{exact:true}).fill(replacement)
    await page.getByRole('button',{name:'Continue with email'}).click()
    await page.waitForURL('**/volunteer')
    if (environment === 'production') {
      await page.goto(origin + '/account?purpose=staff')
      await page.getByRole('button', { name: 'Use existing passkey' }).click()
      await page.getByRole('status').filter({ hasText: 'Passkey verified' }).waitFor()
      assert.equal(await page.evaluate(async () => (await (await fetch('/api/v1/me')).json()).session.assurance), 'passkey')
      await verifyProductionDesktopLifecycle(runtime, context)
    }
    assert.deepEqual(leaked,[])
    await context.close()
  } finally { await browser.close() }
  await db.prepare('DROP TRIGGER password_reset_events_no_delete').run()
  assert.equal((await (await call('/api/v1/auth/prelogin')).json()).passwordEnabled,undefined)
  assert.equal((await call('/api/v1/auth/password/login/status')).status,404)
  console.log(`PASSWORD_${environment.toUpperCase()}_WORKER_VERIFIED: bundled Worker and Chromium, ephemeral D1, fixture mail, real OPAQUE signup, scoped invitation and passkey, login, reset and session revocation; no live credentials or network`)
} finally { await runtime.dispose() }
