import type { CustomFetch } from 'openid-client'
import { exchangeVerifiedOidcGrant } from '../auth/oidc/protocol'
import { randomSecret, secretDigest, secretMac, secretPattern } from '../auth/secrets'
import type { Principal, RequestContext } from '../contracts'
import { guardedBatch } from '../db'
import { encodeBase64Url } from '../domain/base64url'
import { Stage0Error } from '../errors'
import type { CalendarProvider } from './calendar-invitation-provider'
import { calendarOrganizerOutstanding, calendarOrganizerUpsert } from './calendar-organizer'
import { organizerCalendarCatalog, validOrganizerCalendarId } from './calendar-organizer-calendars'
import { isCalendarGrantToken, openCalendarGrant, sealCalendarGrant, sealCalendarOrganizerCredential, type CalendarGrantVault } from './calendar-organizer-vault'

const lifetime = 300_000
const authorizationEndpoints = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
} as const
const calendarScopes = {
  google: ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.events.owned'],
  microsoft: ['https://graph.microsoft.com/Calendars.ReadWrite'],
} as const
const additionalScopes = { google: 'openid', microsoft: 'openid profile offline_access' } as const

type Settings = Readonly<{ provider: CalendarProvider; clientId: string; version: number }>
type GrantSettings = Settings & Readonly<{ vault: CalendarGrantVault }>
type ExchangeSettings = GrantSettings & Readonly<{ clientSecret: string; fetcher?: CustomFetch }>
type Initiator = { organizationId: string; accountId: string }
type ClaimedCalendarAuthorization = Readonly<Initiator & {
  provider: CalendarProvider
  callbackUri: string
  code: string
  nonce: string
  verifier: string
}>
const claims = new WeakMap<ClaimedCalendarAuthorization, { stateDigest: string; db: RequestContext['db'] }>()

const ownerSession = `FROM organizations g
  JOIN organization_memberships m ON m.organization_id=g.id AND m.account_id=g.owner_account_id AND m.state='active'
  JOIN stage0_live_sessions s ON s.account_id=g.owner_account_id AND s.transport='browser'`
const recentOwner = `s.assurance='passkey' AND s.passkey_verified_at>?3 AND s.passkey_verified_at<=?2
  AND s.expires_at>?2 AND s.created_at<=?2`
const stillOwner = `EXISTS(SELECT 1 ${ownerSession} WHERE g.id=t.organization_id
  AND g.version=t.organization_version AND s.account_id=t.account_id AND s.id=t.session_id AND ${recentOwner})`

function callbackUri(ctx: RequestContext, settings: Settings) {
  if (!Object.hasOwn(authorizationEndpoints, settings.provider) || typeof settings.clientId !== 'string'
    || !settings.clientId.trim() || settings.clientId.length > 1024 || /\p{Cc}/u.test(settings.clientId)
    || !Number.isSafeInteger(settings.version) || settings.version < 1) throw new Stage0Error('configuration')
  return `${ctx.config.origin}/api/v1/volunteer/calendar-organizer/oauth/${settings.provider}/callback`
}

function oauthSecrets(settings: Settings, callback: string, state: string, binding: string) {
  const context = ['ovelle:calendar-organizer-oauth:v1', callback, settings.provider, settings.clientId, settings.version, state]
  return Promise.all([secretMac(binding, [...context, 'nonce']), secretMac(binding, [...context, 'pkce'])])
}

/** The browser route must authenticate the initiating principal, check Origin
 * and CSRF, then set the returned binding in its own temporary HttpOnly cookie. */
