import { beforeEach, expect, it } from 'vitest'
import { calculatePKCECodeChallenge, type CustomFetch } from 'openid-client'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { calendarOrganizerRuntime } from '../../../src/cloudflare/stage0/volunteer/calendar-organizer-runtime'
import { acceptPortalInvite, createPortalInvite } from '../../../src/cloudflare/stage0/volunteer/portal'
import { databaseFixture } from './database'
import { oidcProviderFixture } from './oidc-protocol-fixture'

const origin = 'https://dev.ovelle.org'
const organizerPath = '/api/v1/organizations/org-a/calendar-organizer'
const googlePath = organizerPath + '/google'
const callbackPath = '/api/v1/volunteer/calendar-organizer/oauth/google/callback'
const volunteerPath = '/api/v1/volunteer/organizations/org-a/calendar-invitation-consent'
const primary = { id: 'calendar-owner@example.test', summary: 'Organizer calendar', accessRole: 'owner', primary: true }
const key = (byte: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(byte))).replaceAll('=', '')
const bindings = { APP_ENV: 'development', AUTH_ORIGIN: origin, AUTH_RP_ID: 'dev.ovelle.org', AUTH_EMAIL_FROM: 'fixture@dev.mail.ovelle.org',
  TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret', AUTH_ADMISSION_KEY: key(29),
  AUTH_GOOGLE_CONNECTION_ID: 'google', AUTH_GOOGLE_CONNECTION_VERSION: '1', AUTH_GOOGLE_CLIENT_ID: 'fixture-client', AUTH_GOOGLE_CLIENT_SECRET: 'fixture-client-secret',
  CALENDAR_ORGANIZER_ENABLED: 'true', CALENDAR_ORGANIZER_ORGANIZATIONS: 'org-a', CALENDAR_ORGANIZER_PROVIDERS: 'google',
  CALENDAR_ORGANIZER_VAULT_KEY: key(12), CALENDAR_ORGANIZER_VAULT_KEY_VERSION: 'key-1' }
let f: Awaited<ReturnType<typeof databaseFixture>>
let owner: IssuedSession

beforeEach(async () => {
  f = await databaseFixture()
  owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await f.execute(`INSERT INTO identity_connections(id,protocol,provider,issuer,client_id,created_at)
    VALUES('google','oidc','google','https://accounts.google.com','fixture-client',1)`).run()
  await f.execute(`INSERT INTO external_identities(id,account_id,connection_id,issuer,subject,created_at)
    VALUES('owner-provider','a','google','https://accounts.google.com','exact-subject',1)`).run()
})

function backend(options: { fetcher?: CustomFetch; organizations?: string; enabled?: boolean } = {}) {
  const configured = calendarOrganizerRuntime({ ...bindings, ...(options.organizations ? { CALENDAR_ORGANIZER_ORGANIZATIONS: options.organizations } : {}) })!
  return createStage0Backend(bindings, { db: f.db, clock: f.ctx.clock, ids: f.ctx.ids,
    email: { send: async () => { throw new Error('Unexpected email') } },
    calendarOrganizer: options.enabled === false ? undefined : { ...configured, providers: {
      google: { ...configured.providers.google!, fetcher: options.fetcher ?? (() => { throw new Error('Unexpected provider exchange') }),
        calendarFetch: async (target, init) => {
          const url = new URL(String(target))
          expect(init?.redirect).toBe('manual')
          expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer provider-access-secret')
          expect(url.origin).toBe('https://www.googleapis.com')
          return Response.json(url.pathname.endsWith('/primary') ? primary : { items: [primary] })
        },
      },
    } },
  })
}

type Backend = ReturnType<typeof backend>
function send(api: Backend, path: string, actor: IssuedSession | null = owner, body?: unknown, extra: HeadersInit = {}, cookies = '') {
  const headers = new Headers(actor ? { Cookie: `__Host-ovelle_session=${actor.token}${cookies ? '; ' + cookies : ''}` } : cookies ? { Cookie: cookies } : {})
  if (body !== undefined) {
    headers.set('Origin', origin)
    headers.set('Content-Type', 'application/json')
    if (actor?.csrfToken) headers.set('X-CSRF-Token', actor.csrfToken)
  }
  for (const [name, value] of new Headers(extra)) headers.set(name, value)
  return api.fetch(new Request(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), '192.0.2.9')
}

