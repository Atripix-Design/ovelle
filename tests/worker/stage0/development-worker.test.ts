import { expect, it } from 'vitest'
import type { D1Database, SendEmail } from '@cloudflare/workers-types'
import worker from '../../../src/cloudflare/worker-development'
import publicWorker from '../../../src/cloudflare/worker'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'

const origin = 'https://dev.ovelle.org'
const validKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', '')
function request(path: string, options: { origin?: string; ip?: string; edge?: boolean; worker?: boolean; method?: string; authorization?: string; body?: unknown; key?: string } = {}) {
  const headers = new Headers()
  if (options.ip !== undefined) headers.set('CF-Connecting-IP', options.ip)
  if (options.worker) headers.set('CF-Worker', 'example.test')
  if (options.authorization) headers.set('Authorization', options.authorization)
  if (options.key) headers.set('Idempotency-Key', options.key)
  if (options.body !== undefined) headers.set('Content-Type', 'application/json')
  const value = new Request((options.origin ?? origin) + path, { method: options.method ?? 'GET', headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }) })
  if (options.edge) Object.defineProperty(value, 'cf', { value: { colo: 'TST' } })
  return value as Parameters<typeof worker.fetch>[0]
}
function environment(db: D1Database) {
  return { APP_ENV: 'development', DB: db, AUTH_EMAIL: { send: async () => ({ messageId: 'fixture' }) } as unknown as SendEmail,
    AUTH_ORIGIN: origin, AUTH_RP_ID: 'dev.ovelle.org', AUTH_EMAIL_FROM: 'accounts@dev.mail.ovelle.org', TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret', AUTH_ADMISSION_KEY: validKey,
    ASSETS: { fetch: async () => new Response('asset') }, STORAGE: {}, R2_ACCOUNT_ID: 'fixture', R2_BUCKET_NAME: 'fixture', R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '' }
}

it('keeps calendar routes dark until hosted configuration is complete and preserves ordinary login', async () => {
  const f = await databaseFixture()
  f.ctx.clock.now = Date.now
  const owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await f.execute(`INSERT INTO identity_connections(id,protocol,provider,issuer,client_id,created_at)
    VALUES('google','oidc','google','https://accounts.google.com','fixture-client',1)`).run()
  const env = environment(f.db)
  const configured = { ...env, CALENDAR_ORGANIZER_ENABLED: 'true', CALENDAR_ORGANIZER_ORGANIZATIONS: 'org-a',
    CALENDAR_ORGANIZER_PROVIDERS: 'google', CALENDAR_ORGANIZER_VAULT_KEY: 'C' + 'A'.repeat(42), CALENDAR_ORGANIZER_VAULT_KEY_VERSION: 'key-1',
    AUTH_GOOGLE_CONNECTION_ID: 'google', AUTH_GOOGLE_CONNECTION_VERSION: '1', AUTH_GOOGLE_CLIENT_ID: 'fixture-client', AUTH_GOOGLE_CLIENT_SECRET: 'fixture-secret' }
  const startPath = '/api/v1/organizations/org-a/calendar-organizer/google/start'
  function start(path = startPath, edge = true) {
    const value = request(path, { method: 'POST', body: {}, ip: '192.0.2.9', edge })
    value.headers.set('Cookie', `__Host-ovelle_session=${owner.token}`)
    value.headers.set('Origin', origin)
    value.headers.set('X-CSRF-Token', owner.csrfToken!)
    return value
  }
  for (const disabled of [env, { ...configured, CALENDAR_ORGANIZER_ORGANIZATIONS: '' },
    { ...configured, CALENDAR_ORGANIZER_VAULT_KEY: validKey }, { ...configured, CALENDAR_ORGANIZER_PROVIDERS: 'google,microsoft' }]) {
    expect((await worker.fetch(start(), disabled)).status).toBe(404)
  }
  expect((await worker.fetch(start(startPath, false), configured)).status).toBe(503)
  expect((await worker.fetch(start(startPath.replace('org-a', 'org-b')), configured)).status).toBe(404)
  expect((await worker.fetch(start(startPath.replace('/api/v1/', '/api/v1/native/')), configured)).status).toBe(404)
  const started = await worker.fetch(start(), configured)
  expect(started.status).toBe(200)
  expect(started.headers.get('Set-Cookie')).toContain('__Host-ovelle_calendar_organizer_binding=')
  const result = await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' }), configured)
  expect(result.status).toBe(200)
  expect(result.headers.get('Set-Cookie')).toContain('__Host-ovelle_prelogin=')
  expect(result.headers.get('Set-Cookie')).not.toContain('calendar_organizer')
})
it('keeps hosted identity and event drafts outside the public Worker and its database', async () => {
  const env = { APP_ENV: 'production' } as Parameters<typeof publicWorker.fetch>[1]
  for (const path of ['/api/v1/auth/prelogin', '/api/v1/native/organizations/example/event-drafts']) {
    expect((await publicWorker.fetch(request(path, { origin: 'https://ovelle.org' }), env)).status).toBe(404)
  }
})