export async function beginCalendarOrganizerOAuth(ctx: RequestContext, principal: Principal, organizationId: string, settings: Settings) {
  if (principal.transport !== 'browser') throw new Stage0Error('forbidden')
  const callback = callbackUri(ctx, settings)
  const state = randomSecret()
  const browserBinding = randomSecret()
  const [stateDigest, bindingDigest, [nonce, verifier]] = await Promise.all([
    secretDigest(state), secretDigest(browserBinding), oauthSecrets(settings, callback, state, browserBinding),
  ])
  const hashed = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const authorization = new URL(authorizationEndpoints[settings.provider])
  authorization.search = new URLSearchParams({
    response_type: 'code', client_id: settings.clientId, redirect_uri: callback,
    scope: [additionalScopes[settings.provider], ...calendarScopes[settings.provider]].join(' '), state, nonce,
    code_challenge_method: 'S256', code_challenge: encodeBase64Url(new Uint8Array(hashed)),
    ...(settings.provider === 'google' ? { access_type: 'offline', prompt: 'select_account consent' } : { prompt: 'select_account' }),
  }).toString()
  const now = ctx.clock.now()
  const [, , created] = await ctx.db.batch([
    ctx.db.prepare(`DELETE FROM volunteer_calendar_pending_grants WHERE id IN (
      SELECT id FROM volunteer_calendar_pending_grants WHERE expires_at<=? LIMIT 100)`).bind(now),
    ctx.db.prepare(`DELETE FROM volunteer_calendar_oauth_transactions WHERE state_digest IN (
      SELECT t.state_digest FROM volunteer_calendar_oauth_transactions t WHERE t.expires_at<=?
        AND NOT EXISTS(SELECT 1 FROM volunteer_calendar_pending_grants p WHERE p.state_digest=t.state_digest) LIMIT 100)`).bind(now),
    ctx.db.prepare(`INSERT INTO volunteer_calendar_oauth_transactions
      (state_digest,binding_digest,organization_id,organization_version,account_id,session_id,provider,client_id,
        configuration_version,callback_uri,created_at,expires_at)
      SELECT ?1,?4,g.id,g.version,s.account_id,s.id,?5,?6,?7,?8,?2,?9 ${ownerSession}
      WHERE g.id=?10 AND s.account_id=?11 AND s.id=?12 AND ${recentOwner}
      RETURNING organization_id`).bind(stateDigest, now, now - lifetime, bindingDigest, settings.provider, settings.clientId,
      settings.version, callback, now + lifetime, organizationId, principal.accountId, principal.sessionId),
  ])
  if (!created.results.length) throw new Stage0Error('forbidden')
  return { authorizationUrl: authorization.href, browserBinding }
}

/** Only the initiating browser may consume the exact provider callback. The
 * claim, including its live owner check, commits before any code exchange. */
export async function claimCalendarOrganizerOAuth(ctx: RequestContext, settings: Settings, callback: URL, browserBinding: string) {
  const expected = callbackUri(ctx, settings)
  const states = callback.searchParams.getAll('state')
  const codes = callback.searchParams.getAll('code')
  if (callback.origin + callback.pathname !== expected || callback.hash || callback.username || callback.password
    || states.length !== 1 || !secretPattern.test(states[0]) || !secretPattern.test(browserBinding)
    || codes.length !== 1 || !codes[0] || codes[0].length > 4096 || /\s|\p{Cc}/u.test(codes[0])
    || callback.searchParams.has('error')) throw new Stage0Error('unauthenticated')
  const [stateDigest, bindingDigest, [nonce, verifier]] = await Promise.all([
    secretDigest(states[0]), secretDigest(browserBinding), oauthSecrets(settings, expected, states[0], browserBinding),
  ])
  const now = ctx.clock.now()
  const row = await ctx.db.prepare(`UPDATE volunteer_calendar_oauth_transactions AS t SET claimed_at=?2
    WHERE t.state_digest=?1 AND t.claimed_at IS NULL AND t.created_at<=?2 AND t.expires_at>?2
      AND t.binding_digest=?4 AND t.provider=?5 AND t.client_id=?6 AND t.configuration_version=?7
      AND t.callback_uri=?8 AND ${stillOwner}
    RETURNING organization_id AS organizationId,account_id AS accountId`).bind(stateDigest, now, now - lifetime, bindingDigest,
    settings.provider, settings.clientId, settings.version, expected).first<Initiator>()
  if (!row) throw new Stage0Error('unauthenticated')
  const claim: ClaimedCalendarAuthorization = Object.freeze({ ...row, provider: settings.provider, callbackUri: expected, code: codes[0], nonce, verifier })
  claims.set(claim, { stateDigest, db: ctx.db })
  return claim
}

/** After provider I/O, discard the grant if the initiating authority changed.
 * The eventual credential installer must also enforce this guard atomically. */
