import { handleDonorRequest } from './giving/donor-routes'
import { donorPath, type DonorRuntime } from './giving/donor-config'
import { handleVolunteerPortal } from './volunteer/portal-routes'
import type { D1Database, SendEmail } from '@cloudflare/workers-types'
import type { CustomFetch } from 'openid-client'
import { loadStage0Config } from './config'
import type { Clock, Ids, Principal, RequestContext } from './contracts'
import { Stage0Error } from './errors'
import { secretPattern } from './auth/secrets'
import { encodeBase64Url } from './domain/base64url'
import { handleOrganizationRequest } from './access/routes'
import { handleStaffAccessRequest } from './staff/access-routes'
import { handleStaffInvitationRequest } from './staff/routes'
import { createAuthMailer } from './auth/mail'
import { createOidcSettingsResolver } from './auth/oidc/settings'
import { handleOidcRequest } from './auth/oidc/routes'
import { handleSamlRequest, type SamlHttpDependencies } from './auth/saml/routes'
import { createSamlEmailResolver, createSamlSettingsResolver } from './auth/saml/settings'
import { handlePasskeyRequest } from './auth/passkeys/routes'
import { handleRecoveryCodeRequest, handleRecoveryRequest } from './auth/recovery-routes'
import { handleDesktopAuthRequest } from './auth/desktop-routes'
import { handleSessionRequest } from './auth/routes'
import { handlePasswordRequest } from './auth/password-routes'
import { validateOpaqueSetup, type OpaqueSetup } from './auth/password/proof'
import type { SignupOpaqueServer } from './auth/password/signup-credential'
import type { PasswordRuntime } from './auth/password/runtime'
import { authResponse, applyPrivateResponseHeaders } from './http/response'
import { handleSquareRequest } from './giving/square-routes'
import type { SquareConnectionConfig } from './giving/square-connection'
import { squareAuthorizationUrl } from './giving/square'
import { handleStripeRequest } from './giving/stripe-routes'
import { stripeAuthorizationUrl } from './giving/stripe'
import type { StripeConnectionConfig } from './giving/stripe-connection'
import { handleJustGivingRequest } from './giving/justgiving-routes'
import { justGivingAuthorizationUrl } from './giving/justgiving'
import type { JustGivingConnectionConfig } from './giving/justgiving-connection'

import type { ParticipationAssistantProvider } from './volunteer/participation-assistant'
import type { ReportExplanationProvider } from './volunteer/participation-explanation'
import { handleBackupAuthorizationRequest } from './backup/schedule-authorization-routes'
import { backupAuthorizationRoute, backupAuthorizationSchemaReady } from './backup/schedule-authorization-runtime'
import { handleCalendarOrganizerRequest } from './volunteer/calendar-organizer-routes'
import { calendarOrganizerRoute, calendarOrganizerSchemaReady, type CalendarOrganizerRuntime } from './volunteer/calendar-organizer-runtime'

export interface Stage0BackendResources {
  reportExplanation?: ReportExplanationProvider
  participationAssistant?: ParticipationAssistantProvider
  volunteerEmailAvailable?: boolean
  donor?: DonorRuntime
  recognitionEmailAvailable?: boolean
  db: D1Database
  email: Pick<SendEmail, 'send'>
  clock?: Clock
  ids?: Ids
  /** Trusted server profile registry only; this does not implement its lifecycle. */
  getSamlSettings?: SamlHttpDependencies['getSettings']
  /** Network seams are server-owned, never selected by HTTP fields or env flags. */
  providerFetch?: CustomFetch
  turnstileFetch?: SamlHttpDependencies['turnstileFetch']
  /** Trusted composition only, never from a request or ordinary feature flag. */
  password?: PasswordRuntime
  defer?: (work: Promise<unknown>) => void
  /** Trusted composition only. Absence leaves all Square routes unavailable. */
  square?: SquareConnectionConfig
  stripe?: StripeConnectionConfig
  justGiving?: JustGivingConnectionConfig
  calendarOrganizer?: CalendarOrganizerRuntime
  backupOwnerOrganizations?: ReadonlySet<string>
}
export interface Stage0Backend {
  fetch(request: Request, trustedIp: string): Promise<Response>
  browser(request: Request, trustedIp: string): Promise<Response>
  desktop(request: Request, trustedIp: string): Promise<Response>
}
type Kind = 'oidc' | 'saml' | 'passkey' | 'password' | 'recovery_codes' | 'recovery' | 'handoff' | 'session' | 'organization' | 'invitation' | 'staff' | 'square' | 'stripe' | 'justgiving' | 'volunteer-portal' | 'donor' | 'calendar-organizer' | 'backup-authorization'

