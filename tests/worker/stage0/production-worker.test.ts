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

it('starts production Square only when configured and requested by an organization owner', async () => {
  const f=await databaseFixture(),env=environment(f.db);f.ctx.clock.now=Date.now
  const owner=await issueSession(f.ctx,{accountId:'a',method:'passkey'},'desktop')
  const edge={edge:true,ip:'192.0.2.9',authorization:`Bearer ${owner.token}`}
  const root='/api/v1/native/organizations/org-a/giving/connections/square'
  const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(8))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
  const configured={...env,GIVING_SQUARE_ENABLED:'true',GIVING_SQUARE_CLIENT_ID:'sq0idp-fixture',GIVING_SQUARE_CLIENT_SECRET:'sq0csp-fixture',GIVING_SQUARE_VAULT_KEY:key,GIVING_SQUARE_KEY_VERSION:'v1'}
  expect((await worker.fetch(request(root+'/status',edge),env)).status).toBe(404)
  expect((await worker.fetch(request(root+'/status',edge),{...configured,GIVING_SQUARE_CLIENT_ID:'sandbox-fixture'})).status).toBe(503)
  expect((await worker.fetch(request(root+'/status',{edge:true,ip:edge.ip}),configured)).status).toBe(401)
  expect(await (await worker.fetch(request(root+'/status',edge),configured)).json()).toEqual({authorization:'not_authorized'})
  const start=new Request(origin+root+'/start',{method:'POST',headers:{'CF-Connecting-IP':edge.ip,Authorization:edge.authorization,'Content-Type':'application/json'},body:'{}'})
  Object.defineProperty(start,'cf',{value:{colo:'TST'}})
  const response=await worker.fetch(start as Parameters<typeof worker.fetch>[0],configured)
  expect(response.status).toBe(200)
  const url=new URL((await response.json() as {url:string}).url)
  expect(url.origin).toBe('https://connect.squareup.com')
  expect(url.searchParams.get('redirect_uri')).toBe(origin+'/api/v1/giving/connections/square/callback')
  expect(url.searchParams.get('scope')).toBe('MERCHANT_PROFILE_READ PAYMENTS_READ')
  expect(url.searchParams.get('session')).toBe('false')
})

it('enables Stripe only with complete sandbox production configuration', async () => {
  const f=await databaseFixture(),env=environment(f.db);f.ctx.clock.now=Date.now
  const owner=await issueSession(f.ctx,{accountId:'a',method:'passkey'},'desktop')
  const edge={edge:true,ip:'192.0.2.9',authorization:`Bearer ${owner.token}`}
  const path='/api/v1/native/organizations/org-a/giving/connections/stripe/status'
  const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(8))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
  const sandbox={...env,GIVING_STRIPE_ENABLED:'true',GIVING_STRIPE_CLIENT_ID:'ca_fixture',GIVING_STRIPE_DEVELOPER_KEY:'rk_test_fixture',GIVING_STRIPE_INSTALL_LINK:'https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_fixture',GIVING_STRIPE_VAULT_KEY:key,GIVING_STRIPE_KEY_VERSION:'v1'}
  expect((await worker.fetch(request(path,edge),env)).status).toBe(404)
  expect((await worker.fetch(request(path,edge),{...sandbox,GIVING_STRIPE_DEVELOPER_KEY:'rk_live_fixture'})).status).toBe(503)
  expect((await worker.fetch(request(path,{edge:true,ip:'192.0.2.9'}),sandbox)).status).toBe(401)
  const result=await worker.fetch(request(path,edge),sandbox)
  expect(result.status).toBe(200)
  expect(await result.json()).toEqual({authorization:'not_authorized'})
  const start=new Request(`${origin}/api/v1/native/organizations/org-a/giving/connections/stripe/start`,{method:'POST',headers:{'CF-Connecting-IP':'192.0.2.9',Authorization:`Bearer ${owner.token}`,'Content-Type':'application/json'},body:'{}'})
  Object.defineProperty(start,'cf',{value:{colo:'TST'}})
  const started=await worker.fetch(start as Parameters<typeof worker.fetch>[0],sandbox)
  expect(started.status).toBe(200)
  const authorization=new URL((await started.json() as {url:string}).url)
  expect(authorization.origin).toBe('https://marketplace.stripe.com')
  expect(authorization.searchParams.get('redirect_uri')).toBe(`${origin}/api/v1/giving/connections/stripe/callback`)
  expect(authorization.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/)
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

it('registers a ready walk-in through hosted native transport and protects the readiness note', async () => {
  const f = await databaseFixture(), env = environment(f.db)
  f.ctx.clock.now = Date.now
  const coordinator = await issueSession(f.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  const now = Date.now()
  const note = 'Fictional restricted intake note'
  await f.db.batch([
    f.execute("INSERT INTO volunteer_people VALUES('walk-in','org-a','Walk-in volunteer',?)", now),
    f.execute("INSERT INTO volunteer_occurrences VALUES('walk-in-shift','org-a','a1','ax','Walk-in shift',?,?,2,'published')", now - 60_000, now + 60_000),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','walk-in-shift','role','Volunteer',2)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','walk-in-shift','role','walk-in','pending',NULL,NULL)"),
    f.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind,program_id,location_id) VALUES('read','md-a','org-a','program.read','program_location','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','assignment.manage','a1','ax')"),
  ])
  const root = '/api/v1/native/organizations/org-a'
  const scope = { programId: 'a1', locationId: 'ax' }
  const identity = { ...scope, occurrenceId: 'walk-in-shift', personId: 'walk-in', roleId: 'role' }
  const auth = { edge: true, ip: '192.0.2.9', authorization: `Bearer ${coordinator.token}` }
  const post = (path: string, input: object, key: string, options = auth) => {
    const base = request(path, options)
    const write = new Request(base, { method: 'POST', headers: {
      ...Object.fromEntries(base.headers), 'Content-Type': 'application/json', 'Idempotency-Key': key,
    }, body: JSON.stringify(input) })
    Object.defineProperty(write, 'cf', { value: base.cf })
    return worker.fetch(write as typeof base, env)
  }
  const checkIn = (input = identity) => post(root + '/volunteer-walk-ins', input, 'hosted-walk-in-0001')

  expect((await post('/api/v1/organizations/org-a/volunteer-walk-ins', identity, 'browser-walk-in-0001')).status).toBe(404)
  expect((await checkIn()).status).toBe(409)
  await f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','attendance.manage','a1','ax')").run()
  expect((await checkIn()).status).toBe(409)
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_assignments').first('total')).toBe(0)

  const owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const reviews = { ...auth, authorization: `Bearer ${owner.token}` }
  const decision = await post(root + '/volunteer-readiness/decision', { ...identity, state: 'ready', evidenceNote: note }, 'hosted-ready-0001', reviews)
  expect(decision.status).toBe(200)
  expect((await checkIn({ ...identity, locationId: 'ay' })).status).toBe(409)
  const created = await checkIn()
  expect(created.status).toBe(201)
  const attendance = await created.json() as { id: string; checkedInAt: number }
  expect(await (await checkIn()).json()).toEqual(attendance)
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_attendance').first('total')).toBe(1)
  expect(await f.execute('SELECT evidence_note FROM volunteer_readiness_decisions').first('evidence_note')).toBe(note)

  const roster = await worker.fetch(request(root + '/volunteer-occurrences/walk-in-shift/roster?programId=a1&locationId=ax', auth), env)
  expect(roster.status).toBe(200)
  const body = await roster.text()
  expect(JSON.parse(body)).toMatchObject({ volunteers: [{ assignmentId: attendance.id, presence: 'on_site', readiness: 'ready' }] })
  expect(body).not.toContain(note)
  await f.execute("UPDATE organization_memberships SET state='revoked',version=version+1 WHERE id='md-a'").run()
  expect((await checkIn()).status).toBe(404)
})