export async function recheckCalendarOrganizerOAuth(ctx: RequestContext, settings: Settings, claim: ClaimedCalendarAuthorization) {
  const held = claims.get(claim)
  if (!held || held.db !== ctx.db) throw new Stage0Error('unauthenticated')
  const now = ctx.clock.now()
  const row = await ctx.db.prepare(`SELECT 1 FROM volunteer_calendar_oauth_transactions t
    WHERE t.state_digest=?1 AND t.claimed_at<=?2 AND t.expires_at>?2 AND t.provider=?4
      AND t.client_id=?5 AND t.configuration_version=?6 AND t.callback_uri=?7 AND ${stillOwner}`)
    .bind(held.stateDigest, now, now - lifetime, settings.provider, settings.clientId, settings.version, callbackUri(ctx, settings)).first()
  if (!row) throw new Stage0Error('unauthenticated')
}

type Identity = { identityId: string; identityVersion: number; identityConnectionVersion: number }
const trustedIdentity = `i.account_id=t.account_id AND i.provider=t.provider AND i.protocol='oidc' AND i.client_id=t.client_id`
const identitySnapshot = `i.id=p.identity_id AND i.version=p.identity_version AND i.connection_version=p.identity_connection_version`

function grantSelectors(ctx: RequestContext, settings: Settings, initiator: Initiator, identity: Identity, id: string, stateDigest: string, expiresAt: number) {
  return [ctx.config.environment, callbackUri(ctx, settings), settings.clientId, settings.version,
    initiator.organizationId, initiator.accountId, identity.identityId, identity.identityVersion, identity.identityConnectionVersion, id, stateDigest, expiresAt]
}

function hasCalendarScopes(provider: CalendarProvider, scopes: unknown) {
  if (typeof scopes !== 'string' || !scopes || scopes.length > 4096) return false
  const values = new Set(scopes.split(/\s+/u).map(scope => decodeURIComponent(scope)))
  if (provider === 'google') return calendarScopes.google.every(scope => values.has(scope))
  const normalized = new Set(Array.from(values, scope => scope.toLowerCase()))
  return normalized.has(calendarScopes.microsoft[0].toLowerCase()) || normalized.has('calendars.readwrite')
}

/** Validate the claimed callback with the existing pinned OIDC verifier.
 * A provider login can only prove the exact identity already linked to the
 * initiating owner and OAuth client. Never link accounts from this callback. */
export async function completeCalendarOrganizerOAuth(ctx: RequestContext, settings: ExchangeSettings, callback: URL, browserBinding: string) {
  const response = new URL(callback.href)
  const claim = await claimCalendarOrganizerOAuth(ctx, settings, response, browserBinding)
  const startedAt = ctx.clock.now()
  const { claims: identity, tokens, tenantId } = await exchangeVerifiedOidcGrant(ctx, settings, {
    state: response.searchParams.get('state')!, nonce: claim.nonce, verifier: claim.verifier,
  }, response, undefined, settings.fetcher)
  const token = { accessToken: tokens.access_token, refreshToken: tokens.refresh_token }
  const expiresIn = tokens.expires_in
  let granted: boolean
  try { granted = hasCalendarScopes(settings.provider, tokens.scope) } catch { granted = false }
  if (!isCalendarGrantToken(token) || tokens.token_type !== 'bearer' || !granted || typeof expiresIn !== 'number' || !Number.isSafeInteger(expiresIn)
    || expiresIn < 1 || expiresIn > 86_400) throw new Stage0Error('forbidden')

  const linked = await ctx.db.prepare(`SELECT id AS identityId,version AS identityVersion,connection_version AS identityConnectionVersion
    FROM stage0_trusted_identities WHERE account_id=? AND provider=? AND protocol='oidc' AND client_id=?
      AND issuer=? AND subject=? AND tenant_id IS ? ORDER BY id LIMIT 1`)
    .bind(claim.accountId, claim.provider, settings.clientId, identity.iss, identity.sub, tenantId).first<Identity>()
  if (!linked) throw new Stage0Error('forbidden')

  const { stateDigest } = claims.get(claim)!
  const id = randomSecret()
  const expiry = await ctx.db.prepare('SELECT expires_at FROM volunteer_calendar_oauth_transactions WHERE state_digest=?')
    .bind(stateDigest).first<number>('expires_at')
  if (expiry === null) throw new Stage0Error('unauthenticated')
  const expiresAt = Math.min(expiry, startedAt + expiresIn * 1000)
  const encrypted = await sealCalendarGrant(token, settings.vault, grantSelectors(ctx, settings, claim, linked, id, stateDigest, expiresAt))
  const now = ctx.clock.now()
  const saved = await ctx.db.prepare(`INSERT INTO volunteer_calendar_pending_grants
      (id,state_digest,identity_id,identity_version,identity_connection_version,key_version,ciphertext,created_at,expires_at)
    SELECT ?4,t.state_digest,i.id,i.version,i.connection_version,?5,?6,?2,?7
    FROM volunteer_calendar_oauth_transactions t JOIN stage0_trusted_identities i ON ${trustedIdentity}
    WHERE t.state_digest=?1 AND t.claimed_at<=?2 AND t.expires_at>=?7 AND ?7>?2 AND ${stillOwner}
      AND i.id=?8 AND i.version=?9 AND i.connection_version=?10
    ON CONFLICT(state_digest) DO NOTHING RETURNING id`).bind(stateDigest, now, now - lifetime, id, settings.vault.keyVersion,
    encrypted, expiresAt, linked.identityId, linked.identityVersion, linked.identityConnectionVersion).first()
  if (!saved) throw new Stage0Error('unauthenticated')
  return { grantId: id, expiresAt }
}

