import { beforeEach, expect, it } from 'vitest'
import { calculatePKCECodeChallenge } from 'openid-client'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { acceptOwnershipTransfer, requestOwnershipTransfer } from '../../../src/cloudflare/stage0/staff/ownership'
import {
  beginCalendarOrganizerOAuth, completeCalendarOrganizerOAuth, listCalendarOrganizerChoices, revokeCalendarOrganizerPendingGrant, selectCalendarOrganizer,
} from '../../../src/cloudflare/stage0/volunteer/calendar-organizer-oauth'
import { setCalendarOrganizerEnabled } from '../../../src/cloudflare/stage0/volunteer/calendar-organizer'
import { databaseFixture } from './database'
import { consumerTenant, microsoftIssuer, oidcProviderFixture, tenant } from './oidc-protocol-fixture'

const organizationId = 'org-a'
const scopes = {
  google: 'openid https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.owned',
  microsoft: 'openid Calendars.ReadWrite',
}
const endpoints = {
  google: 'https://oauth2.googleapis.com/token',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
}
const vault = { keyVersion: 'test-key', keyMaterial: new Uint8Array(32).fill(3) }
const mailbox = 'calendar-owner@example.test'
let f: Awaited<ReturnType<typeof databaseFixture>>
let owner: IssuedSession

beforeEach(async () => {
  f = await databaseFixture()
  owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  for (const provider of ['google', 'microsoft'] as const) {
    const issuer = provider === 'google' ? 'https://accounts.google.com' : 'https://login.microsoftonline.com/{tenantid}/v2.0'
    await f.execute(`INSERT INTO identity_connections(id,protocol,provider,issuer,client_id,created_at)
      VALUES(?,'oidc',?,?,'fixture-client',?)`, provider, provider, issuer, f.ctx.clock.now()).run()
    await f.execute(`INSERT INTO external_identities(id,account_id,connection_id,issuer,subject,tenant_id,created_at)
      VALUES(?,'a',?,?,'exact-subject',?,?)`, `owner-${provider}`, provider,
    provider === 'google' ? issuer : microsoftIssuer(), provider === 'google' ? null : tenant, f.ctx.clock.now()).run()
  }
})

function catalogFixture(provider: 'google' | 'microsoft') {
  const primary = provider === 'google'
    ? { id: mailbox, primary: true, accessRole: 'owner', summary: 'Default' }
    : { id: 'graph-default', isDefaultCalendar: true, isSharedWithMe: false, canEdit: true, owner: { address: mailbox }, name: 'Default' }
  const owned = provider === 'google'
    ? { id: 'owned+secondary@example.test', dataOwner: mailbox, accessRole: 'owner', summary: 'Owned' }
    : { id: 'graph/secondary=', canEdit: true, isSharedWithMe: false, owner: { address: mailbox }, name: 'Owned' }
  const foreign = provider === 'google'
    ? { ...owned, id: 'shared-calendar', dataOwner: 'different@example.test' }
    : { ...owned, id: 'shared-calendar', isSharedWithMe: true }
  const seen: URL[] = []
  const controls: { race?: () => Promise<void>; redirect?: boolean; ownerChanged?: boolean; next?: string; oversized?: boolean } = {}
  const calendarFetch: typeof fetch = async (target, init) => {
    const url = new URL(String(target))
    expect(init?.redirect).toBe('manual')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer provider-access-secret')
    expect(url.hostname).toBe(provider === 'google' ? 'www.googleapis.com' : 'graph.microsoft.com')
    seen.push(url)
    if (controls.redirect) return new Response(null, { status: 307, headers: { Location: 'https://unexpected.example.test/calendar' } })
    if (url.pathname.endsWith('/primary') || url.pathname.endsWith('/calendar')) return Response.json(primary)
    if (url.pathname.endsWith('/calendarList') || url.pathname.endsWith('/calendars')) {
      if (controls.oversized) return Response.json({ payload: 'x'.repeat(132_000) })
      return provider === 'google' ? Response.json({ items: [primary, owned, foreign] })
        : Response.json({ value: [primary, owned, foreign], '@odata.nextLink': controls.next })
    }
    const id = decodeURIComponent(url.pathname.split('/').at(-1)!)
    if (id === owned.id) {
      await controls.race?.()
      return Response.json(controls.ownerChanged ? { ...foreign, id } : owned)
    }
    return id === foreign.id ? Response.json(foreign) : new Response(null, { status: 404 })
  }
  return { calendarFetch, primary, owned, foreign, controls, seen }
}

