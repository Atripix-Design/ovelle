import { authenticateRequest } from '../auth/http'
import type { OidcProvider, OidcSettings } from '../auth/oidc/protocol'
import { secretPattern } from '../auth/secrets'
import type { RequestContext } from '../contracts'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { boundedJsonBody } from '../http/body'
import { readUniqueCookie } from '../http/cookies'
import { applyPrivateResponseHeaders, authResponse } from '../http/response'
import { getCalendarInvitationConsent, getCalendarOrganizerStatus, listCalendarOrganizerOrganizations, setCalendarInvitationConsent, setCalendarOrganizerEnabled } from './calendar-organizer'
import { beginCalendarOrganizerOAuth, completeCalendarOrganizerOAuth, listCalendarOrganizerChoices, selectCalendarOrganizer } from './calendar-organizer-oauth'
import { calendarOrganizerRoute, type CalendarOrganizerRuntime } from './calendar-organizer-runtime'

type CookiePurpose = 'binding' | 'pending'
function cookieName(ctx: RequestContext, purpose: CookiePurpose) {
  const prefix = ctx.config.environment === 'local' ? 'ovelle_local_' : '__Host-ovelle_'
  return `${prefix}calendar_organizer_${purpose}`
}
function cookie(ctx: RequestContext, purpose: CookiePurpose, value: string, seconds: number) {
  return `${cookieName(ctx, purpose)}=${value}; Path=/; HttpOnly;${ctx.config.environment === 'local' ? '' : ' Secure;'} SameSite=${purpose === 'binding' ? 'Lax' : 'Strict'}; Max-Age=${Math.max(0, seconds)}`
}
function readCookie(ctx: RequestContext, request: Request, purpose: CookiePurpose) {
  const value = readUniqueCookie(request, cookieName(ctx, purpose))
  if (!secretPattern.test(value)) throw new Stage0Error('unauthenticated')
  return value
}

/** This adapter accepts browser auth only. Provider credentials and grant
 * handles stay server-side or in a dedicated HttpOnly cookie. */
