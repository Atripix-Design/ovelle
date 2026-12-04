import { Stage0Error } from '../errors'
import type { CalendarProvider } from './calendar-invitation-provider'

const googleList = 'https://www.googleapis.com/calendar/v3/users/me/calendarList'
const graphList = 'https://graph.microsoft.com/v1.0/me/calendars'
const graphDefault = 'https://graph.microsoft.com/v1.0/me/calendar'
const pageLimit = 4
const pageSize = 50
type Calendar = { id: string; name: string; primary: boolean }
type Options = { provider: CalendarProvider; accessToken: string; beforeRequest: () => Promise<void>; fetcher?: typeof fetch }

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Stage0Error('configuration')
  return value as Record<string, unknown>
}

export function validOrganizerCalendarId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024
    && /^[\x21-\x7e]+$/.test(value) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(value)
}

function address(value: unknown) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+$/u.test(value) ? value.toLowerCase() : null
}

function candidate(provider: CalendarProvider, row: Record<string, unknown>, primary: Calendar, owner: string): Calendar | null {
  const name = provider === 'google' ? row.summary : row.name
  if (!validOrganizerCalendarId(row.id) || typeof name !== 'string' || !name.trim() || name.length > 200 || /\p{Cc}/u.test(name)) return null
  const isPrimary = row.id === primary.id
  if (provider === 'google') {
    // The calendar ACL's owner role alone is insufficient for events.owned.
    if (row.accessRole !== 'owner' || row.deleted === true || row.hidden === true
      || (isPrimary ? row.primary !== true : row.primary === true || address(row.dataOwner) !== owner)) return null
  } else if (row.isSharedWithMe !== false || row.canEdit !== true || address(record(row.owner ?? {}).address) !== owner
    || (isPrimary ? row.isDefaultCalendar !== true : row.isDefaultCalendar === true)) return null
  return { id: row.id, name, primary: isPrimary }
}

async function boundedJson(response: Response) {
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new Stage0Error('configuration')
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > 131_072) throw new Stage0Error('configuration')
      parts.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const part of parts) { bytes.set(part, offset); offset += part.length }
    return record(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)))
  } catch { throw new Stage0Error('configuration') } finally { await reader.cancel() }
}

/** Calendar IDs and paging cursors stay constrained to the chosen provider's
 * signed-in-user endpoints. Every request rechecks the initiating authority. */
export function organizerCalendarCatalog(options: Options) {
  const isGoogle = options.provider === 'google'
  const endpoint = isGoogle ? googleList : graphList
  const fetcher = options.fetcher ?? fetch
  async function get(url: string, allowMissing = false) {
    await options.beforeRequest()
    let response: Response
    try {
      response = await fetcher(url, { method: 'GET', headers: { Authorization: `Bearer ${options.accessToken}`, Accept: 'application/json' },
        redirect: 'manual', signal: AbortSignal.timeout(8_000) })
    } catch { throw new Stage0Error('configuration') }
    if (response.redirected) throw new Stage0Error('configuration')
    if (!response.ok) {
      if (allowMissing && (response.status === 404 || response.status === 410)) return null
      if (response.status === 401 || response.status === 403) throw new Stage0Error('forbidden')
      throw new Stage0Error('configuration')
    }
    return boundedJson(response)
  }
  async function accountCalendar() {
    const row = (await get(isGoogle ? `${googleList}/primary` : graphDefault))!
    const owner = isGoogle ? address(row.id) : address(record(row.owner ?? {}).address)
    if (!owner || !validOrganizerCalendarId(row.id)) throw new Stage0Error('forbidden')
    const primary = candidate(options.provider, row, { id: row.id, name: '', primary: true }, owner)
    if (!primary) throw new Stage0Error('forbidden')
    return { primary, owner }
  }
  function nextPage(row: Record<string, unknown>, current: URL) {
    if (isGoogle) {
      if (row.nextPageToken === undefined) return null
      if (typeof row.nextPageToken !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(row.nextPageToken)) throw new Stage0Error('configuration')
      const next = new URL(current)
      next.searchParams.set('pageToken', row.nextPageToken)
      return next
    }
    const link = row['@odata.nextLink']
    if (link === undefined) return null
    if (typeof link !== 'string' || link.length > 4096) throw new Stage0Error('configuration')
    let next: URL
    try { next = new URL(link) } catch { throw new Stage0Error('configuration') }
    if (next.origin + next.pathname !== graphList || next.username || next.password || next.hash
      || !['$skiptoken', '$skip'].some(key => next.searchParams.has(key))) throw new Stage0Error('configuration')
    return next
  }
  return {
    async list() {
      const { primary, owner } = await accountCalendar()
      const calendars = new Map([[primary.id, primary]])
      let next: URL | null = new URL(endpoint)
      next.searchParams.set(isGoogle ? 'maxResults' : '$top', String(pageSize))
      if (isGoogle) next.searchParams.set('minAccessRole', 'owner')
      const seen = new Set<string>()
      while (next && seen.size < pageLimit) {
        if (seen.has(next.href)) throw new Stage0Error('configuration')
        seen.add(next.href)
        const row = (await get(next.href))!
        const entries = row[isGoogle ? 'items' : 'value']
        if (!Array.isArray(entries) || entries.length > pageSize) throw new Stage0Error('configuration')
        for (const item of entries) {
          const calendar = candidate(options.provider, record(item), primary, owner)
          if (calendar) calendars.set(calendar.id, calendar)
        }
        next = nextPage(row, next)
      }
      return { calendars: [...calendars.values()], truncated: next !== null }
    },
    async verify(id: string) {
      if (!validOrganizerCalendarId(id)) throw new Stage0Error('invalid_input')
      const { primary, owner } = await accountCalendar()
      const row = id === primary.id ? null : await get(`${endpoint}/${encodeURIComponent(id)}`, true)
      const selected = id === primary.id ? primary : row?.id === id ? candidate(options.provider, row, primary, owner) : null
      if (!selected) throw new Stage0Error('forbidden')
      return selected
    },
  }
}