it('hands ownership to exactly one recently verified administrator through the hosted desktop boundary', async () => {
  const f = await databaseFixture(), env = environment(f.db)
  const baseTime = Date.now()
  f.ctx.clock.now = () => baseTime - 360_000
  const staleOwner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  f.ctx.clock.now = Date.now
  const owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const target = await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'desktop')
  const targetPassword = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'desktop')
  const coordinator = await issueSession(f.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  await f.db.batch([
    f.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('prior-staff-read','owner:org-a','org-a','staff.read','organization')"),
    f.execute("INSERT INTO passkey_users(account_id,user_handle) VALUES('c',?)", 'c'.repeat(43)),
    f.execute("INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at) VALUES('target-key','c','AA',0,'singleDevice',0,'[]','Fixture',?)", baseTime),
  ])
  const root = '/api/v1/native/organizations/org-a'
  const path = root + '/ownership-transfer'
  function send(token: string, route = path, body?: object, key = 'ownership-test-0001') {
    const base = request(route, { edge: true, ip: '192.0.2.9', authorization: `Bearer ${token}` })
    if (!body) return worker.fetch(base, env)
    const write = new Request(base, { method: 'POST', headers: {
      ...Object.fromEntries(base.headers), 'Content-Type': 'application/json', 'Idempotency-Key': key,
    }, body: JSON.stringify(body) })
    Object.defineProperty(write, 'cf', { value: base.cf })
    return worker.fetch(write as typeof base, env)
  }
  const selection = { expectedOwnerVersion: 1, expectedTargetVersion: 1, targetMembershipId: 'mc-a' }
  expect((await send(owner.token, '/api/v1/organizations/org-a/ownership-transfer')).status).toBe(404)
  expect((await send(coordinator.token, path, selection)).status).toBe(403)
  expect((await send(staleOwner.token, path, selection)).status).toBe(403)
  expect((await send(owner.token, path, { ...selection, expectedTargetVersion: 2 })).status).toBe(403)
  const first = await send(owner.token, path, selection)
  expect(first.status).toBe(201)
  const transfer = await first.json() as { id: string; version: number }
  expect(await (await send(owner.token, path, selection)).json()).toEqual(transfer)
  expect((await send(owner.token, path, selection, 'ownership-duplicate-0002')).status).toBe(409)
  expect(await (await send(owner.token)).json()).toMatchObject({
    organizationName: 'A', organizationVersion: 1, isOwner: true,
    pending: { id: transfer.id, direction: 'outgoing', recipientName: 'C', recipientEmail: 'c@example.test' },
  })
  const open = await send(target.token)
  expect(open.headers.get('Cache-Control')).toBe('no-store')
  const incoming = await open.text()
  expect(JSON.parse(incoming)).toMatchObject({ isOwner: false, pending: { id: transfer.id, direction: 'incoming', initiatorEmail: 'a@example.test' } })
  expect(incoming).not.toContain(owner.principal.sessionId)
  expect(await (await send(coordinator.token)).json()).toMatchObject({ pending: null })
  const accept = path + '/' + transfer.id + '/accept'
  expect((await send(coordinator.token, accept, { expectedVersion: 1 })).status).toBe(403)
  expect((await send(targetPassword.token, accept, { expectedVersion: 1 })).status).toBe(403)
  expect((await send(target.token, accept, { expectedVersion: 2 })).status).toBe(409)
  expect((await send(target.token, accept, { expectedVersion: 1 })).status).toBe(200)
  expect((await send(target.token, accept, { expectedVersion: 1 })).status).toBe(200)
  expect((await send(target.token, accept, { expectedVersion: 1 }, 'ownership-new-key-0002')).status).toBe(409)
  expect(await (await send(owner.token)).json()).toMatchObject({ organizationVersion: 2, isOwner: false, pending: null })
  expect(await (await send(target.token)).json()).toMatchObject({ organizationVersion: 2, isOwner: true, pending: null })
  expect((await send(owner.token, root + '/memberships')).status).toBe(200)
  expect((await send(target.token, root + '/memberships')).status).toBe(200)
  expect((await send(owner.token, path, { ...selection, expectedOwnerVersion: 2 }, 'former-owner-0002')).status).toBe(403)
  expect(await f.execute("SELECT owner_account_id AS owner FROM organizations WHERE id='org-a'").first('owner')).toBe('c')
  expect(await f.execute("SELECT preset||':'||state AS access FROM organization_memberships WHERE id='owner:org-a'").first('access')).toBe('admin:active')
  const audit = await f.execute("SELECT action,actor_account_id AS actor,resource_id AS resource FROM audit_events WHERE action IN ('ownership.request','ownership.accept') ORDER BY action").all()
  expect(audit.results).toEqual([
    { action: 'ownership.accept', actor: 'c', resource: transfer.id },
    { action: 'ownership.request', actor: 'a', resource: transfer.id },
  ])
})