it('admits an owner ending a scheduled commitment through the development Worker',async()=>{
  const f=await databaseFixture(),env=environment(f.db);f.ctx.clock.now=Date.now
  const owner=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop'),common={edge:true,ip:'192.0.2.9',authorization:`Bearer ${owner.token}`}
  const path='/api/v1/native/organizations/org-a/giving'
  const created=await worker.fetch(request(path,{...common,method:'POST',key:'giving-create-schedule',body:{supporter:'Donor',fund:'Pantry',amountCents:1500,date:'2026-12-01',status:'scheduled',intervalCount:1,intervalUnit:'month'}}),env)
  expect(created.status).toBe(201)
  const {id}=await created.json() as {id:string}
  const ended=await worker.fetch(request(`${path}/${id}/end`,{...common,method:'POST',key:'giving-end-schedule-01',body:{}}),env)
  expect(ended.status).toBe(200);expect(await ended.json()).toEqual({ended:true})
  const list=await worker.fetch(request(path,common),env)
  expect(await list.json()).toMatchObject({records:[{id,status:'scheduled',scheduleEndedAt:expect.any(Number)}]})
})

it('admits only reviewed development routes through direct Cloudflare edge metadata', async () => {
  const f = await databaseFixture(), env = environment(f.db)
  const allowed = await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' }), env)
  expect(allowed.status).toBe(200); expect(await allowed.json()).toMatchObject({ siteKey: 'fixture-site' })
  expect(allowed.headers.get('Cache-Control')).toBe('no-store')
  for (const input of [{ edge: false, ip: '192.0.2.9' }, { edge: true }, { edge: true, ip: '192.0.2.9', worker: true }, { edge: true, ip: 'bad,192.0.2.9' }]) {
    const denied = await worker.fetch(request('/api/v1/auth/prelogin', input), env)
    expect(denied.status).toBe(503); expect(denied.headers.get('Cache-Control')).toBe('no-store')
  }
  expect((await worker.fetch(request('/api/v1/auth/saml/start', { edge: true, ip: '192.0.2.9' }), env)).status).toBe(405)
  expect((await worker.fetch(request('/api/v1/auth/saml/link', { edge: true, ip: '192.0.2.9' }), env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/auth/recovery/consume', { edge: true, ip: '192.0.2.9' }), env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/organizations', { edge: true, ip: '192.0.2.9' }), env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/native/me', { edge: true, ip: '192.0.2.9' }), env)).status).toBe(401)
  for (const path of [
    '/api/v1/native/organizations/example/volunteer-recruitment/shift/decision',
    '/api/v1/native/organizations/example/volunteer-groups/shift/group/release-decision',
    '/api/v1/native/organizations/example/volunteer-groups/shift/group/increase-decision',
    '/api/v1/volunteer/group-bookings/group/increase-request',
    '/api/v1/native/organizations/example/volunteer-groups/shift/group/move-decision',
    '/api/v1/volunteer/group-bookings/group/move-request',
  ]) {
    expect((await worker.fetch(request(path, { method: 'POST', edge: true, ip: '192.0.2.9' }), env)).status).toBe(401)
    expect((await worker.fetch(request(path, { method: 'POST', ip: '192.0.2.9' }), env)).status).toBe(503)
  }

  expect((await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9', origin: 'https://ovelle.org' }), env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' }), { ...env, APP_ENV: 'production' })).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' }), { ...env, AUTH_EMAIL: undefined })).status).toBe(503)
})

it('routes an authenticated desktop organization and schedule through the real development composition', async () => {
  const f = await databaseFixture(), env = environment(f.db)
  f.ctx.clock.now = Date.now
  const session = await issueSession(f.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  const common = { edge: true, ip: '192.0.2.9', authorization: `Bearer ${session.token}` }
  const created = await worker.fetch(request('/api/v1/native/organizations', { ...common, method: 'POST', key: 'fixture-org-key-0001', body: { name: 'Fixture new org', contactEmail: 'org@example.test', timeZone: 'America/New_York', firstProgram: 'Program', firstLocation: 'Site' } }), env)
  expect(created.status).toBe(201)
  const organization = await created.json() as { id: string }
  const programs = await (await worker.fetch(request(`/api/v1/native/organizations/${organization.id}/programs`, common), env)).json() as { programs: { id: string }[] }
  const locations = await (await worker.fetch(request(`/api/v1/native/organizations/${organization.id}/locations?programId=${programs.programs[0].id}`, common), env)).json() as { locations: { id: string }[] }
  const shift = await worker.fetch(request(`/api/v1/native/organizations/${organization.id}/volunteer-schedule`, { ...common, method: 'POST', key: 'fixture-shift-key-01', body: { programId: programs.programs[0].id, locationId: locations.locations[0].id, title: 'Fixture shift', startsAt: 1, endsAt: 60001, capacity: 1 } }), env)
  expect(shift.status).toBe(201)
  const occurrence = await shift.json() as { id: string }
  const orgPath = `/api/v1/native/organizations/${organization.id}`
  const scope = { programId: programs.programs[0].id, locationId: locations.locations[0].id }
  const query = new URLSearchParams(scope).toString()
  const patch = (path: string, key: string, body: unknown) => worker.fetch(request(orgPath + path, { ...common, method: 'PATCH', key, body }), env)
  const get = (path: string) => worker.fetch(request(orgPath + path, common), env)
  expect((await get('')).status).toBe(200)
  expect((await get(`/event-drafts?${query}`)).status).toBe(200)
  expect((await patch(`/programs/${scope.programId}`, 'fixture-program-edit', { name: 'Edited program', expectedVersion: 1 })).status).toBe(200)
  expect((await patch(`/locations/${scope.locationId}`, 'fixture-location-edit', { name: 'Edited site', expectedVersion: 1 })).status).toBe(200)
  const shiftPath = `/volunteer-occurrences/${occurrence.id}`
  expect((await patch(shiftPath, 'fixture-shift-edit', { ...scope, title: 'Edited shift', startsAt: 1, endsAt: 60001, capacity: 2,
    expectedTitle: 'Fixture shift', expectedStartsAt: 1, expectedEndsAt: 60001, expectedCapacity: 1 })).status).toBe(200)
  expect(await (await get(shiftPath + '?' + query)).json()).toMatchObject({ occurrence: { title: 'Edited shift', capacity: 2 } })
  const personResponse = await worker.fetch(request(orgPath + '/volunteers', { ...common, method: 'POST', key: 'fixture-person-create', body: { ...scope, displayName: 'Fixture person' } }), env)
  expect(personResponse.status).toBe(201)
  const person = await personResponse.json() as { id: string }
  const personPath = `/volunteers/${person.id}`
  expect((await patch(personPath, 'fixture-person-edit', { ...scope, displayName: 'Edited person', expectedName: 'Fixture person' })).status).toBe(200)
  expect(await (await get(personPath + '?' + query)).json()).toMatchObject({ displayName: 'Edited person', editable: true })
  expect((await worker.fetch(request('/api/v1/native/organizations', { ...common, method: 'POST', key: 'fixture-org-key-0002', body: { name: 'Second', contactEmail: 'org@example.test', timeZone: 'UTC', firstProgram: 'Program', firstLocation: 'Site' } }), env)).status).toBe(409)
})

it('keeps password disabled when configuration is absent or invalid', async () => {
  const f = await databaseFixture(), base = environment(f.db)
  const req = () => request('/api/v1/auth/prelogin', { edge: true, ip: '192.0.2.9' })
  expect(await (await worker.fetch(req(), base)).json()).not.toHaveProperty('passwordEnabled')
  const configured = { ...base, AUTH_PASSWORD_ENABLED: 'true', AUTH_OPAQUE_SETUP_ID: 'fixture', AUTH_OPAQUE_SETUP: 'S'.repeat(171),
    AUTH_OPAQUE_TICKET_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replaceAll('=', '') }
  expect(await (await worker.fetch(req(), { ...configured, AUTH_OPAQUE_TICKET_KEY: 'invalid' })).json()).not.toHaveProperty('passwordEnabled')
  expect((await worker.fetch(request('/api/v1/auth/password/login/start', { edge: true, ip: '192.0.2.9', method: 'POST' }), base)).status).toBe(404)
})

it('limits Square configuration failures to Square and composes a registered sandbox start',async()=>{
  const f=await databaseFixture(), base=environment(f.db);f.ctx.clock.now=Date.now
  const owner=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop')
  const common={edge:true,ip:'192.0.2.9',authorization:`Bearer ${owner.token}`}
  const path='/api/v1/native/organizations/org-a/giving/connections/square'
  expect((await worker.fetch(request(path+'/status',common),base)).status).toBe(404)
  const broken={...base,GIVING_SQUARE_ENABLED:'true'}
  expect((await worker.fetch(request(path+'/status',common),broken)).status).toBe(503)
  expect((await worker.fetch(request('/api/v1/auth/prelogin',{edge:true,ip:'192.0.2.9'}),broken)).status).toBe(200)
  const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
  const configured={...base,GIVING_SQUARE_ENABLED:'true',GIVING_SQUARE_CLIENT_ID:'sandbox-fixture',GIVING_SQUARE_CLIENT_SECRET:'secret',GIVING_SQUARE_KEY_VERSION:'v1',GIVING_SQUARE_VAULT_KEY:key}
  expect(await (await worker.fetch(request(path+'/status',common),configured)).json()).toEqual({authorization:'not_authorized'})
  const started=await worker.fetch(request(path+'/start',{...common,method:'POST',body:{}}),configured)
  expect(started.status).toBe(200)
  const authorization=new URL((await started.json() as {url:string}).url)
  expect(authorization.origin).toBe('https://connect.squareupsandbox.com')
  expect(authorization.searchParams.get('redirect_uri')).toBe(origin+'/api/v1/giving/connections/square/callback')
})

it('keeps Stripe unavailable until trusted test configuration is complete',async()=>{
  const f=await databaseFixture(),base=environment(f.db);f.ctx.clock.now=Date.now
  const owner=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop'),common={edge:true,ip:'192.0.2.9',authorization:`Bearer ${owner.token}`}
  const path='/api/v1/native/organizations/org-a/giving/connections/stripe'
  expect((await worker.fetch(request(path+'/status',common),base)).status).toBe(404)
  const broken={...base,GIVING_STRIPE_ENABLED:'true'}
  expect((await worker.fetch(request(path+'/status',common),broken)).status).toBe(503)
  expect((await worker.fetch(request('/api/v1/auth/prelogin',{edge:true,ip:'192.0.2.9'}),broken)).status).toBe(200)
  const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(8))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
  const configured={...base,GIVING_STRIPE_ENABLED:'true',GIVING_STRIPE_CLIENT_ID:'ca_fixture',GIVING_STRIPE_DEVELOPER_KEY:'rk_test_fixture',GIVING_STRIPE_INSTALL_LINK:'https://marketplace.stripe.com/oauth/v2/authorize?client_id=ca_fixture',GIVING_STRIPE_VAULT_KEY:key,GIVING_STRIPE_KEY_VERSION:'v1'}
  expect(await (await worker.fetch(request(path+'/status',common),configured)).json()).toEqual({authorization:'not_authorized'})
  const started=await worker.fetch(request(path+'/start',{...common,method:'POST',body:{}}),configured)
  expect(started.status).toBe(200)
  expect(new URL((await started.json() as {url:string}).url).origin).toBe('https://marketplace.stripe.com')
})

it('keeps JustGiving unavailable until trusted staging configuration is complete',async()=>{
  const f=await databaseFixture(),base=environment(f.db);f.ctx.clock.now=Date.now
  const owner=await issueSession(f.ctx,{accountId:'a',method:'password'},'desktop'),common={edge:true,ip:'192.0.2.9',authorization:`Bearer ${owner.token}`}
  const path='/api/v1/native/organizations/org-a/giving/connections/justgiving'
  expect((await worker.fetch(request(path+'/status',common),base)).status).toBe(404)
  const broken={...base,GIVING_JUSTGIVING_ENABLED:'true'}
  expect((await worker.fetch(request(path+'/status',common),broken)).status).toBe(503)
  expect((await worker.fetch(request('/api/v1/auth/prelogin',{edge:true,ip:'192.0.2.9'}),broken)).status).toBe(200)
  const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(9))).replaceAll('=','').replaceAll('+','-').replaceAll('/','_')
  const configured={...base,GIVING_JUSTGIVING_ENABLED:'true',GIVING_JUSTGIVING_CLIENT_ID:'fixture-app',GIVING_JUSTGIVING_CLIENT_SECRET:'secret',GIVING_JUSTGIVING_SUBSCRIPTION_KEY:'subscription',GIVING_JUSTGIVING_VAULT_KEY:key,GIVING_JUSTGIVING_KEY_VERSION:'v1'}
  expect(await (await worker.fetch(request(path+'/status',common),configured)).json()).toEqual({authorization:'not_authorized'})
  const started=await worker.fetch(request(path+'/start',{...common,method:'POST',body:{}}),configured)
  expect(started.status).toBe(200)
  expect(new URL((await started.json() as {url:string}).url).origin).toBe('https://app.blackbaud.com')
})

it('routes staff invitations, memberships and ownership handoff through development native authority', async () => {
  const f=await databaseFixture(),env=environment(f.db)
  f.ctx.clock.now=Date.now
  const owner=await issueSession(f.ctx,{accountId:'a',method:'passkey'},'desktop')
  const common={edge:true,ip:'192.0.2.9',authorization:`Bearer ${owner.token}`}
  const root='/api/v1/native/organizations/org-a'
  const members=await worker.fetch(request(`${root}/memberships`,common),env)
  expect(members.status).toBe(200)
  const directory=await members.json() as {memberships:{email:string;isOwner:boolean}[]}
  expect(directory.memberships[0]).toMatchObject({email:'a@example.test',isOwner:true})
  const invitation=await worker.fetch(request(`${root}/invitations`,{...common,method:'POST',key:'fixture-staff-invite-01',body:{email:'new@example.test',preset:'coordinator',grants:[{action:'program.read',scope:{kind:'program_location',programId:'a1',locationId:'ax'}}],volunteerGrants:[{action:'hours.review',programId:'a1',locationId:'ax'}]}}),env)
  expect(invitation.status).toBe(201)
  expect(await invitation.json()).toMatchObject({state:'pending',email:'new@example.test'})
  const ownership = await worker.fetch(request(`${root}/ownership-transfer`,common),env)
  expect(ownership.status).toBe(200)
  expect(await ownership.json()).toMatchObject({isOwner:true,pending:null})
  const anonymous = {edge:true,ip:'192.0.2.9'}
  expect((await worker.fetch(request(`${root}/ownership-transfer`,anonymous),env)).status).toBe(401)
  expect((await worker.fetch(request('/api/v1/organizations/org-a/ownership-transfer',common),env)).status).toBe(404)
  expect((await worker.fetch(request('/api/v1/organizations/org-a/invitations',anonymous),env)).status).toBe(404)
})