type PendingGrant = Initiator & Identity & { ciphertext: string; stateDigest: string; expiresAt: number }
const pending = `SELECT t.organization_id AS organizationId,t.account_id AS accountId,p.identity_id AS identityId,
    p.identity_version AS identityVersion,p.identity_connection_version AS identityConnectionVersion,
    p.ciphertext,p.state_digest AS stateDigest,p.expires_at AS expiresAt
  FROM volunteer_calendar_pending_grants p JOIN volunteer_calendar_oauth_transactions t ON t.state_digest=p.state_digest
  JOIN stage0_trusted_identities i ON ${trustedIdentity} AND ${identitySnapshot}
  WHERE p.id=?1 AND p.created_at<=?2 AND p.expires_at>?2 AND p.revoked_at IS NULL AND p.consumed_at IS NULL AND p.key_version=?4
    AND t.organization_id=?5 AND t.account_id=?6 AND t.session_id=?7
    AND t.provider=?8 AND t.client_id=?9 AND t.configuration_version=?10 AND t.callback_uri=?11 AND ${stillOwner}`

async function pendingGrantSession(ctx: RequestContext, principal: Principal, organizationId: string, settings: GrantSettings, grantId: string) {
  if (principal.transport !== 'browser' || !secretPattern.test(grantId)) throw new Stage0Error('unauthenticated')
  const values = (now: number) => [grantId, now, now - lifetime, settings.vault.keyVersion, organizationId,
    principal.accountId, principal.sessionId, settings.provider, settings.clientId, settings.version, callbackUri(ctx, settings)]
  const load = () => ctx.db.prepare(pending).bind(...values(ctx.clock.now())).first<PendingGrant>()
  const row = await load()
  if (!row) throw new Stage0Error('unauthenticated')
  const token = await openCalendarGrant(row.ciphertext, settings.vault, grantSelectors(ctx, settings, row, row, grantId, row.stateDigest, row.expiresAt))
  const recheck = async () => {
    const current = await load()
    if (!current || current.ciphertext !== row.ciphertext || current.stateDigest !== row.stateDigest
      || current.expiresAt !== row.expiresAt || current.identityId !== row.identityId
      || current.identityVersion !== row.identityVersion || current.identityConnectionVersion !== row.identityConnectionVersion) {
      throw new Stage0Error('unauthenticated')
    }
  }
  return { row, token, recheck, values }
}

type CatalogSettings = GrantSettings & Readonly<{ calendarFetch?: typeof fetch }>

export async function listCalendarOrganizerChoices(ctx: RequestContext, principal: Principal, organizationId: string, settings: CatalogSettings, grantId: string) {
  const grant = await pendingGrantSession(ctx, principal, organizationId, settings, grantId)
  const catalog = organizerCalendarCatalog({ provider: settings.provider, accessToken: grant.token.accessToken,
    beforeRequest: grant.recheck, fetcher: settings.calendarFetch })
  const choices = await catalog.list()
  await grant.recheck()
  return choices
}

/** The owner selects a current provider calendar. Consuming the setup grant,
 * installing a fresh inactive epoch, and retiring the old secret are one write. */