async function flow(provider: 'google' | 'microsoft' = 'google') {
  const settings = { provider, clientId: 'fixture-client', clientSecret: 'fixture-client-secret', version: 1, vault }
  const { authorizationUrl, browserBinding } = await beginCalendarOrganizerOAuth(f.ctx, owner.principal, organizationId, settings)
  const authorization = new URL(authorizationUrl)
  const redirectUri = authorization.searchParams.get('redirect_uri')!
  const callback = new URL(redirectUri)
  callback.searchParams.set('state', authorization.searchParams.get('state')!)
  callback.searchParams.set('code', 'one-time-code')
  const fixture = await oidcProviderFixture(provider, {
    redirectUri, now: f.ctx.clock.now,
    validateGrant: async form => form.get('code') === 'one-time-code'
      && await calculatePKCECodeChallenge(form.get('code_verifier')!) === authorization.searchParams.get('code_challenge'),
  })
  fixture.state.claims.nonce = authorization.searchParams.get('nonce')!
  const seen: string[] = []
  const controls: { scope: string; redirect?: boolean; race?: () => Promise<void> } = { scope: scopes[provider] }
  const fetcher: typeof fixture.fetcher = async (url, init) => {
    seen.push(url)
    expect(init.redirect).toBe('manual')
    if (url !== endpoints[provider]) return fixture.fetcher(url, init)
    if (controls.redirect) return new Response(null, { status: 307, headers: { Location: 'https://unexpected.example.test/token' } })
    const response = await fixture.fetcher(url, init)
    if (!response.ok) return response
    await controls.race?.()
    return Response.json({ ...await response.json() as object, scope: controls.scope })
  }
  const calendar = catalogFixture(provider)
  const config = { ...settings, fetcher, calendarFetch: calendar.calendarFetch }
  const complete = () => completeCalendarOrganizerOAuth(f.ctx, config, callback, browserBinding)
  const access = (grantId: string) => listCalendarOrganizerChoices(f.ctx, owner.principal, organizationId, config, grantId)
  const select = (grantId: string, id = calendar.owned.id) => selectCalendarOrganizer(f.ctx, owner.principal, organizationId, config, grantId, id)
  return { complete, access, select, controls, fixture, seen, config, calendar }
}

it.each(['google', 'microsoft'] as const)('exchanges a %s code at the pinned endpoint and saves only encrypted pending credentials', async provider => {
  const attempt = await flow(provider)
  const receipt = await attempt.complete()
  expect(receipt).toEqual({ grantId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: f.ctx.clock.now() + 300_000 })
  expect(attempt.seen.filter(url => url === endpoints[provider])).toHaveLength(1)
  await expect(attempt.access(receipt.grantId)).resolves.toHaveProperty('calendars')
  const row = await f.execute('SELECT * FROM volunteer_calendar_pending_grants').first()
  expect(row).toMatchObject({ id: receipt.grantId, identity_id: `owner-${provider}`, ciphertext: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/) })
  expect(JSON.stringify(row)).not.toMatch(/provider-access-secret|provider-refresh-secret|fixture-client-secret|one-time-code/)
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_organizers').first('n')).toBe(0)
  await expect(attempt.complete()).rejects.toMatchObject({ code: 'unauthenticated' })
})

it('rejects another Google subject, a Microsoft tenant mismatch and incomplete calendar scopes', async () => {
  const subject = await flow()
  subject.fixture.state.claims.sub = 'somebody-else'
  await expect(subject.complete()).rejects.toMatchObject({ code: 'forbidden' })
  const wrongTenant = await flow('microsoft')
  wrongTenant.fixture.state.claims.tid = consumerTenant
  wrongTenant.fixture.state.claims.iss = microsoftIssuer(consumerTenant)
  await expect(wrongTenant.complete()).rejects.toMatchObject({ code: 'forbidden' })
  const missingScope = await flow()
  missingScope.controls.scope = 'openid https://www.googleapis.com/auth/calendar.calendarlist.readonly'
  await expect(missingScope.complete()).rejects.toMatchObject({ code: 'forbidden' })
  const wrongGraphResource = await flow('microsoft')
  wrongGraphResource.controls.scope = 'openid https://other.example.test/Calendars.ReadWrite'
  await expect(wrongGraphResource.complete()).rejects.toMatchObject({ code: 'forbidden' })
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_pending_grants').first('n')).toBe(0)
})

it('does not follow redirects, expose provider errors or replay a failed exchange', async () => {
  const redirected = await flow()
  redirected.controls.redirect = true
  await expect(redirected.complete()).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(redirected.seen).toEqual(['https://accounts.google.com/.well-known/openid-configuration', endpoints.google])
  const denied = await flow()
  denied.fixture.state.tokenError = true
  await expect(denied.complete()).rejects.toThrow('unauthenticated')
  denied.fixture.state.tokenError = false
  await expect(denied.complete()).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(denied.seen.filter(url => url === endpoints.google)).toHaveLength(1)
})