it('routes volunteer availability through the fixed production account and native boundaries', async () => {
  const f = await databaseFixture(), env = environment(f.db), edge = { edge: true, ip: '192.0.2.9' }
  const portal = '/api/v1/volunteer/availability'
  const advice = '/organizations/org-a/volunteer-occurrences/fixture/availability?programId=a1&locationId=ax&personId=sample'
  expect((await worker.fetch(request(portal, edge), env)).status).toBe(401)
  expect((await worker.fetch(request('/api/v1/native' + advice, edge), env)).status).toBe(401)
  expect((await worker.fetch(request('/api/v1' + advice, edge), env)).status).toBe(404)
})

it('serves revocable calendar capabilities through the production Worker', async () => {
  const f = await databaseFixture(), env = environment(f.db), edge = { edge: true, ip: '192.0.2.9' }
  f.ctx.clock.now = Date.now
  const session = await issueSession(f.ctx, { accountId: 'b', method: 'password' }, 'browser')
  const path = '/api/v1/volunteer/calendar-subscription'
  const change = (enabled: boolean) => {
    const base = request(path, edge)
    const write = new Request(base, { method: 'POST', headers: {
      ...Object.fromEntries(base.headers),
      'Content-Type': 'application/json',
      'Cookie': `__Host-ovelle_session=${session.token}`,
      'Origin': origin,
      'X-CSRF-Token': session.csrfToken!,
    }, body: JSON.stringify({ enabled }) })
    Object.defineProperty(write, 'cf', { value: base.cf })
    return worker.fetch(write as typeof base, env)
  }
  const issued = await change(true)
  expect(issued.status).toBe(200)
  const { url } = await issued.json() as { url: string }
  const subscribed = new URL(url)
  expect(subscribed.origin).toBe(origin)
  const fetched = await worker.fetch(request(subscribed.pathname, edge), env)
  expect(fetched.status).toBe(200)
  expect(fetched.headers.get('Cache-Control')).toBe('no-store')
  expect(await fetched.text()).toMatch(/^BEGIN:VCALENDAR\r\n[\s\S]*END:VCALENDAR\r\n$/)
  expect((await worker.fetch(request(subscribed.pathname, { ...edge, worker: true }), env)).status).toBe(503)
  expect((await change(false)).status).toBe(200)
  expect((await worker.fetch(request(subscribed.pathname, edge), env)).status).toBe(404)
})
