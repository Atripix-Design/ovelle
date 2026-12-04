import { beforeEach, expect, it } from 'vitest'
import { calculatePKCECodeChallenge } from 'openid-client'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { acceptOwnershipTransfer, requestOwnershipTransfer } from '../../../src/cloudflare/stage0/staff/ownership'
import { beginCalendarOrganizerOAuth, claimCalendarOrganizerOAuth, recheckCalendarOrganizerOAuth } from '../../../src/cloudflare/stage0/volunteer/calendar-organizer-oauth'
import { databaseFixture } from './database'

const organizationId = 'org-a'
const google = { provider: 'google', clientId: 'fixture-google', version: 1 } as const
const microsoft = { provider: 'microsoft', clientId: 'fixture-microsoft', version: 1 } as const
let f: Awaited<ReturnType<typeof databaseFixture>>
let owner: IssuedSession

beforeEach(async () => {
  f = await databaseFixture()
  owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'browser')
})

async function flow(settings: typeof google | typeof microsoft = google) {
  const { authorizationUrl, browserBinding } = await beginCalendarOrganizerOAuth(f.ctx, owner.principal, organizationId, settings)
  const authorization = new URL(authorizationUrl)
  const callback = new URL(authorization.searchParams.get('redirect_uri')!)
  callback.searchParams.set('code', 'fixture-code')
  callback.searchParams.set('state', authorization.searchParams.get('state')!)
  return { authorization, browserBinding, callback }
}

