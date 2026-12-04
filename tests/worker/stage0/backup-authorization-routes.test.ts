import type { SendEmail } from '@cloudflare/workers-types'
import { beforeAll, expect, it } from 'vitest'
import worker from '../../../src/cloudflare/worker-production'
import { issueSession, prepareSessionIssuance, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { pinRecoveryCaptureEpoch } from '../../../src/cloudflare/stage0/backup/recovery-capture-epoch'
import { requireCurrentRecoveryCapture } from '../../../src/cloudflare/stage0/backup/recovery-capture-pages'
import type { BackupScheduleAuthorization } from '../../../src/cloudflare/stage0/backup/schedule-authorization'
import { databaseFixture } from './database'

const origin = 'https://ovelle.org'
const root = '/api/v1/organizations/org-a/backup-authorization'
const edgeIp = '192.0.2.9'
type Fixture = Awaited<ReturnType<typeof databaseFixture>>
type AuthorizationResult = { authorization: BackupScheduleAuthorization | null }
let firstPem: string
let secondPem: string
let firstFingerprint: string
let secondFingerprint: string

async function recipient() {
  const pair = await crypto.subtle.generateKey({
    name: 'RSA-OAEP', modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
  }, true, ['encrypt', 'decrypt'])
  if (!('publicKey' in pair)) throw new Error('Expected a test key pair')
  const der = await crypto.subtle.exportKey('spki', pair.publicKey)
  if (!(der instanceof ArrayBuffer)) throw new Error('Expected a test public key')
  const base64 = btoa(String.fromCharCode(...new Uint8Array(der)))
  const pem = '-----BEGIN PUBLIC KEY-----\n' + base64.match(/.{1,64}/g)!.join('\n') + '\n-----END PUBLIC KEY-----\n'
  const checksum = new Uint8Array(await crypto.subtle.digest('SHA-256', der))
  return { pem, fingerprint: Array.from(checksum, byte => byte.toString(16).padStart(2, '0')).join('') }
}

beforeAll(async () => {
  const [first, second] = await Promise.all([recipient(), recipient()])
  firstPem = first.pem
  secondPem = second.pem
  firstFingerprint = first.fingerprint
  secondFingerprint = second.fingerprint
})

function environment(f: Fixture) {
  f.ctx.clock.now = Date.now
  return {
    APP_ENV: 'production', DB: f.db,
    AUTH_EMAIL: { send: async () => { throw new Error('Owner route attempted email') } } as unknown as SendEmail,
    AUTH_ORIGIN: origin, AUTH_RP_ID: 'ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', ''),
    ASSETS: { fetch: async () => new Response('fixture asset') },
  }
}

async function passkey(f: Fixture, account: string, age = 0) {
  const time = Date.now() - age
  const credential = 'fixture-key-' + account
  await f.execute('INSERT OR IGNORE INTO passkey_users(account_id,user_handle) VALUES(?,?)', account, account.repeat(43)).run()
  await f.execute(`INSERT OR IGNORE INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
    VALUES(?,?,'AA',0,'singleDevice',0,'[]','Fixture',?)`, credential, account, time).run()
  const prepared = await prepareSessionIssuance(f.ctx, {
    id: f.ctx.ids.next(), account_id: account, method: 'passkey', assurance: 'passkey', transport: 'browser',
    account_security_version: 1, external_identity_id: null, external_identity_version: null,
    connection_id: null, connection_version: null, created_at: time, authenticated_at: time,
    passkey_verified_at: time, expires_at: time + 3_600_000, passkey_credential_id: credential,
  })
  await prepared.insert.run()
  return prepared.issued
}