export async function selectCalendarOrganizer(ctx: RequestContext, principal: Principal, organizationId: string, settings: CatalogSettings, grantId: string, calendarId: string) {
  if (!validOrganizerCalendarId(calendarId)) throw new Stage0Error('invalid_input')
  const grant = await pendingGrantSession(ctx, principal, organizationId, settings, grantId)
  const expected = await ctx.db.prepare('SELECT epoch,version FROM volunteer_calendar_organizers WHERE organization_id=?')
    .bind(organizationId).first<{ epoch: number; version: number }>()
  const catalog = organizerCalendarCatalog({ provider: settings.provider, accessToken: grant.token.accessToken,
    beforeRequest: grant.recheck, fetcher: settings.calendarFetch })
  const selected = await catalog.verify(calendarId)
  const epoch = (expected?.epoch ?? 0) + 1
  const owner = grant.row
  const ciphertext = await sealCalendarOrganizerCredential(grant.token.refreshToken, settings.vault, [
    ctx.config.environment, ctx.config.origin, organizationId, owner.accountId, settings.provider, settings.clientId, settings.version,
    selected.id, grantId, epoch, owner.identityId, owner.identityVersion, owner.identityConnectionVersion,
  ])
  const now = ctx.clock.now()
  await guardedBatch(ctx, `EXISTS(${pending} AND p.state_digest=?12 AND p.ciphertext=?13 AND p.expires_at=?14
      AND p.identity_id=?15 AND p.identity_version=?16 AND p.identity_connection_version=?17)
    AND coalesce((SELECT version FROM volunteer_calendar_organizers WHERE organization_id=?5),0)=?18
    AND coalesce((SELECT epoch FROM volunteer_calendar_organizers WHERE organization_id=?5),0)=?19
    AND NOT EXISTS(SELECT 1 FROM volunteer_calendar_organizers o WHERE o.organization_id=?5
      AND (o.state='active' OR EXISTS(${calendarOrganizerOutstanding('?2')})))`,
  [...grant.values(now), owner.stateDigest, owner.ciphertext, owner.expiresAt, owner.identityId, owner.identityVersion,
    owner.identityConnectionVersion, expected?.version ?? 0, expected?.epoch ?? 0], [
    ctx.db.prepare('UPDATE volunteer_calendar_pending_grants SET consumed_at=?,ciphertext=NULL WHERE id=?').bind(now, grantId),
    ctx.db.prepare(`UPDATE volunteer_calendar_organizer_credentials SET retired_at=?,ciphertext=NULL
      WHERE organization_id=? AND retired_at IS NULL`).bind(now, organizationId),
    ctx.db.prepare(`INSERT INTO volunteer_calendar_organizer_credentials(connection_id,organization_id,account_id,provider,calendar_id,
      organizer_epoch,client_id,configuration_version,identity_id,identity_version,identity_connection_version,key_version,ciphertext,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(grantId, organizationId, owner.accountId, settings.provider, selected.id, epoch,
      settings.clientId, settings.version, owner.identityId, owner.identityVersion, owner.identityConnectionVersion, settings.vault.keyVersion, ciphertext, now),
    calendarOrganizerUpsert(ctx.db, { organizationId, accountId: owner.accountId, provider: settings.provider, connectionId: grantId, calendarId: selected.id }),
  ])
  return { calendar: selected, state: 'inactive' as const }
}

/** Discard a pending choice and its ciphertext. The initiating owner continues
 * to be able to discard it if the upstream linked identity has been disabled. */
export async function revokeCalendarOrganizerPendingGrant(ctx: RequestContext, principal: Principal, organizationId: string, grantId: string) {
  if (principal.transport !== 'browser' || !secretPattern.test(grantId)) throw new Stage0Error('unauthenticated')
  const now = ctx.clock.now()
  const row = await ctx.db.prepare(`UPDATE volunteer_calendar_pending_grants AS p SET revoked_at=?2,ciphertext=NULL
    WHERE p.id=?1 AND p.created_at<=?2 AND p.expires_at>?2 AND p.revoked_at IS NULL AND p.consumed_at IS NULL
      AND EXISTS(SELECT 1 FROM volunteer_calendar_oauth_transactions t WHERE t.state_digest=p.state_digest
        AND t.organization_id=?4 AND t.account_id=?5 AND t.session_id=?6 AND ${stillOwner})
    RETURNING id`).bind(grantId, now, now - lifetime, organizationId, principal.accountId, principal.sessionId).first()
  if (!row) throw new Stage0Error('unauthenticated')
}