it('rejects copied grants, wrong keys, revoked or disabled identities and expired grants', async () => {
  const attempt = await flow()
  const { grantId } = await attempt.complete()
  const anotherSession = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await expect(listCalendarOrganizerChoices(f.ctx, anotherSession.principal, organizationId, attempt.config, grantId))
    .rejects.toMatchObject({ code: 'unauthenticated' })
  const wrongKey = { ...attempt.config, vault: { ...vault, keyMaterial: new Uint8Array(32).fill(5) } }
  await expect(listCalendarOrganizerChoices(f.ctx, owner.principal, organizationId, wrongKey, grantId))
    .rejects.toMatchObject({ code: 'unauthenticated' })
  const another = await flow()
  const { grantId: copied } = await another.complete()
  await f.execute(`UPDATE volunteer_calendar_pending_grants SET ciphertext=(
    SELECT ciphertext FROM volunteer_calendar_pending_grants WHERE id=?) WHERE id=?`, grantId, copied).run()
  await expect(attempt.access(copied)).rejects.toMatchObject({ code: 'unauthenticated' })
  await revokeCalendarOrganizerPendingGrant(f.ctx, owner.principal, organizationId, grantId)
  await expect(attempt.access(grantId)).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT ciphertext FROM volunteer_calendar_pending_grants WHERE id=?', grantId).first('ciphertext')).toBeNull()
  const expiring = await flow()
  const expires = await expiring.complete()
  const linked = await flow('microsoft')
  const disabled = await linked.complete()
  await f.execute("UPDATE external_identities SET disabled_at=?,version=version+1 WHERE id='owner-microsoft'", f.ctx.clock.now()).run()
  await expect(linked.access(disabled.grantId)).rejects.toMatchObject({ code: 'unauthenticated' })
  f.advance(300_000)
  await expect(expiring.access(expires.grantId)).rejects.toMatchObject({ code: 'unauthenticated' })
  owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
  await beginCalendarOrganizerOAuth(f.ctx, owner.principal, organizationId, attempt.config)
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_pending_grants').first('n')).toBe(0)
})

async function upcomingTransfer() {
  await f.execute('INSERT INTO passkey_users(account_id,user_handle) VALUES(?,?)', 'c', 'c'.repeat(43)).run()
  await f.execute(`INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
    VALUES('transfer-key','c','AA',0,'singleDevice',0,'[]','Fixture',?)`, f.ctx.clock.now()).run()
  const newOwner = await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'browser')
  const transfer = await requestOwnershipTransfer({ ...f.ctx, principal: owner.principal, idempotencyKey: 'calendar-grant-transfer-start' }, {
    organizationId, targetMembershipId: 'mc-a', expectedOwnerVersion: 1, expectedTargetVersion: 1,
  })
  return async () => {
    await acceptOwnershipTransfer({ ...f.ctx, principal: newOwner.principal, idempotencyKey: 'calendar-grant-transfer-accept' }, {
      organizationId, transferId: transfer.id, expectedVersion: 1,
    })
  }
}

it('discards provider credentials if ownership changes after exchange starts', async () => {
  const attempt = await flow()
  attempt.controls.race = await upcomingTransfer()
  await expect(attempt.complete()).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT owner_account_id FROM organizations WHERE id=?', organizationId).first('owner_account_id')).toBe('c')
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_pending_grants').first('n')).toBe(0)
})

it.each(['google', 'microsoft'] as const)('lists only calendars owned by the %s account and rechecks exact selection', async provider => {
  const attempt = await flow(provider)
  const { grantId } = await attempt.complete()
  const { primary, owned, foreign, controls, seen } = attempt.calendar
  await expect(attempt.access(grantId)).resolves.toEqual({
    calendars: [{ id: primary.id, name: 'Default', primary: true }, { id: owned.id, name: 'Owned', primary: false }], truncated: false,
  })
  await expect(attempt.select(grantId, foreign.id)).rejects.toMatchObject({ code: 'forbidden' })
  await expect(attempt.select(grantId, '../account')).rejects.toMatchObject({ code: 'invalid_input' })
  controls.ownerChanged = true
  await expect(attempt.select(grantId)).rejects.toMatchObject({ code: 'forbidden' })
  controls.ownerChanged = false
  const attempts = await Promise.allSettled([attempt.select(grantId), attempt.select(grantId)])
  expect(attempts.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(seen.at(-1)?.pathname.endsWith(encodeURIComponent(owned.id))).toBe(true)
  await expect(attempt.access(grantId)).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT state,epoch,calendar_id,connection_id FROM volunteer_calendar_organizers').first())
    .toEqual({ state: 'inactive', epoch: 1, calendar_id: owned.id, connection_id: grantId })
  const credentials = await f.execute('SELECT * FROM volunteer_calendar_organizer_credentials').all()
  expect(credentials.results).toHaveLength(1)
  expect(credentials.results[0]).toMatchObject({ calendar_id: owned.id, organizer_epoch: 1, ciphertext: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/) })
  expect(JSON.stringify(credentials)).not.toMatch(/provider-(?:access|refresh)-secret/)
  const envelope = Uint8Array.from(atob(String(credentials.results[0].ciphertext).replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
  const key = await crypto.subtle.importKey('raw', vault.keyMaterial, 'AES-GCM', false, ['decrypt'])
  const payload = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: envelope.slice(0, 12),
    additionalData: new TextEncoder().encode(JSON.stringify(['ovelle:calendar-organizer-credential:v1', 'test-key', 'local',
      f.ctx.config.origin, organizationId, 'a', provider, 'fixture-client', 1, owned.id, grantId, 1, `owner-${provider}`, 1, 1])),
  }, key, envelope.slice(12))
  expect(JSON.parse(new TextDecoder().decode(payload))).toEqual({ refreshToken: 'provider-refresh-secret' })
  expect(await f.execute('SELECT consumed_at,ciphertext FROM volunteer_calendar_pending_grants WHERE id=?', grantId).first())
    .toEqual({ consumed_at: f.ctx.clock.now(), ciphertext: null })
})

