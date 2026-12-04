import { CalendarProviderError, type CalendarProvider } from './calendar-invitation-provider'
import { isCalendarToken } from './calendar-organizer-vault'

const googleWrite = 'https://www.googleapis.com/auth/calendar.events.owned'
const googleList = 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
const graphWrite = 'https://graph.microsoft.com/Calendars.ReadWrite'
const consumerTenant = '9188040d-6c67-4c5b-b112-36a304b66dad'
const tenantPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const calendarAuthorizationScopes = {
  google: `openid ${googleList} ${googleWrite}`,
  microsoft: `openid profile offline_access ${graphWrite}`,
}

export function hasCalendarScopes(provider: CalendarProvider, raw: unknown, requireList: boolean) {
  const scopes = scopeSet(raw)
  return scopes !== null && sufficientScopes(provider, scopes, requireList)
}

function scopeSet(raw: unknown) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096) return null
  try {
    return new Set(raw.trim().split(/\s+/u).map(scope => decodeURIComponent(scope)))
  } catch { return null }
}

function sufficientScopes(provider: CalendarProvider, scopes: Set<string>, requireList: boolean) {
  if (provider === 'google') return scopes.has(googleWrite) && (!requireList || scopes.has(googleList))
  const normalized = new Set(Array.from(scopes, scope => scope.toLowerCase()))
  return normalized.has(graphWrite.toLowerCase()) || normalized.has('calendars.readwrite')
}

async function tokenResponse(response: Response) {
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new CalendarProviderError('retryable')
  }
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > 65_536) throw new CalendarProviderError('retryable')
      parts.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const part of parts) { bytes.set(part, offset); offset += part.length }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CalendarProviderError('retryable')
    return parsed as Record<string, unknown>
  } catch { throw new CalendarProviderError('retryable') } finally { await reader.cancel() }
}

type Settings = { provider: CalendarProvider; tenantId: string | null; clientId: string; clientSecret: string; fetcher?: typeof fetch }
type Refresh = { state: 'revoked' } | { state: 'authorized'; accessToken: string; refreshToken: string; expiresIn: number }

/** The provider's response body and credentials never appear in thrown errors. */
export async function refreshCalendarOrganizerToken(settings: Settings, refreshToken: string): Promise<Refresh> {
  const google = settings.provider === 'google'
  const tenant = settings.tenantId?.toLowerCase() ?? null
  if ((!google && (!tenant || !tenantPattern.test(tenant))) || (google && tenant !== null)) throw new CalendarProviderError('invalid')
  const endpoint = google ? 'https://oauth2.googleapis.com/token'
    : `https://login.microsoftonline.com/${tenant === consumerTenant ? 'consumers' : tenant}/oauth2/v2.0/token`
  const body = new URLSearchParams({
    grant_type: 'refresh_token', refresh_token: refreshToken, client_id: settings.clientId, client_secret: settings.clientSecret,
    ...(!google ? { scope: `offline_access ${graphWrite}` } : {}),
  })
  let response: Response
  try {
    response = await (settings.fetcher ?? fetch)(endpoint, { method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(8_000) })
  } catch { throw new CalendarProviderError('retryable') }
  if (response.redirected || (response.status >= 300 && response.status < 400) || response.status === 429 || response.status >= 500) {
    throw new CalendarProviderError('retryable')
  }
  const token = await tokenResponse(response)
  if (response.status === 400 && token.error === 'invalid_grant') return { state: 'revoked' }
  if (!response.ok || typeof token.token_type !== 'string' || token.token_type.toLowerCase() !== 'bearer'
    || !isCalendarToken(token.access_token) || typeof token.expires_in !== 'number' || !Number.isSafeInteger(token.expires_in)
    || token.expires_in < 1 || token.expires_in > 86_400
    || (token.refresh_token !== undefined && !isCalendarToken(token.refresh_token))) throw new CalendarProviderError('retryable')
  // During initial enrollment the allowed scope was checked explicitly.
  // A missing refresh scope preserves it. An explicit loss blocks delivery.
  if (token.scope !== undefined) {
    const scopes = scopeSet(token.scope)
    if (!scopes) throw new CalendarProviderError('retryable')
    if (!sufficientScopes(settings.provider, scopes, false)) return { state: 'revoked' }
  }
  return { state: 'authorized', accessToken: token.access_token, refreshToken: token.refresh_token ?? refreshToken, expiresIn: token.expires_in }
}
