import { expect, it } from 'vitest'
import type { D1Database, SendEmail } from '@cloudflare/workers-types'
import worker from '../../../src/cloudflare/worker-production'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'

const origin = 'https://ovelle.org'
const admissionKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', '')
function request(path: string, options: { origin?: string; ip?: string; edge?: boolean; worker?: boolean; authorization?: string } = {}) {
  const headers = new Headers()
  if (options.ip) headers.set('CF-Connecting-IP', options.ip)
  if (options.worker) headers.set('CF-Worker', 'subrequest.example')
  if (options.authorization) headers.set('Authorization', options.authorization)
  const value = new Request((options.origin ?? origin) + path, { headers })
  if (options.edge) Object.defineProperty(value, 'cf', { value: { colo: 'TST' } })
  return value as Parameters<typeof worker.fetch>[0]
}
function environment(db: D1Database) {
  return { APP_ENV: 'production', DB: db, AUTH_EMAIL: { send: async () => ({ messageId: 'fixture' }) } as unknown as SendEmail,
    AUTH_ORIGIN: origin, AUTH_RP_ID: 'ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret', AUTH_ADMISSION_KEY: admissionKey,
    ASSETS: { fetch: async () => new Response('asset') }, STORAGE: {}, R2_ACCOUNT_ID: 'fixture', R2_BUCKET_NAME: 'fixture' }
}

it('keeps production composition pinned to its origin and trusted edge', async () => {
  const f = await databaseFixture(), env = environment(f.db)
  const allowed = await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' }), env)
  expect(allowed.status).toBe(200)
  expect(await allowed.json()).toMatchObject({ siteKey: 'fixture-site' })
  expect(allowed.headers.get('Cache-Control')).toBe('no-store')
  for (const input of [{ edge: false, ip: '192.0.2.9' }, { edge: true }, { edge: true, ip: '192.0.2.9', worker: true }, { edge: true, ip: 'bad,192.0.2.9' }]) {
    expect((await worker.fetch(request('/api/v1/auth/prelogin', input), env)).status).toBe(503)
  }
  expect((await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9', origin: 'https://dev.ovelle.org' }), env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' }), { ...env, APP_ENV: 'development' })).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' }), { ...env, AUTH_EMAIL: undefined })).status).toBe(503)
})

it('does not expose unreviewed routes or invalid password and provider configuration', async () => {
  const f = await databaseFixture(), env = environment(f.db), edge = { edge: true, ip: '192.0.2.9' }
  const configured = { ...env, AUTH_PASSWORD_ENABLED: 'true', AUTH_OPAQUE_SETUP_ID: 'fixture', AUTH_OPAQUE_SETUP: 'S'.repeat(171),
    AUTH_OPAQUE_TICKET_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replaceAll('=', ''), GIVING_SQUARE_ENABLED: 'true' }
  expect(await (await worker.fetch(request('/api/v1/auth/prelogin', edge), configured)).json()).not.toHaveProperty('passwordEnabled')
  expect((await worker.fetch(request('/api/v1/auth/recovery/consume', edge), env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/organizations', edge), env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/native/me', edge), env)).status).toBe(401)
})

it('resolves production native access against current database authorization', async () => {
  const f = await databaseFixture(), env = environment(f.db)
  f.ctx.clock.now = Date.now
  const session = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const auth = { edge: true, ip: '192.0.2.9', authorization: `Bearer ${session.token}` }
  expect((await worker.fetch(request('/api/v1/native/me/organizations', auth), env)).status).toBe(200)
  expect((await worker.fetch(request('/api/v1/native/organizations/org-a/memberships', auth), env)).status).toBe(200)
  expect((await worker.fetch(request('/api/v1/native/organizations/org-b/memberships', auth), env)).status).toBe(404)
  const report = '/organizations/org-a/volunteer-participation-report?programId=a1&locationId=ax&from=100&until=200&filter=all'
  const response = await worker.fetch(request('/api/v1/native' + report, auth), env)
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ totals: { shifts: 0, approvedMinutes: 0 }, shifts: [] })
  expect((await worker.fetch(request('/api/v1' + report, auth), env)).status).toBe(404)
  const explanation = '/api/v1/native/organizations/org-a/volunteer-participation-report/explain'
  const base = request(explanation, auth)
  const ask = new Request(base, { method: 'POST', headers: { ...Object.fromEntries(base.headers), 'Content-Type': 'application/json' },
    body: JSON.stringify({ programId: 'a1', locationId: 'ax', from: 100, until: 200 }) })
  Object.defineProperty(ask, 'cf', { value: base.cf })
  expect(await (await worker.fetch(ask as typeof base, env)).json()).toEqual({ source: 'rules', priority: null })
})

it('routes recurring shifts through the hosted native scheduling boundary', async () => {
  const f = await databaseFixture(), env = environment(f.db)
  f.ctx.clock.now = Date.now
  const session = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const auth = { edge: true, ip: '192.0.2.9', authorization: `Bearer ${session.token}` }
  const start = Date.now() + 86_400_000
  const series = '/organizations/org-a/volunteer-series'
  const submit = (path: string) => {
    const base = request(path, auth)
    const write = new Request(base, { method: 'POST', headers: {
      ...Object.fromEntries(base.headers), 'Content-Type': 'application/json', 'Idempotency-Key': 'hosted-shift-series',
    }, body: JSON.stringify({ programId: 'a1', locationId: 'ax', title: 'Weekly shift', startsAt: start,
      endsAt: start + 3_600_000, capacity: 3, count: 3 }) })
    Object.defineProperty(write, 'cf', { value: base.cf })
    return worker.fetch(write as typeof base, env)
  }
  expect((await submit('/api/v1' + series)).status).toBe(404)
  const response = await submit('/api/v1/native' + series)
  expect(response.status).toBe(201)
  const result = await response.json() as { seriesId: string; id: string; affected: number }
  const query = new URLSearchParams({ programId: 'a1', locationId: 'ax', from: String(start - 1), until: String(start + 21 * 86_400_000) })
  const schedule = await worker.fetch(request('/api/v1/native/organizations/org-a/volunteer-schedule?' + query, auth), env)
  const data = await schedule.json() as { occurrences: { id: string; seriesId: string }[] }
  expect(result.affected).toBe(3)
  expect(data.occurrences).toHaveLength(3)
  expect(data.occurrences.every(row => row.seriesId === result.seriesId)).toBe(true)
  expect(data.occurrences[0].id).toBe(result.id)
})