export async function handleCalendarOrganizerRequest(ctx: RequestContext, request: Request, runtime: CalendarOrganizerRuntime,
  getOidcSettings: (provider: OidcProvider) => Promise<OidcSettings>) {
  const url = new URL(request.url)
  if (url.origin !== ctx.config.origin) return authResponse(ctx, { error: 'forbidden' }, 403)
  const route = calendarOrganizerRoute(url.pathname)
  if (!route || ('organizationId' in route && !runtime.organizations.has(route.organizationId))) {
    return authResponse(ctx, { error: 'not_found' }, 404)
  }
  const provider = 'provider' in route ? runtime.providers[route.provider] : undefined
  if ('provider' in route && !provider) return authResponse(ctx, { error: 'not_found' }, 404)
  const methods = route.action === 'consent' ? ['GET', 'POST']
    : route.action === 'callback' || route.action === 'status' || route.action === 'directory' || route.action === 'native-entry' ? ['GET'] : ['POST']
  if (!methods.includes(request.method)) return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: methods.join(', ') })
  const verifyProvider = async () => {
    if (!provider) return
    const current = await getOidcSettings(provider.provider)
    if (current.provider !== provider.provider || current.connectionId !== provider.identityConnectionId
      || current.clientId !== provider.clientId || current.connectionVersion !== provider.version) throw new Stage0Error('configuration')
  }

  if (route.action === 'callback') {
    try {
      if (request.url.length > 8192 || request.headers.has('Authorization')
        || (request.headers.has('Origin') && request.headers.get('Origin') !== ctx.config.origin)
        || (request.headers.has('Sec-Fetch-Mode') && request.headers.get('Sec-Fetch-Mode') !== 'navigate')
        || (request.headers.has('Sec-Fetch-Dest') && request.headers.get('Sec-Fetch-Dest') !== 'document')) throw new Stage0Error('forbidden')
      await verifyProvider()
      const outcome = await completeCalendarOrganizerOAuth(ctx, provider!, url, readCookie(ctx, request, 'binding'), runtime.organizations)
      const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8' })
      headers.append('Set-Cookie', cookie(ctx, 'binding', '', 0))
      headers.append('Set-Cookie', cookie(ctx, 'pending', outcome.grantId, Math.floor((outcome.expiresAt - ctx.clock.now()) / 1000)))
      applyPrivateResponseHeaders(headers, ctx.requestId)
      const organization = encodeURIComponent(outcome.organizationId)
      return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Ovelle calendar</title><main><h1>Calendar authorization saved</h1><p><a href="/account/calendar?organization=${organization}&amp;provider=${route.provider}">Choose a calendar in Ovelle</a></p></main></html>`, { headers })
    } catch {
      return authResponse(ctx, { error: 'calendar_authorization_failed' }, 400)
    }
  }

  try {
    if (url.search || url.hash) throw new Stage0Error('invalid_input')
    // The native route reports only whether the browser entry can be shown.
    // Organizer state, preferences and OAuth still require browser auth.
    const principal = await authenticateRequest(ctx, request, route.action === 'native-entry' ? 'desktop' : 'browser')
    await verifyProvider()
    const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
    if (route.action === 'directory') return authResponse(ctx, {
      ...await listCalendarOrganizerOrganizations(command, runtime.organizations), providers: Object.keys(runtime.providers),
    })
    const organizationId = route.organizationId
    if (route.action === 'native-entry') {
      const { organizations } = await listCalendarOrganizerOrganizations(command, new Set([organizationId]))
      return organizations.length ? authResponse(ctx, { available: true }) : authResponse(ctx, { error: 'not_found' }, 404)
    }
    if (route.action === 'status') return authResponse(ctx, await getCalendarOrganizerStatus(command, organizationId))
    if (route.action === 'consent' && request.method === 'GET') {
      return authResponse(ctx, await getCalendarInvitationConsent(command, organizationId))
    }
    const fields = route.action === 'consent' ? ['enabled'] : route.action === 'select' ? ['calendarId'] : []
    const body = exactObject(await boundedJsonBody(request, 4096), fields, true)
    switch (route.action) {
      case 'start': {
        const started = await beginCalendarOrganizerOAuth(ctx, principal, organizationId, provider!)
        const headers = new Headers({ 'Set-Cookie': cookie(ctx, 'binding', started.browserBinding, 300) })
        headers.append('Set-Cookie', cookie(ctx, 'pending', '', 0))
        return authResponse(ctx, { authorizationUrl: started.authorizationUrl }, 200, headers)
      }
      case 'calendars':
        return authResponse(ctx, await listCalendarOrganizerChoices(ctx, principal, organizationId, provider!, readCookie(ctx, request, 'pending')))
      case 'select': {
        if (typeof body.calendarId !== 'string') throw new Stage0Error('invalid_input')
        const selected = await selectCalendarOrganizer(ctx, principal, organizationId, provider!, readCookie(ctx, request, 'pending'), body.calendarId)
        return authResponse(ctx, selected, 200, { 'Set-Cookie': cookie(ctx, 'pending', '', 0) })
      }
      case 'enable':
      case 'drain':
        await setCalendarOrganizerEnabled(command, organizationId, route.action === 'enable', Object.values(runtime.providers))
        return authResponse(ctx, null, 204)
      case 'consent':
        if (typeof body.enabled !== 'boolean') throw new Stage0Error('invalid_input')
        await setCalendarInvitationConsent(command, organizationId, body.enabled)
        return authResponse(ctx, { enabled: body.enabled })
    }
  } catch (error) {
    const safe = error instanceof Stage0Error ? error : new Stage0Error('configuration')
    return authResponse(ctx, { error: safe.code }, safe.status)
  }
}
