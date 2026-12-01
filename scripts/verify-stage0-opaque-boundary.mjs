import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { readFile } from 'node:fs/promises'
import { opaqueWorkerModules } from './stage0-opaque-module.mjs'

// Synthetic local integration only: no network, user credentials or live DB.
const { adapted, wasm } = await opaqueWorkerModules()
assert.equal(await readFile('src/cloudflare/stage0/auth/password/vendor/opaque.mjs', 'utf8'), adapted, 'Vendored Worker adapter must match the pinned package')
assert.deepEqual(await readFile('src/cloudflare/stage0/auth/password/vendor/opaque_bg.wasm'), wasm, 'Vendored Worker WASM must match the pinned package')
const fixture = await build({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
  import { ready, server } from './adapted.mjs';
  import { issueSession, resolveSession } from './src/cloudflare/stage0/auth/sessions';
  import { beginPasswordRegistration, registerFirstPasswordCredential } from './src/cloudflare/stage0/auth/password/credentials';
  import { startRegistrationProof, finishRegistrationProof } from './src/cloudflare/stage0/auth/password/proof';
  import { startPasswordLogin, finishPasswordLogin } from './src/cloudflare/stage0/auth/password/login';
  import { beginPasswordSignup, confirmPasswordSignupEmail } from './src/cloudflare/stage0/auth/password/signup';
  import { startSignupCredential, proveSignupCredential, finishPasswordSignup } from './src/cloudflare/stage0/auth/password/signup-credential';
  import { beginPasswordReset, confirmPasswordResetEmail, startResetCredential, proveResetCredential, finishPasswordReset } from './src/cloudflare/stage0/auth/password/reset';
  import { beginPrelogin } from './src/cloudflare/stage0/auth/prelogin';
  import { handlePasswordRequest } from './src/cloudflare/stage0/auth/password-routes';
  import { developmentPasswordRuntime } from './src/cloudflare/stage0/auth/password/runtime';
  const key = new Uint8Array(32).fill(7);
  let inbox = '', fixtureSetup = '';
  export default { async fetch(request, env) {
    await ready;
    const ctx = { db:env.DB, clock:{now:Date.now}, ids:{next:()=>crypto.randomUUID()}, requestId:crypto.randomUUID(), config:{environment:'development',origin:'https://fixture.invalid'}, mailer:{send:async message=>{inbox=message.url;return {status:'accepted',providerId:'fixture'}}} };
    try {
      const path = new URL(request.url).pathname, budget = new Uint8Array(32).fill(8);
      if(path==='/prelogin') { const pre = await beginPrelogin(ctx,request,budget); return Response.json({csrfToken:pre.csrfToken},{headers:{'Set-Cookie':pre.cookie}}); }
      if(path.startsWith('/api/v1/auth/password/')) {
        const flow = path.split('/')[5];
        return handlePasswordRequest(ctx,request,{budgetKey:budget,ticketKey:key,setup:{id:'fixture-setup',secret:fixtureSetup},server,trustedIp:'192.0.2.8',turnstileSecret:'fixture',
          turnstileFetch:async()=>Response.json({success:true,hostname:'fixture.invalid',action:'password_'+flow,challenge_ts:new Date().toISOString()})});
      }
      const input = await request.json();
      if(input.op==='runtime-check') {
        const env = {APP_ENV:'development',AUTH_PASSWORD_ENABLED:input.enabled,AUTH_OPAQUE_SETUP_ID:'fixture-setup',AUTH_OPAQUE_SETUP:input.setup,AUTH_OPAQUE_TICKET_KEY:'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc'};
        const result = await developmentPasswordRuntime(env);
        return Response.json({enabled:Boolean(result),response:result ? result.server.createRegistrationResponse({serverSetup:result.setup.secret,userIdentifier:'runtime-fixture',registrationRequest:input.request}).registrationResponse : null});
      }
      if(input.op==='configure') { fixtureSetup=input.setup; return new Response(null,{status:204}); }
      if(input.op==='bootstrap') return Response.json(await issueSession(ctx,{accountId:'fixture-account',method:'password'},'browser'));
      const setup = {id:'fixture-setup',secret:input.setup};
      if(input.op==='inbox') return Response.json({url:inbox});
      if(input.op==='signup-start') return Response.json(await beginPasswordSignup(ctx,{email:input.email,displayName:'Fixture Signup',ip:'192.0.2.3'},budget));
      if(input.op==='signup-confirm') { await confirmPasswordSignupEmail(ctx,{token:input.token,binding:input.binding,contact:input.contact,ip:'192.0.2.3'},budget); return new Response(null,{status:204}); }
      if(input.op==='signup-registration') return Response.json(await startSignupCredential(ctx,input,setup,server));
      if(input.op==='signup-prove') return Response.json(await proveSignupCredential(ctx,input,setup,key,server));
      if(input.op==='signup-finish') return Response.json(await finishPasswordSignup(ctx,input,setup,key,server));
      if(input.op==='reset-start') return Response.json(await beginPasswordReset(ctx,{email:input.email,ip:'192.0.2.5'},budget));
      if(input.op==='reset-confirm') { await confirmPasswordResetEmail(ctx,{token:input.token,binding:input.binding,contact:input.contact,ip:'192.0.2.5'},budget); return new Response(null,{status:204}); }
      if(input.op==='reset-registration') return Response.json(await startResetCredential(ctx,input,setup,server));
      if(input.op==='reset-prove') return Response.json(await proveResetCredential(ctx,input,setup,key,server));
      if(input.op==='reset-finish') { await finishPasswordReset(ctx,input,setup,key,server); return new Response(null,{status:204}); }
      if(input.op==='login-start') return Response.json(await startPasswordLogin(ctx,{email:input.email,request:input.request,ip:input.ip || '192.0.2.1'},setup,key,budget,server));
      if(input.op==='login-finish') return Response.json(await finishPasswordLogin(ctx,{token:input.token,binding:input.binding,ticket:input.ticket,request:input.request,ip:input.ip || '192.0.2.1'},setup,key,budget,server));
      const principal = await resolveSession(ctx,input.session,'browser');
      if(input.op==='begin') {
        const tx = await beginPasswordRegistration(ctx,principal,'fixture-setup');
        const result = server.createRegistrationResponse({serverSetup:input.setup,userIdentifier:'fixture-account',registrationRequest:input.request});
        return Response.json({...tx,...result});
      }
      if(input.op==='prove') return Response.json(await startRegistrationProof(ctx,principal,input.token,input.binding,input.record,input.request,setup,key,server));
      if(input.op==='finish') {
        const proof = await finishRegistrationProof(ctx,principal,input.token,input.binding,input.record,input.ticket,input.request,setup,key,server);
        await registerFirstPasswordCredential(ctx,principal,input.token,input.binding,input.record,proof);
        return new Response(null,{status:204});
      }
      return new Response(null,{status:404});
    } catch { return new Response(null,{status:400}); }
  } }` }, bundle: true, write: false, format: 'esm', platform: 'browser', external: ['./adapted.mjs', './vendor/opaque.mjs'] })
const runtime = new Miniflare(convertV4MiniflareOptions({ modules: [
  { type: 'ESModule', path: 'worker.mjs', contents: fixture.outputFiles[0].text },
  { type: 'ESModule', path: 'adapted.mjs', contents: adapted },
  { type: 'CompiledWasm', path: 'opaque_bg.wasm', contents: wasm },
  { type: 'ESModule', path: 'vendor/opaque.mjs', contents: adapted },
  { type: 'CompiledWasm', path: 'vendor/opaque_bg.wasm', contents: wasm },
], compatibilityDate: '2026-10-06', d1Databases: ['DB'], outboundService: () => new Response(null, { status: 503 }) }))
const opaque = createRequire(import.meta.url)('@serenity-kit/opaque')
await opaque.ready
try {
  const db = await runtime.getD1Database('DB')
  for (const migration of await readD1Migrations('./migrations')) await db.batch(migration.queries.map(query => db.prepare(query)))
  const now = Date.now()
  await db.prepare("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('fixture-account','fixture@example.test','Fixture',?,?)").bind(now, now).run()
  const call = (op, data = {}) => runtime.dispatchFetch('http://fixture.invalid/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, ...data }) })
  const session = (await (await call('bootstrap')).json()).token
  const password = 'synthetic-password', setup = opaque.server.createSetup(), keyStretching = { 'argon2id-custom': { memory: 19456, iterations: 2, parallelism: 1 } }
  const runtimeProbe = opaque.client.startRegistration({ password })
  assert.equal((await (await call('runtime-check', { enabled: 'false', setup, request: runtimeProbe.registrationRequest })).json()).enabled, false)
  assert.equal((await (await call('runtime-check', { enabled: 'true', setup: 'S'.repeat(171), request: runtimeProbe.registrationRequest })).json()).enabled, false)
  const runtimeCheck = await (await call('runtime-check', { enabled: 'true', setup, request: runtimeProbe.registrationRequest })).json()
  assert.equal(runtimeCheck.enabled, true)
  assert.equal(runtimeCheck.response.length, 86)
  assert.equal((await call('configure', { setup })).status, 204)
  const jar = new Map()
  const web = async (path, body, csrfToken) => {
    const headers = { Cookie: [...jar].map(([name, value]) => name + '=' + value).join('; ') }
    if (body) Object.assign(headers, { Origin: 'https://fixture.invalid', 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken })
    const response = await runtime.dispatchFetch('https://fixture.invalid' + path, { method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}) })
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';')[0], split = pair.indexOf('=')
      if (line.includes('Max-Age=0')) jar.delete(pair.slice(0, split)); else jar.set(pair.slice(0, split), pair.slice(split + 1))
    }
    return response
  }
  const webPrelogin = await (await web('/prelogin')).json()
  const webSignupResponse = await web('/api/v1/auth/password/signup/start', { email: 'web@example.test', displayName: 'Web Fixture', turnstileToken: 'fixture' }, webPrelogin.csrfToken)
  assert.equal(webSignupResponse.status, 202)
  const webSignup = await webSignupResponse.json(), webEmail = (await (await call('inbox')).json()).url
  const webContact = new URLSearchParams(new URL(webEmail).hash.slice(1)).get('token')
  assert.equal((await web('/api/v1/auth/password/signup/confirm', { contact: webContact }, webSignup.csrfToken)).status, 204)
  const webRegistration = opaque.client.startRegistration({ password })
  const webRegistrationResponse = await (await web('/api/v1/auth/password/signup/registration', { request: webRegistration.registrationRequest }, webSignup.csrfToken)).json()
  const webRecord = opaque.client.finishRegistration({ password, clientRegistrationState: webRegistration.clientRegistrationState, registrationResponse: webRegistrationResponse.response, keyStretching }).registrationRecord
  const webProofClient = opaque.client.startLogin({ password })
  const webProof = await (await web('/api/v1/auth/password/signup/proof', { record: webRecord, request: webProofClient.startLoginRequest }, webSignup.csrfToken)).json()
  const webProofResult = opaque.client.finishLogin({ password, clientLoginState: webProofClient.clientLoginState, loginResponse: webProof.response, keyStretching })
  assert.equal((await web('/api/v1/auth/password/signup/finish', { record: webRecord, ticket: webProof.ticket, request: webProofResult.finishLoginRequest, username:'web.fixture' }, webSignup.csrfToken)).status, 200)
  assert.ok(jar.has('__Host-ovelle_session'))
  const webLoginPrelogin = await (await web('/prelogin')).json(), webLoginClient = opaque.client.startLogin({ password })
  const webLogin = await (await web('/api/v1/auth/password/login/start', { email: 'web.fixture', request: webLoginClient.startLoginRequest, turnstileToken: 'fixture' }, webLoginPrelogin.csrfToken)).json()
  const webLoginResult = opaque.client.finishLogin({ password, clientLoginState: webLoginClient.clientLoginState, loginResponse: webLogin.response, keyStretching })
  assert.equal((await web('/api/v1/auth/password/login/finish', { ticket: webLogin.ticket, request: webLoginResult.finishLoginRequest }, webLogin.csrfToken)).status, 200)
  const signup = await (await call('signup-start', { email: 'signup@example.test' })).json()
  const emailUrl = (await (await call('inbox')).json()).url
  const contact = new URLSearchParams(new URL(emailUrl).hash.slice(1)).get('token')
  assert.equal((await call('signup-confirm', { ...signup, contact })).status, 204)
  const signupRegistration = opaque.client.startRegistration({ password })
  const signupResponse = await (await call('signup-registration', { ...signup, setup, request: signupRegistration.registrationRequest })).json()
  const signupRecord = opaque.client.finishRegistration({ password, clientRegistrationState: signupRegistration.clientRegistrationState, registrationResponse: signupResponse.response, keyStretching }).registrationRecord
  const signupClient = opaque.client.startLogin({ password })
  const signupProof = await (await call('signup-prove', { ...signup, setup, record: signupRecord, request: signupClient.startLoginRequest })).json()
  const signupResult = opaque.client.finishLogin({ password, clientLoginState: signupClient.clientLoginState, loginResponse: signupProof.response, keyStretching })
  const signupPayload = { ...signup, setup, record: signupRecord, ticket: signupProof.ticket, request: signupResult.finishLoginRequest }
  assert.equal((await call('signup-finish', { ...signupPayload, record: 'R'.repeat(256) })).status, 400)
  const signupCompleted = await call('signup-finish', signupPayload)
  assert.equal(signupCompleted.status, 200)
  assert.equal((await signupCompleted.json()).principal.method, 'password')
  assert.equal((await call('signup-finish', signupPayload)).status, 400)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM organization_memberships m JOIN accounts a ON a.id=m.account_id WHERE a.email='signup@example.test'").first()).n, 0)
  const signupLoginClient = opaque.client.startLogin({ password })
  const signupLogin = await (await call('login-start', { email: 'signup@example.test', setup, request: signupLoginClient.startLoginRequest, ip: '192.0.2.4' })).json()
  const signupLoginResult = opaque.client.finishLogin({ password, clientLoginState: signupLoginClient.clientLoginState, loginResponse: signupLogin.response, keyStretching })
  const signupLoginCompleted = await call('login-finish', { setup, token: signupLogin.token, binding: signupLogin.binding, ticket: signupLogin.ticket, request: signupLoginResult.finishLoginRequest, ip: '192.0.2.4' })
  assert.equal(signupLoginCompleted.status, 200)
  assert.equal((await signupLoginCompleted.json()).principal.method, 'password')
  const reset = await (await call('reset-start', { email: 'signup@example.test' })).json()
  const resetUrl = (await (await call('inbox')).json()).url
  const resetContact = new URLSearchParams(new URL(resetUrl).hash.slice(1)).get('token')
  assert.equal((await call('reset-confirm', { ...reset, contact: resetContact })).status, 204)
  const newPassword = 'synthetic-new-password', resetRegistration = opaque.client.startRegistration({ password: newPassword })
  const resetResponse = await (await call('reset-registration', { ...reset, setup, request: resetRegistration.registrationRequest })).json()
  const resetRecord = opaque.client.finishRegistration({ password: newPassword, clientRegistrationState: resetRegistration.clientRegistrationState, registrationResponse: resetResponse.response, keyStretching }).registrationRecord
  const resetClient = opaque.client.startLogin({ password: newPassword })
  const resetProof = await (await call('reset-prove', { ...reset, setup, record: resetRecord, request: resetClient.startLoginRequest })).json()
  const resetResult = opaque.client.finishLogin({ password: newPassword, clientLoginState: resetClient.clientLoginState, loginResponse: resetProof.response, keyStretching })
  const resetPayload = { ...reset, setup, record: resetRecord, ticket: resetProof.ticket, request: resetResult.finishLoginRequest }
  assert.equal((await call('reset-finish', resetPayload)).status, 204)
  assert.equal((await call('reset-finish', resetPayload)).status, 400)
  const oldPasswordClient = opaque.client.startLogin({ password })
  const afterReset = await (await call('login-start', { email: 'signup@example.test', setup, request: oldPasswordClient.startLoginRequest, ip: '192.0.2.6' })).json()
  assert.equal(opaque.client.finishLogin({ password, clientLoginState: oldPasswordClient.clientLoginState, loginResponse: afterReset.response, keyStretching }), undefined)
  const newPasswordClient = opaque.client.startLogin({ password: newPassword })
  const newPasswordStart = await (await call('login-start', { email: 'signup@example.test', setup, request: newPasswordClient.startLoginRequest, ip: '192.0.2.7' })).json()
  const newPasswordFinish = opaque.client.finishLogin({ password: newPassword, clientLoginState: newPasswordClient.clientLoginState, loginResponse: newPasswordStart.response, keyStretching })
  assert.equal((await call('login-finish', { setup, token: newPasswordStart.token, binding: newPasswordStart.binding, ticket: newPasswordStart.ticket, request: newPasswordFinish.finishLoginRequest, ip: '192.0.2.7' })).status, 200)
  const registration = opaque.client.startRegistration({ password })
  const begun = await call('begin', { session, setup, request: registration.registrationRequest })
  assert.equal(begun.status, 200)
  const { token, binding, registrationResponse } = await begun.json()
  const { registrationRecord: record } = opaque.client.finishRegistration({ password, clientRegistrationState: registration.clientRegistrationState, registrationResponse, keyStretching })
  const client = opaque.client.startLogin({ password })
  const challenge = await call('prove', { session, token, binding, record, setup, request: client.startLoginRequest })
  assert.equal(challenge.status, 200)
  const { ticket, response } = await challenge.json()
  const result = opaque.client.finishLogin({ password, clientLoginState: client.clientLoginState, loginResponse: response, keyStretching })
  assert.ok(result)
  const payload = { session, token, binding, record, setup, ticket, request: result.finishLoginRequest }
  assert.equal((await call('finish', { ...payload, ticket: ticket.slice(0, -1) + (ticket.endsWith('A') ? 'B' : 'A') })).status, 400)
  assert.equal((await call('finish', { ...payload, record: 'R'.repeat(256) })).status, 400)
  assert.equal((await call('finish', { ...payload, request: 'F'.repeat(86) })).status, 400)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM password_credential_records WHERE account_id='fixture-account'").first()).n, 0)
  assert.equal((await call('finish', payload)).status, 204)
  assert.equal((await call('finish', payload)).status, 400)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM password_credential_records WHERE account_id='fixture-account'").first()).n, 1)
  assert.equal((await db.prepare("SELECT count(*) AS n FROM password_credential_events WHERE account_id='fixture-account'").first()).n, 1)
  const loginClient = opaque.client.startLogin({ password })
  const login = await call('login-start', { email: 'fixture@example.test', setup, request: loginClient.startLoginRequest })
  assert.equal(login.status, 200)
  const loginStart = await login.json()
  const unknownClient = opaque.client.startLogin({ password })
  const unknown = await call('login-start', { email: 'missing@example.test', setup, request: unknownClient.startLoginRequest })
  assert.equal(unknown.status, 200)
  const unknownStart = await unknown.json()
  assert.equal(unknownStart.response.length, loginStart.response.length)
  assert.equal(unknownStart.ticket.length, loginStart.ticket.length)
  const loginResult = opaque.client.finishLogin({ password, clientLoginState: loginClient.clientLoginState, loginResponse: loginStart.response, keyStretching })
  assert.ok(loginResult)
  const loginPayload = { setup, token: loginStart.token, binding: loginStart.binding, ticket: loginStart.ticket, request: loginResult.finishLoginRequest }
  assert.equal((await call('login-finish', { ...loginPayload, request: 'F'.repeat(86) })).status, 400)
  assert.equal((await call('login-finish', { ...loginPayload, binding: 'X'.repeat(43) })).status, 400)
  const complete = await call('login-finish', loginPayload)
  assert.equal(complete.status, 200)
  assert.equal((await complete.json()).principal.method, 'password')
  assert.equal((await call('login-finish', loginPayload)).status, 400)
  const rotatedClient = opaque.client.startLogin({ password })
  const rotatedStart = await (await call('login-start', { email: 'fixture@example.test', setup, request: rotatedClient.startLoginRequest, ip: '192.0.2.2' })).json()
  const rotatedResult = opaque.client.finishLogin({ password, clientLoginState: rotatedClient.clientLoginState, loginResponse: rotatedStart.response, keyStretching })
  await db.batch([
    db.prepare("INSERT INTO password_credential_records SELECT account_id,2,protocol,setup_id,registration_record,? FROM password_credential_records WHERE account_id='fixture-account' AND version=1").bind(Date.now()),
    db.prepare("UPDATE password_credential_active SET version=2 WHERE account_id='fixture-account'"),
  ])
  assert.equal((await call('login-finish', { setup, token: rotatedStart.token, binding: rotatedStart.binding, ticket: rotatedStart.ticket, request: rotatedResult.finishLoginRequest, ip: '192.0.2.2' })).status, 400)
  const staleClient = opaque.client.startLogin({ password })
  const staleStart = await (await call('login-start', { email: 'fixture@example.test', setup, request: staleClient.startLoginRequest })).json()
  const staleResult = opaque.client.finishLogin({ password, clientLoginState: staleClient.clientLoginState, loginResponse: staleStart.response, keyStretching })
  await db.prepare("UPDATE accounts SET disabled_at=? WHERE id='fixture-account'").bind(Date.now()).run()
  assert.equal((await call('login-finish', { setup, token: staleStart.token, binding: staleStart.binding, ticket: staleStart.ticket, request: staleResult.finishLoginRequest })).status, 400)
  console.log('OPAQUE_SIGNUP_RESET_AND_LOGIN_BOUNDARIES_VERIFIED: real synthetic protocol, verified-email signup and reset, encrypted tickets, D1 guards, old/new passwords, unknown response, tamper, disabled account and replay; isolated fixture only')
} finally { await runtime.dispose() }
