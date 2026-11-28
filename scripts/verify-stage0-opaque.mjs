import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'

// Research-only compatibility fixture. This is not imported by the application
// and cannot enroll accounts or issue sessions. The input hash makes upstream
// package changes an explicit review instead of an implicit binary rewrite.
const source = await readFile('node_modules/@serenity-kit/opaque/esm/index.js', 'utf8')
const sha256 = value => createHash('sha256').update(value).digest('hex')
assert.equal(sha256(source), '1e8d56383a77948e453085b6d4f52dcb9645f8bfff32395738b63d3a2e2fcb52', 'Unexpected OPAQUE package JavaScript')
const matcher = /function wasmData\(imports\)\{return _loadWasmModule\(0, null, '([A-Za-z0-9+/=]+)'\)\}/g
const matches = [...source.matchAll(matcher)]
assert.equal(matches.length, 1, 'Expected one embedded module')
const wasm = Buffer.from(matches[0][1], 'base64')
assert.equal(sha256(wasm), '32255973125fe9ac1fdf54d7f152361b302299f4b6678a1cb1c9baa978f0d6db', 'Unexpected OPAQUE WebAssembly')
const adapted = `import wasmModule from './opaque_bg.wasm';\n` + source.replace(matcher, 'function wasmData(){return wasmModule}')
const worker = `import {ready,server} from './adapted.mjs';
export default { async fetch(request) {
  await ready; const {operation,input}=await request.json();
  try {
    if(operation==='register') return Response.json(server.createRegistrationResponse(input));
    if(operation==='start') return Response.json(server.startLogin(input));
    if(operation==='finish') return Response.json(server.finishLogin(input));
    return new Response(null,{status:404});
  } catch { return new Response(null,{status:400}); }
} }`
const runtime = new Miniflare(convertV4MiniflareOptions({ modules: [
  { type: 'ESModule', path: 'worker.mjs', contents: worker },
  { type: 'ESModule', path: 'adapted.mjs', contents: adapted },
  { type: 'CompiledWasm', path: 'opaque_bg.wasm', contents: wasm },
], compatibilityDate: '2026-10-06', outboundService: () => new Response(null, { status: 503 }) }))
const require = createRequire(import.meta.url)
const opaque = require('@serenity-kit/opaque')
await opaque.ready
const password = 'synthetic-fixture-password', userIdentifier = 'fixture-account'
const serverSetup = opaque.server.createSetup()
const keyStretching = { 'argon2id-custom': { memory: 19456, iterations: 2, parallelism: 1 } }
const call = async (operation, input) => runtime.dispatchFetch('http://fixture.invalid/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation, input }) })
try {
  const registration = opaque.client.startRegistration({ password })
  const register = await call('register', { serverSetup, userIdentifier, registrationRequest: registration.registrationRequest })
  assert.equal(register.status, 200)
  const record = opaque.client.finishRegistration({ password, registrationResponse: (await register.json()).registrationResponse, clientRegistrationState: registration.clientRegistrationState, keyStretching })
  const client = opaque.client.startLogin({ password })
  const started = await call('start', { serverSetup, userIdentifier, registrationRecord: record.registrationRecord, startLoginRequest: client.startLoginRequest })
  assert.equal(started.status, 200)
  const start = await started.json()
  const finish = opaque.client.finishLogin({ password, clientLoginState: client.clientLoginState, loginResponse: start.loginResponse, keyStretching })
  assert.ok(finish)
  const verified = await call('finish', { serverLoginState: start.serverLoginState, finishLoginRequest: finish.finishLoginRequest })
  assert.equal(verified.status, 200)
  assert.equal((await verified.json()).sessionKey, finish.sessionKey)
  const wrongPassword = 'wrong-synthetic-password', wrong = opaque.client.startLogin({ password: wrongPassword })
  const wrongStart = await (await call('start', { serverSetup, userIdentifier, registrationRecord: record.registrationRecord, startLoginRequest: wrong.startLoginRequest })).json()
  let rejected = false
  try { rejected = !opaque.client.finishLogin({ password: wrongPassword, clientLoginState: wrong.clientLoginState, loginResponse: wrongStart.loginResponse, keyStretching }) } catch { rejected = true }
  assert.ok(rejected, 'A wrong password must fail client authentication')
  const unknownClient = opaque.client.startLogin({ password })
  const unknown = await (await call('start', { serverSetup, userIdentifier: 'unknown-fixture-account', registrationRecord: null, startLoginRequest: unknownClient.startLoginRequest })).json()
  assert.equal(unknown.loginResponse.length, start.loginResponse.length, 'Unknown user response length differs')
  const malformed = await call('finish', { serverLoginState: start.serverLoginState, finishLoginRequest: 'malformed' })
  assert.equal(malformed.status, 400)
  console.log('OPAQUE_WORKER_FIXTURE_VERIFIED: synthetic registration, login, wrong password, unknown response length, malformed finish; no app or hosted integration')
} finally { await runtime.dispose() }