function route(path: string, transport: Principal['transport']): Kind | null {
  if ((transport === 'browser' && path === '/api/v1/giving/connections/square/callback') || /^\/api\/v1\/organizations\/[^/]+\/giving\/connections\/square\/(status|preview|start|revoke|link|unlink)$/.test(path)) return 'square'
  if ((transport === 'browser' && path === '/api/v1/giving/connections/stripe/callback') || /^\/api\/v1\/organizations\/[^/]+\/giving\/connections\/stripe\/(status|preview|start|retire|link|unlink)$/.test(path)) return 'stripe'
  if ((transport === 'browser' && path === '/api/v1/giving/connections/justgiving/callback') || /^\/api\/v1\/organizations\/[^/]+\/giving\/connections\/justgiving\/(status|preview|start|retire)$/.test(path)) return 'justgiving'
  const calendarAction = calendarOrganizerRoute(path)?.action
  if (calendarAction && (calendarAction === 'native-entry' ? transport === 'desktop' : transport === 'browser')) return 'calendar-organizer'
  if (transport === 'browser') {
    if (backupAuthorizationRoute(path)) return 'backup-authorization'
    if (/^\/api\/v1\/volunteer\/(?:incidents|accommodations|support)(?:\/[^/]+)?$/.test(path)) return 'volunteer-portal'
    if (donorPath(path)) return 'donor'
    if (/^\/api\/v1\/volunteer\/(?:invitation\/(?:preview|accept)|placements(?:\/[^/]+\/hours)?|opportunities(?:\/[^/]+\/apply)?|applications)$/.test(path)) return 'volunteer-portal'
    if (/^\/api\/v1\/volunteer\/(?:group-bookings(?:\/[^/]+\/(?:release|increase|move)-request)?|group-signup\/(?:preview|request))$/.test(path)) return 'volunteer-portal'
    if (/^\/api\/v1\/volunteer\/(?:updates|placements\/[^/]+\/calendar|calendar-subscription(?:\/[^/]+\.ics)?)$/.test(path)) return 'volunteer-portal'
    if (path === '/api/v1/volunteer/email-preferences' || path === '/api/v1/volunteer/recognition-preference') return 'volunteer-portal'
    if (path === '/api/v1/volunteer/availability') return 'volunteer-portal'
    if (/^\/api\/v1\/auth\/oidc\/(google|microsoft)\/(start|link|recovery|callback)$/.test(path)
      || /^\/api\/v1\/auth\/(prelogin|enrollment(?:\/(contact|confirm))?)$/.test(path)) return 'oidc'
    if (/^\/api\/v1\/auth\/saml\/(start|link|callback|enrollment(?:\/(contact|confirm))?)$/.test(path)) return 'saml'
    if (path === '/api/v1/auth/passkeys') return 'passkey'
    if (/^\/api\/v1\/auth\/passkeys\/(register|login|step-up)\/(start|finish)$/.test(path)) return 'passkey'
    if (/^\/api\/v1\/auth\/password\/(login|signup|reset)\/(start|status|confirm|registration|proof|finish)$/.test(path)) return 'password'
    if (path === '/api/v1/auth/recovery/codes') return 'recovery_codes'
    if (path === '/api/v1/auth/recovery/consume') return 'recovery'
    if (path === '/api/v1/auth/desktop/approve') return 'handoff'
    if (path === '/api/v1/auth/session/rotate') return 'session'
  } else if (/^\/api\/v1\/auth\/desktop\/(requests|exchange)$/.test(path)) return 'handoff'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/volunteer-support(?:\/[^/]+)?$/.test(path)) return 'volunteer-portal'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/(?:incidents(?:\/[^/]+(?:\/review)?)?|accommodations(?:\/[^/]+(?:\/respond)?)?)$/.test(path)) return 'volunteer-portal'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/staff-continuity$/.test(path)) return 'staff'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/(?:volunteer-invitations|volunteer-recruitment\/[^/]+\/(?:overview|listing|form|decision))$/.test(path)) return 'volunteer-portal'
  if (path === '/api/v1/me' || /^\/api\/v1\/auth\/(logout|logout-all)$/.test(path)) return 'session'
  if (/^\/api\/v1\/invitations\/(preview|accept)$/.test(path)
    || /^\/api\/v1\/organizations\/[^/]+\/invitations(?:\/[^/]+(?:\/(resend|revoke))?)?$/.test(path)) return 'invitation'
  if (/^\/api\/v1\/organizations\/[^/]+\/(memberships(?:\/[^/]+(?:\/(grants|volunteer-grants|revoke))?)?|ownership-transfer(?:\/[^/]+(?:\/(accept|revoke))?)?)$/.test(path)) return 'staff'
  if (/^\/api\/v1\/organizations\/[^/]+\/giving(?:\/[^/]+\/end)?$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/event-drafts$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteers(?:\/[^/]+)?$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-readiness(?:\/(?:decision|evidence))?$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-hours(?:\/[^/]+\/(?:review|history|clarification))?$/.test(path)) return 'organization'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/volunteer-groups\/[^/]+(?:\/[^/]+\/(?:assign|admit|release|release-decision|increase-decision|move-decision|leader|signup-link|revoke-signup-link))?$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-(?:service-history|participation-report(?:\/(?:explain|assistant))?)$/.test(path)) return 'organization'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/volunteer-recognition\/[^/]+$/.test(path)) return 'organization'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/volunteer-documents\/[^/]+(?:\/[^/]+(?:\/acknowledge)?)?$/.test(path)) return 'organization'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/volunteer-series(?:\/[^/]+\/reschedule)?$/.test(path)) return 'organization'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/volunteer-imports\/(?:preview|commit)$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-corrections(?:\/[^/]+\/resolve)?$/.test(path)) return 'organization'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/volunteer-occurrences\/[^/]+\/availability$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-occurrences\/[^/]+(?:\/(?:roster|roles|publish))?$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-occurrences\/[^/]+\/roles\/[^/]+\/criteria$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-occurrences\/[^/]+\/waitlist$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-waitlist\/[^/]+\/(?:offers|withdraw)$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-offers\/[^/]+\/(?:confirm|withdraw)$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-schedule$/.test(path)) return 'organization'
  if (transport === 'desktop' && /^\/api\/v1\/organizations\/[^/]+\/group-signup-policy$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-walk-ins$/.test(path)) return 'organization'
  if (/^\/api\/v1\/organizations\/[^/]+\/volunteer-assignments(?:\/[^/]+\/(?:check-(?:in|out)|hours|cancel|corrections|presence))?$/.test(path)) return 'organization'
  if (path === '/api/v1/organizations' || path === '/api/v1/me/organizations'
    || /^\/api\/v1\/organizations\/[^/]+(?:\/(programs|locations)(?:\/[^/]+)?|\/(policies|audit))?$/.test(path)) return 'organization'
  return null
}