const empty = {}
function binding(response: Response, purpose: string) {
  return response.headers.getSetCookie().find(value => value.startsWith(`__Host-ovelle_calendar_organizer_${purpose}=`))!
}

it('runs dedicated setup in the browser and returns only private callback and organizer receipts', async () => {
  const base = backend()
  expect(await (await send(base, organizerPath + '/status')).json()).toEqual({ state: 'unconfigured', outstanding: false })
  const start = await send(base, googlePath + '/start', owner, empty)
  expect(start.status).toBe(200)
  expect(binding(start, 'binding')).toMatch(/^__Host-ovelle_calendar_organizer_binding=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=300$/)
  const authorization = new URL((await start.json() as { authorizationUrl: string }).authorizationUrl)
  expect(authorization.searchParams.get('redirect_uri')).toBe(origin + callbackPath)
  const fixture = await oidcProviderFixture('google', { now: f.ctx.clock.now, redirectUri: origin + callbackPath,
    validateGrant: async form => await calculatePKCECodeChallenge(form.get('code_verifier')!) === authorization.searchParams.get('code_challenge'),
  })
  fixture.state.claims.nonce = authorization.searchParams.get('nonce')!
  let tokenCalls = 0
  const api = backend({ fetcher: async (url, init) => {
    const response = await fixture.fetcher(url, init)
    if (!url.endsWith('/token')) return response
    tokenCalls++
    return Response.json({ ...await response.json() as object,
      scope: 'https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.owned' })
  } })
  const callback = callbackPath + '?' + new URLSearchParams({ code: 'fixture-code', state: authorization.searchParams.get('state')! })
  const bindingHeader = binding(start, 'binding').split(';')[0]
  const nav = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': 'cross-site' }
  expect((await send(api, callback, null, undefined, nav, '__Host-ovelle_oidc=' + bindingHeader.split('=')[1])).status).toBe(400)
  expect((await send(api, callback, null, undefined, { ...nav, 'Sec-Fetch-Mode': 'cors' }, bindingHeader)).status).toBe(400)
  expect((await send(backend({ organizations: 'org-b' }), callback, null, undefined, nav, bindingHeader)).status).toBe(400)
  expect(tokenCalls).toBe(0)
  // An allowlist removal consumed the original claim. Start another flow for
  // the ordinary browser completion.
  const restarted = await send(base, googlePath + '/start', owner, empty)
  const replacement = new URL((await restarted.json() as { authorizationUrl: string }).authorizationUrl)
  authorization.search = replacement.search
  fixture.state.claims.nonce = authorization.searchParams.get('nonce')!
  const finished = await send(api, callbackPath + '?' + new URLSearchParams({ code: 'fixture-code', state: authorization.searchParams.get('state')! }),
    null, undefined, nav, binding(restarted, 'binding').split(';')[0])
  expect(finished.status).toBe(200)
  expect(finished.headers.get('Cache-Control')).toBe('no-store')
  expect(finished.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(finished.headers.get('Content-Security-Policy')).toBe("default-src 'none'; frame-ancestors 'none'")
  expect(finished.headers.getSetCookie()).toHaveLength(2)
  const pending = binding(finished, 'pending')
  expect(pending).toContain('HttpOnly; Secure; SameSite=Strict')
  const receipt = await finished.text()
  expect(receipt).toContain('Calendar authorization saved')
  expect(receipt).toContain('href="/account/calendar?organization=org-a&amp;provider=google"')
  expect(receipt).not.toMatch(/fixture-code|provider-refresh-secret|provider-access-secret|fixture-client-secret/)
  const pendingHeader = pending.split(';')[0]
  expect((await send(api, googlePath + '/calendars', owner, empty, {}, pendingHeader)).status).toBe(200)
  const selected = await send(api, googlePath + '/select', owner, { calendarId: primary.id }, {}, pendingHeader)
  expect(await selected.json()).toMatchObject({ calendar: { id: primary.id }, state: 'inactive' })
  expect(binding(selected, 'pending')).toContain('Max-Age=0')
  expect((await send(api, googlePath + '/select', owner, { calendarId: primary.id }, {}, pendingHeader)).status).toBe(401)
  expect((await send(api, organizerPath + '/enable', owner, empty)).status).toBe(204)
  expect(await (await send(api, organizerPath + '/status')).json()).toEqual({ state: 'active', outstanding: false })
  expect((await send(api, organizerPath + '/drain', owner, empty)).status).toBe(204)
  expect(await (await send(api, organizerPath + '/status')).json()).toEqual({ state: 'drained', outstanding: false })
  expect(tokenCalls).toBe(1)
  expect((await send(api, '/api/v1/auth/oidc/google/callback?code=x&state=y', null, undefined, nav, bindingHeader)).headers.get('Location'))
    .toBe('/account/sign-in?result=failed')
})

it('discovers calendar settings only for the live owner, and keeps desktop transport read-only', async () => {
  const browserDirectory = '/api/v1/me/calendar-organizer'
  const desktopEntry = '/api/v1/native/organizations/org-a/calendar-settings'
  const api = backend()
  const weak = await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')
  const volunteer = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'browser')
  const native = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const nativeVolunteer = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'desktop')
  const headers = { Authorization: `Bearer ${native.token}` }
  expect((await send(backend({enabled:false}), browserDirectory)).status).toBe(404)
  expect((await send(api, browserDirectory, null)).status).toBe(401)
  expect(await (await send(api, browserDirectory, weak)).json()).toMatchObject({ organizations: [{ id: 'org-a' }], providers: ['google'], verified: false })
  expect(await (await send(api, browserDirectory, owner)).json()).toMatchObject({ organizations: [{ id: 'org-a' }], verified: true })
  expect(await (await send(api, browserDirectory, volunteer)).json()).toMatchObject({ organizations: [] })
  expect((await send(api, browserDirectory, null, undefined, headers)).status).toBe(401)
  expect((await send(api, desktopEntry)).status).toBe(401)
  expect((await send(api, desktopEntry.replace('/native',''))).status).toBe(404)
  expect(await (await send(api, desktopEntry, null, undefined, headers)).json()).toEqual({ available: true })
  expect((await send(api, desktopEntry, null, undefined, { Authorization: `Bearer ${nativeVolunteer.token}` })).status).toBe(404)
  expect((await send(backend({enabled:false}), desktopEntry, null, undefined, headers)).status).toBe(404)
  expect((await send(api, desktopEntry.replace('org-a','org-b'), null, undefined, headers)).status).toBe(404)
  expect((await send(api, organizerPath + '/status', null, undefined, headers)).status).toBe(401)
  f.advance(300_000)
  expect(await (await send(api, browserDirectory, owner)).json()).toMatchObject({ organizations: [{ id: 'org-a' }], verified: false })
})

