import type { SendEmail } from '@cloudflare/workers-types'
import { expect, it } from 'vitest'
import developmentWorker from '../../../src/cloudflare/worker-development'
import productionWorker from '../../../src/cloudflare/worker-production'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import type { IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { recognitionEmailRuntime, runRecognitionDelivery } from '../../../src/cloudflare/stage0/volunteer/recognition-delivery'
import { databaseFixture } from './database'

const origin = 'https://ovelle.org'
const scope = { programId: 'a1', locationId: 'ax' }
const profilePath = '/api/v1/native/organizations/org-a/volunteer-recognition/fixture-person'
const preferencePath = '/api/v1/volunteer/recognition-preference'
const hour = 3_600_000

it('queues only consented, accrued milestones and checks corrected service before each private delivery', async () => {
  const f = await databaseFixture()
  f.ctx.clock.now = Date.now
  const owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  let volunteer = await issueSession(f.ctx, { accountId: 'b', method: 'password' }, 'browser')
  const sameOrganizationAdmin = await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'desktop')
  const otherOwner = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  const sent: { from: { email: string }; to: { email: string }; subject: string; text: string }[] = []
  let result: 'retry' | 'accept' | 'ambiguous' = 'retry'
  const authEmail = { async send(message: typeof sent[number]) {
    sent.push(message)
    if (result === 'retry') throw Object.assign(new Error('Synthetic refusal'), { code: 'E_RATE_LIMIT_EXCEEDED' })
    if (result === 'ambiguous') throw new Error('Synthetic missing acknowledgement')
    return { messageId: '<synthetic@example.test>' }
  } }
  const env = {
    APP_ENV: 'production', DB: f.db, AUTH_EMAIL: authEmail as unknown as SendEmail,
    AUTH_ORIGIN: origin, AUTH_RP_ID: 'ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', ''),
    VOLUNTEER_EMAIL_ENABLED: 'true', VOLUNTEER_RECOGNITION_ENABLED: 'true',
    ASSETS: { fetch: async () => new Response('asset') }, STORAGE: {}, R2_ACCOUNT_ID: 'fixture', R2_BUCKET_NAME: 'fixture',
  }

  const now = Date.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_people VALUES('fixture-person','org-a','Synthetic volunteer',?)", now),
    f.execute("INSERT INTO volunteer_people_scopes VALUES('org-a','fixture-person','a1','ax')"),
  ])
  async function seedShift(index: number, state: 'pending' | 'approved') {
    const id = 'shift-' + index
    const shiftStart = now - (12 - index) * 24 * hour
    await f.db.batch([
      f.execute("INSERT INTO volunteer_occurrences VALUES(?,'org-a','a1','ax','Private fixture shift',?,?,1,'published')", id, shiftStart, shiftStart + 12 * hour),
      f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a',?,'pack','Packer',1)", id),
      f.execute("INSERT INTO volunteer_readiness VALUES('org-a',?,'pack','fixture-person','ready','a',?)", id, now),
      f.execute("INSERT INTO volunteer_assignments VALUES(?,'org-a',?,'fixture-person','pack','confirmed',?)", id, id, now),
      f.execute("INSERT INTO volunteer_hours_submissions VALUES(?,'org-a',?,?,?,0,?)", id, id, shiftStart, shiftStart + 12 * hour, state),
    ])
    return id
  }
  async function decision(id: string, amount: number, suffix: string, type: 'approve' | 'adjust' = 'approve') {
    await f.execute("INSERT INTO volunteer_hours_decisions VALUES(?,'org-a',?,'a',?,?,?,?)",
      id + suffix, id, type, amount, type === 'adjust' ? 'Private coordinator adjustment note' : null, now).run()
  }

  const first = await seedShift(1, 'approved')
  await seedShift(2, 'pending')
  await f.execute(`INSERT INTO volunteer_portal_invitations
    (id,token_digest,organization_id,occurrence_id,role_id,person_id,contact_proof,issuer_membership_id,issuer_membership_version,created_at,expires_at,account_id,assignment_id)
    VALUES('invitation',?,'org-a',?,'pack','fixture-person',?,
      (SELECT id FROM organization_memberships WHERE organization_id='org-a' AND account_id='a'),1,?,?,'b',?)`,
    'a'.repeat(64), first, 'b'.repeat(43), now, now + hour, first).run()

  async function request(path: string, actor: IssuedSession, body?: object, csrf = true) {
    const headers = new Headers({ 'CF-Connecting-IP': '192.0.2.9' })
    if (actor.principal.transport === 'browser') {
      headers.set('Cookie', `__Host-ovelle_session=${actor.token}`)
      headers.set('Origin', origin)
      if (csrf && actor.csrfToken) headers.set('X-CSRF-Token', actor.csrfToken)
    } else headers.set('Authorization', `Bearer ${actor.token}`)
    if (body) {
      headers.set('Content-Type', 'application/json')
      headers.set('Idempotency-Key', 'fixture-recognition-queue')
    }
    const req = new Request(origin + path, { headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) })
    Object.defineProperty(req, 'cf', { value: { colo: 'TST' } })
    return productionWorker.fetch(req as Parameters<typeof productionWorker.fetch>[0], env)
  }

  const profile = (actor = owner, locationId = scope.locationId) =>
    request(profilePath + '?' + new URLSearchParams({ ...scope, locationId }), actor)
  const queue = (hours: number) => request(profilePath, owner, { ...scope, hours })
  const disabled = { ...env, VOLUNTEER_RECOGNITION_ENABLED: 'false', VOLUNTEER_EMAIL_ENABLED: 'false' }
  const development = { ...env, VOLUNTEER_EMAIL_ENABLED: 'false', APP_ENV: 'development',
    AUTH_ORIGIN: 'https://dev.ovelle.org', AUTH_RP_ID: 'dev.ovelle.org', AUTH_EMAIL_FROM: 'accounts@dev.mail.ovelle.org' }
  const tick = { cron: '*/5 * * * *', scheduledTime: now, noRetry() {} }
  expect(recognitionEmailRuntime(disabled, 'production')).toBeUndefined()
  expect(recognitionEmailRuntime(development, 'production')).toBeUndefined()
  const send = recognitionEmailRuntime({ ...env, VOLUNTEER_EMAIL_ENABLED: 'false' }, 'production')!
  let time = Date.now() + 60_000
  const drain = () => runRecognitionDelivery(f.db, send, () => time)

  await decision(first, 599, 'original')
  expect((await profile(sameOrganizationAdmin)).status).toBe(404)
  expect((await profile(otherOwner)).status).toBe(404)
  expect((await profile(owner, 'ay')).status).toBe(404)
  expect((await request(profilePath.replace('/native', ''), volunteer)).status).toBe(404)
  expect((await request(preferencePath, volunteer, { enabled: true, email: 'other@example.test' })).status).toBe(400)
  expect((await request(preferencePath, volunteer, { enabled: true }, false)).status).toBe(403)
  expect(await (await request('/api/v1/volunteer/email-preferences', volunteer, { enabled: true })).json())
    .toMatchObject({ enabled: true })
  expect(await (await request(preferencePath, volunteer)).json()).toEqual({ available: true, enabled: false })
  expect((await queue(10)).status).toBe(409)
  expect(await (await request(preferencePath, volunteer, { enabled: true })).json()).toEqual({ available: true, enabled: true })
  expect(await (await profile()).json()).toMatchObject({ approvedMinutes: 599, optedIn: true })
  expect((await queue(10)).status).toBe(409)
  expect((await queue(11)).status).toBe(400)

  await decision(first, 600, 'threshold', 'adjust')
  expect(await (await request(preferencePath, volunteer, { enabled: false })).json()).toEqual({ available: true, enabled: false })
  expect((await queue(10)).status).toBe(409)
  expect(await (await request(preferencePath, volunteer, { enabled: true })).json()).toEqual({ available: true, enabled: true })
  await f.execute("UPDATE accounts SET disabled_at=? WHERE id='b'", now).run()
  expect((await queue(10)).status).toBe(409)
  await f.execute("UPDATE accounts SET disabled_at=NULL WHERE id='b'").run()
  expect((await request(preferencePath, volunteer)).status).toBe(401)
  volunteer = await issueSession(f.ctx, { accountId: 'b', method: 'password' }, 'browser')
  const queued = await Promise.all([queue(10), queue(10)])
  expect(queued.map(response => response.status)).toEqual([200, 200])
  expect(await (await profile()).json()).toMatchObject({ approvedMinutes: 600, milestones: [
    { hours: 10, state: 'queued' }, { hours: 25, state: null }, { hours: 50, state: null },
  ] })
  await productionWorker.scheduled(tick, disabled)
  expect(sent).toHaveLength(0)
  await Promise.all([drain(), drain()])
  expect(sent).toHaveLength(1)
  expect(await f.execute('SELECT state FROM volunteer_recognition_outbox WHERE milestone_hours=10').first('state')).toBe('retry')
  time += 60_000
  result = 'accept'
  await f.execute('UPDATE volunteer_recognition_outbox SET next_attempt_at=? WHERE milestone_hours=10', now).run()
  await Promise.all([developmentWorker.scheduled(tick, development), developmentWorker.scheduled(tick, development)])
  expect(sent).toHaveLength(2)
  expect(sent[1]).toMatchObject({ from: { email: 'accounts@dev.mail.ovelle.org' }, to: { email: 'b@example.test' },
    subject: 'Thank you for volunteering', text: expect.stringMatching(/10 approved service hours[\s\S]*https:\/\/dev\.ovelle\.org\/volunteer$/) })
  expect(JSON.stringify(sent)).not.toMatch(/Private coordinator|fixture shift|c@example.test/)
  await decision(first, 599, 'corrected', 'adjust')
  await decision(first, 600, 'restored', 'adjust')
  expect((await queue(10)).status).toBe(200)
  await drain()
  expect(sent).toHaveLength(2)

  const second = await seedShift(3, 'approved')
  const third = await seedShift(4, 'approved')
  await decision(second, 550, 'approved')
  await decision(third, 350, 'approved')
  expect((await queue(25)).status).toBe(200)
  await decision(third, 349, 'corrected', 'adjust')
  await drain()
  expect(sent).toHaveLength(2)
  expect(await f.execute('SELECT state FROM volunteer_recognition_outbox WHERE milestone_hours=25').first('state')).toBe('skipped')

  const fourth = await seedShift(5, 'approved')
  const fifth = await seedShift(6, 'approved')
  const sixth = await seedShift(7, 'approved')
  await decision(fourth, 700, 'approved')
  await decision(fifth, 700, 'approved')
  await decision(sixth, 101, 'approved')
  expect((await queue(50)).status).toBe(200)
  result = 'ambiguous'
  await drain()
  time += 10 * 60_000
  await drain()
  expect(sent).toHaveLength(3)
  const receipts = await f.execute('SELECT milestone_hours,state,attempts FROM volunteer_recognition_outbox ORDER BY milestone_hours').all()
  expect(receipts.results).toEqual([
    { milestone_hours: 10, state: 'accepted', attempts: 2 },
    { milestone_hours: 25, state: 'skipped', attempts: 1 },
    { milestone_hours: 50, state: 'unknown', attempts: 1 },
  ])
  expect(await (await request(preferencePath, volunteer, { enabled: false })).json()).toEqual({ available: true, enabled: false })
  expect(await (await request('/api/v1/volunteer/email-preferences', volunteer)).json()).toMatchObject({ enabled: true })
  await f.execute('UPDATE sessions SET revoked_at=? WHERE id=?', now, owner.principal.sessionId).run()
  expect((await queue(10)).status).toBe(401)
  await expect(f.execute("DELETE FROM volunteer_recognition_outbox WHERE milestone_hours=10").run()).rejects.toThrow('recognition receipt cannot be deleted')
})