it.each([
  [google, 'https://accounts.google.com/o/oauth2/v2/auth'],
  [microsoft, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'],
] as const)('derives PKCE and binds the selected provider and owner without storing raw secrets (%j)', async (settings, endpoint) => {
  const { authorization, browserBinding, callback } = await flow(settings)
  expect(authorization.origin + authorization.pathname).toBe(endpoint)
  expect(callback.origin + callback.pathname).toBe(
    `${f.ctx.config.origin}/api/v1/volunteer/calendar-organizer/oauth/${settings.provider}/callback`,
  )
  expect(authorization.searchParams.get('client_id')).toBe(settings.clientId)
  expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
  const claim = await claimCalendarOrganizerOAuth(f.ctx, settings, callback, browserBinding)
  expect(claim).toMatchObject({ organizationId, accountId: 'a', provider: settings.provider, code: 'fixture-code' })
  expect(claim.nonce).toBe(authorization.searchParams.get('nonce'))
  expect(claim.verifier).not.toBe(claim.nonce)
  expect(await calculatePKCECodeChallenge(claim.verifier)).toBe(authorization.searchParams.get('code_challenge'))
  const stored = JSON.stringify((await f.execute('SELECT * FROM volunteer_calendar_oauth_transactions').all()).results)
  for (const raw of [callback.searchParams.get('state')!, browserBinding, claim.nonce, claim.verifier, claim.code]) {
    expect(stored).not.toContain(raw)
  }
  await expect(recheckCalendarOrganizerOAuth(f.ctx, settings, claim)).resolves.toBeUndefined()
  await expect(recheckCalendarOrganizerOAuth(f.ctx, settings, { ...claim })).rejects.toMatchObject({ code: 'unauthenticated' })
})

it('leaves the correct callback usable after wrong browser, origin, purpose, provider and client attempts', async () => {
  const { browserBinding, callback } = await flow()
  const wrongOrigin = new URL(callback)
  wrongOrigin.hostname = 'other.example.test'
  const wrongPurpose = new URL(callback)
  wrongPurpose.pathname = '/api/v1/auth/oidc/google/callback'
  const otherProvider = new URL(callback)
  otherProvider.pathname = callback.pathname.replace('/google/', '/microsoft/')
  const duplicateCode = new URL(callback)
  duplicateCode.searchParams.append('code', 'another-code')
  for (const candidate of [wrongOrigin, wrongPurpose, duplicateCode]) {
    await expect(claimCalendarOrganizerOAuth(f.ctx, google, candidate, browserBinding)).rejects.toMatchObject({ code: 'unauthenticated' })
  }
  await expect(claimCalendarOrganizerOAuth(f.ctx, microsoft, otherProvider, browserBinding)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(claimCalendarOrganizerOAuth(f.ctx, { ...google, clientId: 'another-client' }, callback, browserBinding))
    .rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(claimCalendarOrganizerOAuth(f.ctx, { ...google, version: 2 }, callback, browserBinding))
    .rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(claimCalendarOrganizerOAuth(f.ctx, google, callback, 'x'.repeat(43))).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(claimCalendarOrganizerOAuth(f.ctx, google, callback, browserBinding)).resolves.toMatchObject({ accountId: 'a' })
})

it('claims one concurrent callback and rejects a replay or expiry', async () => {
  const a = await flow()
  const expiring = await flow()
  const invoke = () => claimCalendarOrganizerOAuth(f.ctx, google, a.callback, a.browserBinding)
  const outcomes = await Promise.allSettled([invoke(), invoke()])
  expect(outcomes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  await expect(invoke()).rejects.toMatchObject({ code: 'unauthenticated' })
  f.advance(300_000)
  await expect(claimCalendarOrganizerOAuth(f.ctx, google, expiring.callback, expiring.browserBinding))
    .rejects.toMatchObject({ code: 'unauthenticated' })
})

it('requires a recent local passkey, a live browser session and ownership of the scoped organization', async () => {
  const weak = await issueSession(f.ctx, { accountId: 'a', method: 'password' }, 'browser')
  const desktop = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  for (const principal of [weak.principal, desktop.principal]) {
    await expect(beginCalendarOrganizerOAuth(f.ctx, principal, organizationId, google)).rejects.toMatchObject({ code: 'forbidden' })
  }
  await expect(beginCalendarOrganizerOAuth(f.ctx, owner.principal, 'org-b', google)).rejects.toMatchObject({ code: 'forbidden' })
  f.advance(299_999)
  const unfinished = await flow()
  f.advance(1)
  await expect(flow()).rejects.toMatchObject({ code: 'forbidden' })
  await expect(claimCalendarOrganizerOAuth(f.ctx, google, unfinished.callback, unfinished.browserBinding))
    .rejects.toMatchObject({ code: 'unauthenticated' })
})

it('checks the recorded owner at claim and again if an ownership transfer finishes during provider work', async () => {
  const unclaimed = await flow()
  const onWire = await flow()
  const inProgress = await claimCalendarOrganizerOAuth(f.ctx, google, onWire.callback, onWire.browserBinding)
  await f.execute('INSERT INTO passkey_users(account_id,user_handle) VALUES(?,?)', 'c', 'c'.repeat(43)).run()
  await f.execute(`INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
    VALUES('transfer-key','c','AA',0,'singleDevice',0,'[]','Fixture',?)`, f.ctx.clock.now()).run()
  const newOwner = await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'browser')
  const transfer = await requestOwnershipTransfer({ ...f.ctx, principal: owner.principal, idempotencyKey: 'calendar-oauth-transfer-start' }, {
    organizationId, targetMembershipId: 'mc-a', expectedOwnerVersion: 1, expectedTargetVersion: 1,
  })
  await acceptOwnershipTransfer({ ...f.ctx, principal: newOwner.principal, idempotencyKey: 'calendar-oauth-transfer-accept' }, {
    organizationId, transferId: transfer.id, expectedVersion: 1,
  })
  await expect(claimCalendarOrganizerOAuth(f.ctx, google, unclaimed.callback, unclaimed.browserBinding))
    .rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(recheckCalendarOrganizerOAuth(f.ctx, google, inProgress)).rejects.toMatchObject({ code: 'unauthenticated' })
  await expect(flow()).rejects.toMatchObject({ code: 'forbidden' })
  await expect(beginCalendarOrganizerOAuth(f.ctx, newOwner.principal, organizationId, google)).resolves.toHaveProperty('authorizationUrl')
})
