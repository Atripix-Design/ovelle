import { browserRequestOptions } from './browser-account-client'

export type CalendarProvider = 'google' | 'microsoft'
type OrganizerState = 'unconfigured' | 'inactive' | 'active' | 'draining' | 'drained' | 'authorization_lost'
export type OrganizerStatus = { state: OrganizerState; outstanding: boolean }
type CalendarOrganization = { id: string; name: string }
export type OrganizerDirectory = { organizations: CalendarOrganization[]; verified: boolean; providers: CalendarProvider[] }
export type OrganizerCalendar = { id: string; name: string; primary?: boolean }

export class CalendarOrganizerRequestError extends Error {
  readonly status: number
  constructor(status: number) { super('Calendar organizer request unavailable'); this.status = status }
}

export const calendarOrganizerSettingsPath = '/account/calendar'
const identifier = /^[A-Za-z0-9_-]{1,128}$/
const providerName = (value: unknown): value is CalendarProvider => value === 'google' || value === 'microsoft'
const providerEndpoints = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
}
const organizerStates: readonly OrganizerState[] = ['unconfigured', 'inactive', 'active', 'draining', 'drained', 'authorization_lost']

async function request<Result>(path: string, post?: { csrf: string; data?: object }): Promise<Result> {
  const response = await fetch(`/api/v1${path}`, post ? {
    ...browserRequestOptions,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': post.csrf },
    body: JSON.stringify(post.data ?? {}),
  } : browserRequestOptions)
  if (!response.ok) throw new CalendarOrganizerRequestError(response.status)
  if (response.status === 204) return undefined as Result
  return await response.json() as Result
}

function organizerPath(organization: string) {
  if (!identifier.test(organization)) throw new Error('Invalid calendar organization')
  return `/organizations/${encodeURIComponent(organization)}/calendar-organizer`
}

export function calendarSettingsOrganization(search: string) {
  const organization = new URLSearchParams(search).get('organization')
  return organization && identifier.test(organization) ? organization : null
}

export function calendarSettingsFor(organization: string | null) {
  return organization && identifier.test(organization)
    ? `${calendarOrganizerSettingsPath}?${new URLSearchParams({ organization })}` : calendarOrganizerSettingsPath
}

export function calendarPasskeyPath(organization: string) {
  return `/account?${new URLSearchParams({ purpose: 'calendar', organization })}`
}

export function calendarSelectionReturn(search: string) {
  const query = new URLSearchParams(search)
  const organization = query.get('organization'), provider = query.get('provider')
  return organization && identifier.test(organization) && providerName(provider) ? { organization, provider } : null
}

export async function organizerDirectory(): Promise<OrganizerDirectory | null> {
  try {
    const value = await request<OrganizerDirectory>('/me/calendar-organizer')
    if (!Array.isArray(value.organizations) || !value.organizations.every(({ id, name }) => identifier.test(id) && typeof name === 'string') ||
      !Array.isArray(value.providers) || !value.providers.every(providerName) || typeof value.verified !== 'boolean') throw new Error('Invalid calendar directory')
    return value
  } catch (error) {
    if (error instanceof CalendarOrganizerRequestError && error.status === 404) return null
    throw error
  }
}

export async function organizerStatus(organization: string) {
  const status = await request<OrganizerStatus>(`${organizerPath(organization)}/status`)
  if (!organizerStates.includes(status.state) || typeof status.outstanding !== 'boolean') throw new Error('Invalid calendar status')
  return status
}

export async function startOrganizerAuthorization(organization: string, provider: CalendarProvider, csrf: string, origin: string) {
  const { authorizationUrl } = await request<{ authorizationUrl: string }>(`${organizerPath(organization)}/${provider}/start`, { csrf })
  const url = new URL(authorizationUrl)
  const callback = `${origin}/api/v1/volunteer/calendar-organizer/oauth/${provider}/callback`
  if (url.origin + url.pathname !== providerEndpoints[provider] || url.username || url.password || url.hash ||
      url.searchParams.getAll('redirect_uri').length !== 1 || url.searchParams.get('redirect_uri') !== callback) {
    throw new Error('Invalid calendar authorization destination')
  }
  return url.href
}

export async function organizerCalendars(organization: string, provider: CalendarProvider, csrf: string) {
  const { calendars } = await request<{ calendars: OrganizerCalendar[] }>(`${organizerPath(organization)}/${provider}/calendars`, { csrf })
  if (!Array.isArray(calendars) || !calendars.every(x => typeof x.id === 'string' && x.id.length > 0 && typeof x.name === 'string')) {
    throw new Error('Invalid calendars')
  }
  return calendars
}

export function selectOrganizerCalendar(organization: string, provider: CalendarProvider, csrf: string, calendarId: string) {
  return request<void>(`${organizerPath(organization)}/${provider}/select`, { csrf, data: { calendarId } })
}

export function changeOrganizerDelivery(organization: string, csrf: string, enabled: boolean) {
  return request<void>(`${organizerPath(organization)}/${enabled ? 'enable' : 'drain'}`, { csrf })
}
