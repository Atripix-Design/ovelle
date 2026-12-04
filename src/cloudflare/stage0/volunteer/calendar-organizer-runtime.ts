import type { CustomFetch } from 'openid-client'
import type { D1Database } from '@cloudflare/workers-types'
import { secretPattern } from '../auth/secrets'
import { encodeBase64Url } from '../domain/base64url'
import type { CalendarProvider } from './calendar-invitation-provider'
import type { CalendarGrantVault } from './calendar-organizer-vault'

export type CalendarOrganizerProviderSettings = Readonly<{
  provider: CalendarProvider; identityConnectionId: string; clientId: string; clientSecret: string; version: number; vault: CalendarGrantVault
  fetcher?: CustomFetch; calendarFetch?: typeof fetch
}>
export type CalendarOrganizerRuntime = Readonly<{
  organizations: ReadonlySet<string>
  providers: Readonly<Partial<Record<CalendarProvider, CalendarOrganizerProviderSettings>>>
}>
type Route = { action: 'directory' } | { action: 'callback'; provider: CalendarProvider }
  | { action: 'start' | 'calendars' | 'select'; organizationId: string; provider: CalendarProvider }
  | { action: 'status' | 'enable' | 'drain' | 'consent' | 'native-entry'; organizationId: string }
const callbackPrefix = '/api/v1/volunteer/calendar-organizer/oauth'
const organizationIdPattern = /^[A-Za-z0-9_-]{1,128}$/

export const calendarOrganizerCallbackPath = (provider: CalendarProvider) => `${callbackPrefix}/${provider}/callback`
export function calendarOrganizerRoute(path: string): Route | null {
  if (path === '/api/v1/me/calendar-organizer') return { action: 'directory' }
  const nativeEntry = /^\/api\/v1\/(?:native\/)?organizations\/([A-Za-z0-9_-]{1,128})\/calendar-settings$/.exec(path)
  if (nativeEntry) return { action: 'native-entry', organizationId: nativeEntry[1] }
  for (const provider of ['google', 'microsoft'] as const) {
    if (path === calendarOrganizerCallbackPath(provider)) return { action: 'callback', provider }
  }
  const owner = /^\/api\/v1\/organizations\/([A-Za-z0-9_-]{1,128})\/calendar-organizer\/(?:(google|microsoft)\/(start|calendars|select)|(status|enable|drain))$/.exec(path)
  if (owner) return owner[2]
    ? { organizationId: owner[1], provider: owner[2] as CalendarProvider, action: owner[3] as 'start' | 'calendars' | 'select' }
    : { organizationId: owner[1], action: owner[4] as 'status' | 'enable' | 'drain' }
  const volunteer = /^\/api\/v1\/volunteer\/organizations\/([A-Za-z0-9_-]{1,128})\/calendar-invitation-consent$/.exec(path)
  return volunteer ? { organizationId: volunteer[1], action: 'consent' } : null
}

function values(value: unknown, pattern: RegExp, maximum: number) {
  if (typeof value !== 'string' || value.length > maximum) return null
  const fields = value.split(',').map(field => field.trim())
  if (!fields.every(field => pattern.test(field)) || new Set(fields).size !== fields.length) return null
  return fields
}

function key(value: unknown) {
  if (typeof value !== 'string' || !secretPattern.test(value)) return null
  const material = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
  return material.length === 32 && encodeBase64Url(material) === value ? material : null
}

/** Configuration failures leave this feature closed independently of sign-in.
 * Calendar redirects and scopes remain bound to the registered OAuth clients. */
export function calendarOrganizerRuntime(bindings: Record<string, unknown>): CalendarOrganizerRuntime | undefined {
  if (bindings.CALENDAR_ORGANIZER_ENABLED !== 'true') return undefined
  const organizations = values(bindings.CALENDAR_ORGANIZER_ORGANIZATIONS, organizationIdPattern, 4096)
  const names = values(bindings.CALENDAR_ORGANIZER_PROVIDERS, /^(google|microsoft)$/, 32) as CalendarProvider[] | null
  const keyMaterial = key(bindings.CALENDAR_ORGANIZER_VAULT_KEY)
  const keyVersion = bindings.CALENDAR_ORGANIZER_VAULT_KEY_VERSION
  if (!organizations || !names || !keyMaterial || typeof keyVersion !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(keyVersion)
    || bindings.CALENDAR_ORGANIZER_VAULT_KEY === bindings.AUTH_ADMISSION_KEY) return undefined
  const vault = Object.freeze({ keyVersion, keyMaterial })
  const providers: Partial<Record<CalendarProvider, CalendarOrganizerProviderSettings>> = {}
  for (const provider of names) {
    const prefix = provider === 'google' ? 'AUTH_GOOGLE_' : 'AUTH_MICROSOFT_'
    const clientId = bindings[prefix + 'CLIENT_ID'], clientSecret = bindings[prefix + 'CLIENT_SECRET']
    const identityConnectionId = bindings[prefix + 'CONNECTION_ID'], rawVersion = bindings[prefix + 'CONNECTION_VERSION']
    if (typeof identityConnectionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(identityConnectionId)
      || typeof clientId !== 'string' || !/^[\x21-\x7e]{1,1024}$/.test(clientId)
      || typeof clientSecret !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(clientSecret)
      || typeof rawVersion !== 'string' || !/^[1-9]\d{0,15}$/.test(rawVersion) || !Number.isSafeInteger(Number(rawVersion))) return undefined
    providers[provider] = Object.freeze({ provider, identityConnectionId, clientId, clientSecret, version: Number(rawVersion), vault })
  }
  return Object.freeze({ organizations: new Set(organizations), providers: Object.freeze(providers) })
}

/** HTTP and cron both fail closed until the full calendar schema is present. */
export async function calendarOrganizerSchemaReady(db: D1Database) {
  try {
    const row = await db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN
      ('volunteer_calendar_organizers','volunteer_calendar_invitation_deliveries','volunteer_calendar_invitation_consents',
        'volunteer_calendar_oauth_transactions','volunteer_calendar_pending_grants','volunteer_calendar_organizer_credentials',
        'volunteer_calendar_dispatch')`).first<number>('n')
    return row === 7
  } catch { return false }
}
