import { randomSecret, secretDigest, secretMac, secretPattern } from '../auth/secrets'
import type { Principal, RequestContext } from '../contracts'
import { encodeBase64Url } from '../domain/base64url'
import { Stage0Error } from '../errors'
import type { CalendarProvider } from './calendar-invitation-provider'

const lifetime = 300_000
const authorizationEndpoints = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
} as const
const scopes = {
  google: 'openid https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.owned',
  microsoft: 'openid profile offline_access https://graph.microsoft.com/Calendars.ReadWrite',
} as const

type Settings = Readonly<{ provider: CalendarProvider; clientId: string; version: number }>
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
    response_type: 'code', client_id: settings.clientId, redirect_uri: callback, scope: scopes[settings.provider], state, nonce,
    code_challenge_method: 'S256', code_challenge: encodeBase64Url(new Uint8Array(hashed)),
    ...(settings.provider === 'google' ? { access_type: 'offline', prompt: 'select_account consent' } : { prompt: 'select_account' }),
  }).toString()
  const now = ctx.clock.now()
  const results = await ctx.db.batch([
    ctx.db.prepare(`DELETE FROM volunteer_calendar_oauth_transactions WHERE state_digest IN (
      SELECT state_digest FROM volunteer_calendar_oauth_transactions WHERE expires_at<=? LIMIT 100)`).bind(now),
    ctx.db.prepare(`INSERT INTO volunteer_calendar_oauth_transactions
      (state_digest,binding_digest,organization_id,organization_version,account_id,session_id,provider,client_id,
        configuration_version,callback_uri,created_at,expires_at)
      SELECT ?1,?4,g.id,g.version,s.account_id,s.id,?5,?6,?7,?8,?2,?9 ${ownerSession}
      WHERE g.id=?10 AND s.account_id=?11 AND s.id=?12 AND ${recentOwner}
      RETURNING organization_id`).bind(stateDigest, now, now - lifetime, bindingDigest, settings.provider, settings.clientId,
      settings.version, callback, now + lifetime, organizationId, principal.accountId, principal.sessionId),
  ])
  if (!results[1].results.length) throw new Stage0Error('forbidden')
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