it('denies wrong origin, CSRF, transport, runtime binding, owner freshness and body fields', async () => {
  const api = backend()
  const url = googlePath + '/start'
  expect((await send(backend({ enabled: false }), url, owner, empty)).status).toBe(404)
  expect((await send(api, url, owner, empty, { Origin: 'https://unexpected.example.test' })).status).toBe(403)
  expect((await send(api, url, owner, empty, { 'X-CSRF-Token': 'bad' })).status).toBe(403)
  expect((await send(api, url, owner, empty, { Authorization: 'Bearer fixture' })).status).toBe(401)
  expect((await send(api, url)).status).toBe(405)
  expect((await send(api, url, owner, { redirectUri: 'https://unexpected.example.test' })).status).toBe(400)
  expect((await send(api, url.replace('org-a', 'org-b'), owner, empty)).status).toBe(404)
  expect((await send(api, url.replace('google', 'microsoft'), owner, empty)).status).toBe(404)
  expect((await send(api, url.replace('/api/v1/', '/api/v1/native/'), owner, empty)).status).toBe(404)
  const weak = await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')
  expect((await send(api, url, weak, empty)).status).toBe(403)
  f.advance(300_000)
  expect((await send(api, url, owner, empty)).status).toBe(403)
  expect((await send(api, organizerPath + '/drain', owner, empty)).status).toBe(404)
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_calendar_oauth_transactions').first('n')).toBe(0)
})