function admissionKey(input: unknown): Uint8Array {
  try {
    if (typeof input !== 'string' || !secretPattern.test(input)) throw new Error()
    const bytes = Uint8Array.from(atob(input.replaceAll('-', '+').replaceAll('_', '/')+'='), value => value.charCodeAt(0))
    const canonical = encodeBase64Url(bytes)
    if (bytes.length !== 32 || canonical !== input) throw new Error()
    return bytes
  } catch { throw new Stage0Error('configuration') }
}

/** Internal hosted composition only. Importing or constructing this object does
 * not register a public route. The future Worker must choose a fixed entry point
 * and supply its edge-owned IP. Never choose transport from headers, JSON, query
 * parameters or the presence/absence of credentials. Public rollout stays gated.
 */
export function createStage0Backend(bindings: Record<string, unknown>, resources: Stage0BackendResources): Readonly<Stage0Backend> {
  const config = Object.freeze(loadStage0Config(bindings))
  const budgetKey = admissionKey(bindings.AUTH_ADMISSION_KEY)
  if (resources.square) {
    const square=resources.square
    try {
      if (new URL(square.provider.redirectUri).origin !== config.origin || (config.environment === 'development' ? square.provider.environment !== 'sandbox' : config.environment === 'production' ? square.provider.environment !== 'production' : true)
        || !(square.keyMaterial instanceof Uint8Array) || square.keyMaterial.length !== 32 || square.keyMaterial.every((byte,index)=>byte===budgetKey[index]) || !/^[A-Za-z0-9_-]{1,100}$/.test(square.keyVersion)) throw new Error()
      squareAuthorizationUrl(square.provider,'validation-state-only-000000000000000000')
    } catch { throw new Stage0Error('configuration') }
  }
  // Snapshot trusted configuration so later mutation of the resources object
  // cannot switch provider endpoints or encryption keys during a request.
  const square = resources.square ? { provider:Object.freeze({...resources.square.provider}), keyVersion:resources.square.keyVersion, keyMaterial:Uint8Array.from(resources.square.keyMaterial), fetcher:resources.square.fetcher } : undefined
  if (resources.stripe) {
    const stripe=resources.stripe
    try {
      if (new URL(stripe.provider.redirectUri).origin!==config.origin || (config.environment==='development'?stripe.provider.livemode:config.environment==='production'?!stripe.provider.livemode:true) || !(stripe.keyMaterial instanceof Uint8Array) || stripe.keyMaterial.length!==32 || stripe.keyMaterial.every((byte,index)=>byte===budgetKey[index]) || (square && stripe.keyMaterial.every((byte,index)=>byte===square.keyMaterial[index])) || !/^[A-Za-z0-9_-]{1,100}$/.test(stripe.keyVersion))throw new Error()
      stripeAuthorizationUrl(stripe.provider,stripe.installLink,'A'.repeat(43))
    } catch {throw new Stage0Error('configuration')}
  }
  const stripe=resources.stripe?{provider:Object.freeze({...resources.stripe.provider}),installLink:resources.stripe.installLink,keyVersion:resources.stripe.keyVersion,keyMaterial:Uint8Array.from(resources.stripe.keyMaterial),fetcher:resources.stripe.fetcher}:undefined
  if(resources.justGiving){
    const candidate=resources.justGiving
    try {
      if(new URL(candidate.provider.redirectUri).origin!==config.origin || (config.environment==='development'?(candidate.provider.host!=='development'||candidate.provider.realm!=='staging'):config.environment==='production'?(candidate.provider.host!=='production'||candidate.provider.realm!=='production'):true) || !(candidate.keyMaterial instanceof Uint8Array) || candidate.keyMaterial.length!==32 || candidate.keyMaterial.every((byte,index)=>byte===budgetKey[index]) || (square && candidate.keyMaterial.every((byte,index)=>byte===square.keyMaterial[index])) || (stripe && candidate.keyMaterial.every((byte,index)=>byte===stripe.keyMaterial[index])) || !/^[A-Za-z0-9_-]{1,100}$/.test(candidate.keyVersion))throw new Error()
      justGivingAuthorizationUrl(candidate.provider,'A'.repeat(43))
    }catch{throw new Stage0Error('configuration')}
  }
  const justGiving=resources.justGiving?{provider:Object.freeze({...resources.justGiving.provider}),keyVersion:resources.justGiving.keyVersion,keyMaterial:Uint8Array.from(resources.justGiving.keyMaterial),fetcher:resources.justGiving.fetcher}:undefined
  const candidate = resources.password
  let password: { setup: OpaqueSetup; ticketKey: Uint8Array; server: SignupOpaqueServer } | null = null
  if (candidate) {
    if (candidate.environment !== config.environment || !(candidate.ticketKey instanceof Uint8Array) || candidate.ticketKey.byteLength !== 32
      || candidate.ticketKey.every((byte, index) => byte === budgetKey[index]) || !candidate.server
      || typeof candidate.server.startLogin !== 'function' || typeof candidate.server.finishLogin !== 'function' || typeof candidate.server.createRegistrationResponse !== 'function') throw new Stage0Error('configuration')
    const setup = Object.freeze({ ...candidate.setup }); validateOpaqueSetup(setup)
    const server = Object.freeze({ startLogin: candidate.server.startLogin.bind(candidate.server), finishLogin: candidate.server.finishLogin.bind(candidate.server),
      createRegistrationResponse: candidate.server.createRegistrationResponse.bind(candidate.server) })
    password = { setup, ticketKey: Uint8Array.from(candidate.ticketKey), server }
  }
  const backupOwnerOrganizations = new Set(resources.backupOwnerOrganizations)
  const db = resources.db
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') throw new Stage0Error('configuration')
  const mailer = createAuthMailer(config, resources.email)
  const getSettings = createOidcSettingsResolver(db, bindings)
  const clock = Object.freeze({ now: resources.clock ? resources.clock.now.bind(resources.clock) : () => Date.now() })
  const ids = Object.freeze({ next: resources.ids ? resources.ids.next.bind(resources.ids) : () => crypto.randomUUID() })
  const { providerFetch, turnstileFetch } = resources
  const getSamlSettings = resources.getSamlSettings ?? createSamlSettingsResolver(db, bindings)
  const getSamlSettingsByEmail = createSamlEmailResolver(bindings, getSamlSettings)
  const turnstileSecret = bindings.TURNSTILE_SECRET_KEY as string

  // Presence is a runtime fail-closed guard, not a substitute for the reviewed
  // migration manifest, backup, exact-schema audit or rollout verification.
  async function passwordReady(): Promise<boolean> {
    if (!password) return false
    const required = [
      'table:password_credential_records', 'table:password_credential_active', 'table:password_credential_events', 'table:password_registration_transactions',
      'table:password_login_transactions', 'table:password_signup_transactions', 'table:password_reset_transactions', 'table:password_reset_events',
      'table:account_usernames', 'trigger:account_username_no_update', 'trigger:account_username_no_delete',
      'trigger:password_credential_record_no_update', 'trigger:password_credential_record_no_delete', 'trigger:password_credential_active_initial',
      'trigger:password_credential_active_version', 'trigger:password_credential_active_no_delete', 'trigger:password_credential_event_no_update',
      'trigger:password_credential_event_no_delete', 'trigger:password_registration_immutable', 'trigger:password_login_immutable', 'trigger:password_signup_immutable',
      'trigger:password_reset_immutable', 'trigger:password_reset_events_no_update', 'trigger:password_reset_events_no_delete',
    ]
    try {
      const result = await db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type||':'||name IN (${required.map(() => '?').join(',')})`).bind(...required).first<{ n: number }>()
      return result?.n === required.length
    } catch { return false }
  }

  async function serve(transport: Principal['transport'], request: Request, trustedIp: string): Promise<Response> {
    const ctx: RequestContext = { db, config, clock, ids, mailer, requestId: crypto.randomUUID(), defer: resources.defer }
    let response: Response
    try {
      // A server input is required even for reads: do not silently collapse a
      // missing edge address into one shared quota or trust forwarded headers.
      if (typeof trustedIp !== 'string' || !trustedIp || trustedIp.length > 64 || !/^[a-fA-F0-9:.]+$/.test(trustedIp)) throw new Stage0Error('configuration')
      const url = new URL(request.url)
      if (url.origin !== config.origin) throw new Stage0Error('forbidden')
      const kind = route(url.pathname, transport)
      if (!kind) throw new Stage0Error('not_found')
      if (kind === 'calendar-organizer' && (!resources.calendarOrganizer || !await calendarOrganizerSchemaReady(db))) throw new Stage0Error('not_found')
      const callbackQuery = (kind === 'oidc' || kind === 'square' || kind === 'stripe' || kind === 'justgiving' || kind === 'calendar-organizer') && url.pathname.endsWith('/callback') && request.method === 'GET'
      const supportQuery = transport === 'desktop' && kind === 'volunteer-portal'
        && /^\/api\/v1\/organizations\/[^/]+\/volunteer-support(?:\/[^/]+)?$/.test(url.pathname)
      const queryAllowed = callbackQuery || request.method === 'GET' && (kind === 'organization' || supportQuery)
      if (url.hash || (url.search && !queryAllowed)) throw new Stage0Error('invalid_input')
      const admission = { budgetKey, trustedIp }
      switch (kind) {
        case 'oidc': response = await handleOidcRequest(ctx, request, { ...admission, turnstileSecret, turnstileSiteKey: typeof bindings.TURNSTILE_SITE_KEY === 'string' ? bindings.TURNSTILE_SITE_KEY : undefined, passwordEnabled: url.pathname === '/api/v1/auth/prelogin' && await passwordReady(), getSettings, providerFetch, turnstileFetch }); break
        case 'saml': response = await handleSamlRequest(ctx, request, { ...admission, turnstileSecret, getSettings: getSamlSettings, getSettingsByEmail: getSamlSettingsByEmail, turnstileFetch }); break
        case 'passkey': response = await handlePasskeyRequest(ctx, request, { ...admission, turnstileSecret, turnstileFetch }); break
        case 'password':
          if (!password || !await passwordReady()) throw new Stage0Error('not_found')
          response = await handlePasswordRequest(ctx, request, { ...admission, ...password, turnstileSecret, turnstileFetch }); break
        case 'recovery_codes': response = await handleRecoveryCodeRequest(ctx, request); break
        case 'recovery': response = await handleRecoveryRequest(ctx, request, admission); break
        case 'handoff': response = await handleDesktopAuthRequest(ctx, request, trustedIp, budgetKey); break
        case 'session': response = await handleSessionRequest(ctx, request, transport); break
        case 'volunteer-portal': response = await handleVolunteerPortal(ctx, request, transport, resources.volunteerEmailAvailable, resources.recognitionEmailAvailable); break
        case 'donor': response = await handleDonorRequest(ctx, request, resources.donor); break
        case 'organization': response = await handleOrganizationRequest(ctx, request, transport, resources.reportExplanation, resources.participationAssistant, resources.recognitionEmailAvailable); break
        case 'invitation': response = await handleStaffInvitationRequest(ctx, request, transport, admission); break
        case 'staff': response = await handleStaffAccessRequest(ctx, request, transport); break
        case 'square':
          if (!square) throw new Stage0Error('not_found')
          response = await handleSquareRequest(ctx, request, transport, square); break
        case 'stripe':
          if (!stripe) throw new Stage0Error('not_found')
          response = await handleStripeRequest(ctx, request, transport, stripe); break
        case 'justgiving':
          if (!justGiving) throw new Stage0Error('not_found')
          response = await handleJustGivingRequest(ctx, request, transport, justGiving); break
        case 'backup-authorization':
          if (!backupOwnerOrganizations.has(backupAuthorizationRoute(url.pathname)!.organizationId) ||
              !await backupAuthorizationSchemaReady(db)) throw new Stage0Error('not_found')
          response = await handleBackupAuthorizationRequest(ctx, request, backupOwnerOrganizations); break
        case 'calendar-organizer':
          response = await handleCalendarOrganizerRequest(ctx, request, resources.calendarOrganizer!, getSettings); break
      }
    } catch (error) {
      const safe = error instanceof Stage0Error ? error : new Stage0Error('configuration')
      response = authResponse(ctx, { error: safe.code }, safe.status)
    }
    // Preserve every Set-Cookie from the responsible adapter. Standardize policy
    // in place; rebuilding a header record can fold independent flow cookies.
    applyPrivateResponseHeaders(response.headers, ctx.requestId)
    return response
  }
  const backend: Stage0Backend = {
    browser: (request, trustedIp) => serve('browser', request, trustedIp),
    desktop: (request, trustedIp) => serve('desktop', request, trustedIp),
    fetch(request, trustedIp) {
      const url = new URL(request.url)
      // The shared adapters retain their canonical internal paths. Only this
      // fixed native namespace maps them to bearer transport at the server edge.
      if (url.pathname.startsWith('/api/v1/native/')) {
        const canonical = '/api/v1/'+url.pathname.slice('/api/v1/native/'.length)
        const kind = route(canonical, 'desktop')
        if (kind && kind !== 'handoff') {
          url.pathname = canonical
          return serve('desktop', new Request(url, request), trustedIp)
        }
        return serve('desktop', request, trustedIp)
      }
      // Creation/exchange have always used these distinct native-only paths;
      // approval remains an ordinary browser cookie + CSRF operation.
      const native = /^\/api\/v1\/auth\/desktop\/(requests|exchange)$/.test(url.pathname)
      return serve(native ? 'desktop' : 'browser', request, trustedIp)
    },
  }
  return Object.freeze(backend)
}