it('rejects a cross-origin continuation, oversized metadata and provider redirects', async () => {
  const attempt = await flow('microsoft')
  const { grantId } = await attempt.complete()
  attempt.calendar.controls.next = 'https://unexpected.example.test/v1.0/me/calendars?$skiptoken=other'
  await expect(attempt.access(grantId)).rejects.toMatchObject({ code: 'configuration' })
  expect(attempt.calendar.seen).toHaveLength(2)
  attempt.calendar.controls.oversized = true
  await expect(attempt.access(grantId)).rejects.toMatchObject({ code: 'configuration' })
  attempt.calendar.controls.redirect = true
  await expect(attempt.select(grantId)).rejects.toMatchObject({ code: 'configuration' })
  expect(attempt.calendar.seen.every(url => url.origin === 'https://graph.microsoft.com')).toBe(true)
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_organizers').first('n')).toBe(0)
})

it('leaves the grant and credential unchanged if the owner transfers during selection', async () => {
  const attempt = await flow()
  const { grantId } = await attempt.complete()
  attempt.calendar.controls.race = await upcomingTransfer()
  await expect(attempt.select(grantId)).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT consumed_at FROM volunteer_calendar_pending_grants WHERE id=?', grantId).first('consumed_at')).toBeNull()
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_organizer_credentials').first('n')).toBe(0)
})

it('requires a stable epoch, drains before replacement and retires the old credential atomically', async () => {
  const initial = await flow()
  const { grantId: first } = await initial.complete()
  await initial.select(first)
  const command = { ...f.ctx, principal: owner.principal, idempotencyKey: 'calendar-catalog-management' }
  await setCalendarOrganizerEnabled(command, organizationId, true)
  const replacement = await flow('microsoft')
  const { grantId: second } = await replacement.complete()
  await expect(replacement.select(second)).rejects.toMatchObject({ code: 'conflict' })
  replacement.calendar.controls.race = () => setCalendarOrganizerEnabled(command, organizationId, false)
  await expect(replacement.select(second)).rejects.toMatchObject({ code: 'conflict' })
  replacement.calendar.controls.race = undefined
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Fixture',?,?,1,'published')", now + 60_000, now + 120_000),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','helper','Fixture',1)"),
    f.execute("INSERT INTO volunteer_people VALUES('person','org-a','Fixture',?)", now),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','helper','person','ready','a',?)", now),
    f.execute("INSERT INTO volunteer_assignments VALUES('assignment','org-a','shift','person','helper','confirmed',1)"),
    f.execute(`INSERT INTO volunteer_calendar_invitation_deliveries
      (organization_id,assignment_id,organizer_epoch,remote_event_id,remote_starts_at)
      VALUES('org-a','assignment',1,'remote-event',?)`, now + 60_000),
  ])
  await expect(replacement.select(second)).rejects.toMatchObject({ code: 'conflict' })
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_organizer_credentials WHERE retired_at IS NULL').first('n')).toBe(1)
  await f.execute("UPDATE volunteer_calendar_invitation_deliveries SET remote_event_id=NULL,remote_starts_at=NULL WHERE assignment_id='assignment'").run()
  await replacement.select(second)
  const { results } = await f.execute('SELECT connection_id,organizer_epoch,retired_at,ciphertext FROM volunteer_calendar_organizer_credentials ORDER BY organizer_epoch').all()
  expect(results).toEqual([
    { connection_id: first, organizer_epoch: 1, retired_at: f.ctx.clock.now(), ciphertext: null },
    { connection_id: second, organizer_epoch: 2, retired_at: null, ciphertext: expect.any(String) },
  ])
})
