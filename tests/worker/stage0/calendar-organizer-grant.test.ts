import { beforeEach, expect, it } from 'vitest'
import { calculatePKCECodeChallenge } from 'openid-client'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { acceptOwnershipTransfer, requestOwnershipTransfer } from '../../../src/cloudflare/stage0/staff/ownership'
import {
  beginCalendarOrganizerOAuth, calendarOrganizerPendingAccess, completeCalendarOrganizerOAuth, revokeCalendarOrganizerPendingGrant,
} from '../../../src/cloudflare/stage0/volunteer/calendar-organizer-oauth'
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
  const config = { ...settings, fetcher }
  const complete = () => completeCalendarOrganizerOAuth(f.ctx, config, callback, browserBinding)
  const access = (grantId: string) => calendarOrganizerPendingAccess(f.ctx, owner.principal, organizationId, config, grantId)
  return { complete, access, controls, fixture, seen, config }
}

it.each(['google', 'microsoft'] as const)('exchanges a %s code at the pinned endpoint and saves only encrypted pending credentials', async provider => {
  const attempt = await flow(provider)
  const receipt = await attempt.complete()
  expect(receipt).toEqual({ grantId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: f.ctx.clock.now() + 300_000 })
  expect(attempt.seen.filter(url => url === endpoints[provider])).toHaveLength(1)
  await expect(attempt.access(receipt.grantId)).resolves.toBe('provider-access-secret')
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
  await expect(calendarOrganizerPendingAccess(f.ctx, anotherSession.principal, organizationId, attempt.config, grantId))
    .rejects.toMatchObject({ code: 'unauthenticated' })
  const wrongKey = { ...attempt.config, vault: { ...vault, keyMaterial: new Uint8Array(32).fill(5) } }
  await expect(calendarOrganizerPendingAccess(f.ctx, owner.principal, organizationId, wrongKey, grantId))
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

it('discards provider credentials if ownership changes after exchange starts', async () => {
  const attempt = await flow()
  await f.execute('INSERT INTO passkey_users(account_id,user_handle) VALUES(?,?)', 'c', 'c'.repeat(43)).run()
  await f.execute(`INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
    VALUES('transfer-key','c','AA',0,'singleDevice',0,'[]','Fixture',?)`, f.ctx.clock.now()).run()
  const newOwner = await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'browser')
  const transfer = await requestOwnershipTransfer({ ...f.ctx, principal: owner.principal, idempotencyKey: 'calendar-grant-transfer-start' }, {
    organizationId, targetMembershipId: 'mc-a', expectedOwnerVersion: 1, expectedTargetVersion: 1,
  })
  attempt.controls.race = async () => {
    await acceptOwnershipTransfer({ ...f.ctx, principal: newOwner.principal, idempotencyKey: 'calendar-grant-transfer-accept' }, {
      organizationId, transferId: transfer.id, expectedVersion: 1,
    })
  }
  await expect(attempt.complete()).rejects.toMatchObject({ code: 'unauthenticated' })
  expect(await f.execute('SELECT owner_account_id FROM organizations WHERE id=?', organizationId).first('owner_account_id')).toBe('c')
  expect(await f.execute('SELECT COUNT(*) AS n FROM volunteer_calendar_pending_grants').first('n')).toBe(0)
})