it('reads and records consent only for the volunteer’s verified own placement, with CSRF on writes', async () => {
  const now = f.ctx.clock.now()
  const volunteer = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'browser')
  const foreign = await issueSession(f.ctx, { accountId: 'd', method: 'password' }, 'browser')
  const api = backend({ organizations: 'org-a,org-b' })
  expect((await send(backend({ enabled: false }), volunteerPath, volunteer)).status).toBe(404)
  expect((await send(api, volunteerPath, volunteer)).status).toBe(404)
  expect((await send(api, volunteerPath, volunteer, { enabled: true })).status).toBe(404)
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Fixture',?,?,1,'published')", now + 60_000, now + 120_000),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','helper','Fixture',1)"),
    f.execute("INSERT INTO volunteer_people VALUES('person','org-a','Fixture',?)", now),
    f.execute("INSERT INTO volunteer_people_scopes VALUES('org-a','person','a1','ax')"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','helper','person','ready','a',?)", now),
  ])
  const staff = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const { url } = await createPortalInvite({ ...f.ctx, principal: staff.principal, idempotencyKey: 'calendar-route-invite' }, 'org-a', {
    programId: 'a1', locationId: 'ax', occurrenceId: 'shift', roleId: 'helper', personId: 'person', email: 'c@example.test',
  })
  expect((await send(api, volunteerPath, volunteer)).status).toBe(404)
  await acceptPortalInvite({ ...f.ctx, principal: volunteer.principal, idempotencyKey: 'calendar-route-accept' }, new URL(url).hash.slice(1))
  const unset = await send(api, volunteerPath, volunteer)
  expect(unset.status).toBe(200)
  expect(unset.headers.get('Cache-Control')).toBe('no-store')
  expect(await unset.json()).toEqual({ enabled: false })
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_calendar_invitation_consents').first('n')).toBe(0)
  expect((await send(api, volunteerPath, volunteer, undefined, { Origin: 'https://unexpected.example.test' })).status).toBe(403)
  expect((await send(api, volunteerPath, volunteer, { enabled: true }, { 'X-CSRF-Token': '' })).status).toBe(403)
  expect((await send(api, volunteerPath, volunteer, { enabled: true, email: 'different@example.test' })).status).toBe(400)
  expect(await (await send(api, volunteerPath, volunteer, { enabled: true })).json()).toEqual({ enabled: true })
  expect(await (await send(api, volunteerPath, volunteer)).json()).toEqual({ enabled: true })
  for (const denied of [await send(api, volunteerPath, foreign), await send(api, volunteerPath.replace('org-a', 'org-b'), volunteer)]) {
    expect(denied.status).toBe(404)
    expect(await denied.json()).toEqual({ error: 'not_found' })
  }
  await f.execute("UPDATE volunteer_calendar_invitation_consents SET email='former@example.test' WHERE account_id='c'").run()
  expect(await (await send(api, volunteerPath, volunteer)).json()).toEqual({ enabled: false })
  expect(await (await send(api, volunteerPath, volunteer, { enabled: false })).json()).toEqual({ enabled: false })
  expect(await (await send(api, volunteerPath, volunteer)).json()).toEqual({ enabled: false })
  expect(await f.execute('SELECT account_id,email,enabled FROM volunteer_calendar_invitation_consents').first())
    .toEqual({ account_id: 'c', email: 'c@example.test', enabled: 0 })
  await f.execute("UPDATE accounts SET disabled_at=? WHERE id='c'", now).run()
  const disabled = await send(api, volunteerPath, volunteer)
  expect(disabled.status).toBe(401)
  expect(await disabled.json()).toEqual({ error: 'unauthenticated' })
})
