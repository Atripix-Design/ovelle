import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { lstat, readFile } from 'node:fs/promises'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { opaqueWorkerModules } from './stage0-opaque-module.mjs'

// Research-only compatibility fixture. This is not imported by the application
// and cannot enroll accounts or issue sessions. The input hash makes upstream
// package changes an explicit review instead of an implicit binary rewrite.
const { adapted, wasm } = await opaqueWorkerModules()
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
const recoveryPath = process.env.OVELLE_OPAQUE_RECOVERY_FILE
async function loadRecoverySetup(path) {
  const info = await lstat(path)
  if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.()) {
    throw new Error('Use an owner-only regular file for local OPAQUE recovery')
  }
  let setup
  try { ({ setup } = JSON.parse(await readFile(path, 'utf8'))) } catch {
    throw new Error('Invalid local OPAQUE recovery file')
  }
  if (typeof setup !== 'string' || !/^[A-Za-z0-9_-]{171}$/.test(setup)) throw new Error('Invalid local OPAQUE setup')
  return setup
}
const serverSetup = recoveryPath ? await loadRecoverySetup(recoveryPath) : opaque.server.createSetup()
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
  if (recoveryPath) console.log('OPAQUE_PRIVATE_RECOVERY_VERIFIED: recovered setup works locally; no values exported or hosted state changed')
} finally { await runtime.dispose() }
