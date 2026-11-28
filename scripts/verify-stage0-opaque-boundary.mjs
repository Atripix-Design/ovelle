import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { readD1Migrations } from '@cloudflare/vitest-plugin'
import { opaqueWorkerModules } from './stage0-opaque-module.mjs'

// Synthetic local integration only: no network, user credentials or live DB.
const { adapted, wasm } = await opaqueWorkerModules()
const fixture = await build({ stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
  import { ready, server } from './adapted.mjs';
  import { issueSession, resolveSession } from './src/cloudflare/stage0/auth/sessions';
  import { beginPasswordRegistration, registerFirstPasswordCredential } from './src/cloudflare/stage0/auth/password/credentials';
  import { startRegistrationProof, finishRegistrationProof } from './src/cloudflare/stage0/auth/password/proof';
  import { startPasswordLogin, finishPasswordLogin } from './src/cloudflare/stage0/auth/password/login';
  const key = new Uint8Array(32).fill(7);
  export default { async fetch(request, env) {
    const input = await request.json(); await ready;
    const ctx = { db:env.DB, clock:{now:Date.now}, ids:{next:()=>crypto.randomUUID()}, requestId:crypto.randomUUID(), config:{}, mailer:{} };
    try {
      if(input.op==='bootstrap') return Response.json(await issueSession(ctx,{accountId:'fixture-account',method:'password'},'browser'));
      const setup = {id:'fixture-setup',secret:input.setup}, budget = new Uint8Array(32).fill(8);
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
  } }` }, bundle: true, write: false, format: 'esm', platform: 'browser', external: ['./adapted.mjs'] })
const runtime = new Miniflare(convertV4MiniflareOptions({ modules: [
  { type: 'ESModule', path: 'worker.mjs', contents: fixture.outputFiles[0].text },
  { type: 'ESModule', path: 'adapted.mjs', contents: adapted },
  { type: 'CompiledWasm', path: 'opaque_bg.wasm', contents: wasm },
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
  assert.equal((await db.prepare('SELECT count(*) AS n FROM password_credential_records').first()).n, 0)
  assert.equal((await call('finish', payload)).status, 204)
  assert.equal((await call('finish', payload)).status, 400)
  assert.equal((await db.prepare('SELECT count(*) AS n FROM password_credential_records').first()).n, 1)
  assert.equal((await db.prepare('SELECT count(*) AS n FROM password_credential_events').first()).n, 1)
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
  console.log('OPAQUE_REGISTRATION_AND_LOGIN_BOUNDARIES_VERIFIED: real synthetic protocol, encrypted tickets, D1 guards, unknown response, tamper, invalid proof, credential rotation, disabled account and replay; isolated fixture only')
} finally { await runtime.dispose() }