function call(env: ReturnType<typeof environment>, action: string, options: {
  session?: IssuedSession; body?: unknown; headers?: Record<string, string>; path?: string; method?: string; host?: string; edge?: boolean
} = {}) {
  const headers = new Headers({ 'CF-Connecting-IP': edgeIp })
  if (options.session) headers.set('Cookie', `__Host-ovelle_session=${options.session.token}`)
  if (options.body !== undefined) {
    headers.set('Content-Type', 'application/json')
    headers.set('Origin', origin)
    if (options.session?.csrfToken) headers.set('X-CSRF-Token', options.session.csrfToken)
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value)
  const req = new Request((options.host ?? origin) + (options.path ?? root) + '/' + action, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'), headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  if (options.edge !== false) Object.defineProperty(req, 'cf', { value: { colo: 'TST' } })
  return worker.fetch(req as Parameters<typeof worker.fetch>[0], env)
}

const active = (f: Fixture, organizations = 'org-a') => ({
  ...environment(f), OVELLE_BACKUP_OWNER_ENABLED: 'true', OVELLE_BACKUP_OWNER_ORGANIZATIONS: organizations,
})

async function privateResult(response: Response, status: number) {
  expect(response.status).toBe(status)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(response.headers.get('Set-Cookie')).toBeNull()
  expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
  return response
}

it('keeps owner routes dark unless both reviewed migrations and explicit hosted eligibility exist', async () => {
  const f = await databaseFixture()
  const session = await passkey(f, 'a')
  const incomplete = { ...environment(f), OVELLE_BACKUP_OWNER_ENABLED: 'true' }
  for (const env of [environment(f), incomplete, active(f, '*'), active(f, 'org-a,org-a'), active(f, 'org-b')]) {
    expect((await call(env, 'status', { session })).status).toBe(404)
  }
  const env = active(f)
  expect((await call(env, 'status', { session, path: '/api/v1/native/organizations/org-a/backup-authorization' })).status).toBe(404)
  expect((await call(env, 'status', { session, host: 'https://dev.ovelle.org' })).status).toBe(404)
  expect((await call(env, 'status', { session, edge: false })).status).toBe(503)
  const preEpoch = await databaseFixture(60)
  const preEpochSession = await passkey(preEpoch, 'a')
  await privateResult(await call(active(preEpoch), 'status', { session: preEpochSession }), 404)
})

it('requires current owner, a recent bound passkey, same origin and CSRF before exposing or changing a grant', async () => {
  const f = await databaseFixture()
  const env = active(f, 'org-a,org-b')
  const owner = await passkey(f, 'a')
  const stale = await passkey(f, 'a', 300_001)
  const admin = await passkey(f, 'c')
  const password = await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')
  const syntheticUnbound = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await privateResult(await call(env, 'status'), 401)
  for (const session of [stale, admin, password, syntheticUnbound]) {
    await privateResult(await call(env, 'status', { session }), 403)
    await privateResult(await call(env, 'enroll', { session, body: { recipientPublicKeyPem: firstPem } }), 403)
  }
  await privateResult(await call(env, 'status', { session: owner, path: '/api/v1/organizations/org-b/backup-authorization' }), 403)
  await privateResult(await call(env, 'status', { session: owner, headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403)
  await privateResult(await call(env, 'status', { session: owner, headers: { Authorization: 'Bearer rejected' } }), 401)
  const body = { recipientPublicKeyPem: firstPem }
  await privateResult(await call(env, 'enroll', { session: owner, body, headers: { Origin: 'https://outside.invalid' } }), 403)
  await privateResult(await call(env, 'enroll', { session: owner, body, headers: { 'X-CSRF-Token': '' } }), 403)
  await privateResult(await call(env, 'enroll', { session: owner }), 405)
  await privateResult(await call(env, 'enroll?bypass=1', { session: owner, body }), 400)
  expect(await f.execute('SELECT count(*) AS n FROM backup_schedule_authorizations').first('n')).toBe(0)
})

it('enrolls public-key metadata, rotates with CAS, and revokes the live grant without scheduling anything', async () => {
  const f = await databaseFixture()
  const env = active(f)
  const owner = await passkey(f, 'a')
  async function metadata(action: string, status: number, body?: unknown) {
    const response = await privateResult(await call(env, action, { session: owner, body }), status)
    return (await response.json() as AuthorizationResult).authorization
  }
  expect(await metadata('status', 200)).toBeNull()
  for (const body of [
    { recipientPublicKeyPem: firstPem, privateKey: 'never accepted' },
    { recipientPublicKeyPem: firstPem.replaceAll('PUBLIC KEY', 'PRIVATE KEY') },
    { recipientPublicKeyPem: 'x'.repeat(4100) },
  ]) await privateResult(await call(env, 'enroll', { session: owner, body }), 400)
  const initial = await metadata('enroll', 201, { recipientPublicKeyPem: firstPem })
  if (!initial) throw new Error('Missing authorization')
  expect(initial).toEqual({ id: initial.id, organizationId: 'org-a', recipientKeySha256: firstFingerprint })
  const initialPin = await pinRecoveryCaptureEpoch(f.db, initial)
  if (!initialPin) throw new Error('Missing live initial authorization')
  expect(await metadata('status', 200)).toEqual(initial)
  await privateResult(await call(env, 'enroll', { session: owner, body: { recipientPublicKeyPem: secondPem } }), 409)
  await privateResult(await call(env, 'rotate', {
    session: owner, body: { recipientPublicKeyPem: secondPem, expectedAuthorizationId: 'unexpected-grant' },
  }), 409)
  const rotated = await metadata('rotate', 200, { recipientPublicKeyPem: secondPem, expectedAuthorizationId: initial.id })
  if (!rotated) throw new Error('Missing rotated authorization')
  expect(rotated).toEqual({ id: rotated.id, organizationId: 'org-a', recipientKeySha256: secondFingerprint })
  expect(rotated.id).not.toBe(initial.id)
  await expect(requireCurrentRecoveryCapture(f.db, initialPin)).rejects.toMatchObject({ code: 'conflict' })
  const rotatedPin = await pinRecoveryCaptureEpoch(f.db, rotated)
  if (!rotatedPin) throw new Error('Missing live rotated authorization')
  await privateResult(await call(env, 'revoke', { session: owner, body: { expectedAuthorizationId: initial.id } }), 409)
  const result = await privateResult(await call(env, 'revoke', { session: owner, body: { expectedAuthorizationId: rotated.id } }), 204)
  expect(await result.text()).toBe('')
  expect(await metadata('status', 200)).toBeNull()
  await expect(requireCurrentRecoveryCapture(f.db, rotatedPin)).rejects.toMatchObject({ code: 'conflict' })
  expect((await f.execute("SELECT state FROM backup_schedule_authorizations ORDER BY rowid").all()).results)
    .toEqual([{ state: 'rotated' }, { state: 'revoked' }])
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_scheduled_email_outbox').first('n')).toBe(0)
})
