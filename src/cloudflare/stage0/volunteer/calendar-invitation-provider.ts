import { normalizedEmail } from '../auth/contact'

export type CalendarProvider = 'google' | 'microsoft'
export type CalendarEvent = {
  title: string
  startsAt: number
  endsAt: number
  recipient: string
  location?: string
}

/** Provider errors intentionally contain no response body, URL, or credential. */
export class CalendarProviderError extends Error {
  constructor(readonly kind: 'invalid' | 'authorization' | 'retryable' | 'rejected' | 'conflict') {
    super(`Calendar provider ${kind}`)
  }
}

function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/\p{Cc}/u.test(value)
}

function inputEvent(event: CalendarEvent) {
  if (!event || !validText(event.title, 200) || !Number.isSafeInteger(event.startsAt) || !Number.isSafeInteger(event.endsAt)
    || event.startsAt < 0 || event.endsAt <= event.startsAt || event.endsAt > 253_402_300_799_999
    || (event.location !== undefined && !validText(event.location, 500))) throw new CalendarProviderError('invalid')
  let recipient: string
  try { recipient = normalizedEmail(event.recipient) } catch { throw new CalendarProviderError('invalid') }
  return { ...event, recipient }
}

/** Stable per-connection identity lets retries address the same provider event.
 * No names, contact details, or other personal information appear in the ID. */
export async function calendarEventIdentity(organizationId: string, connectionId: string, assignmentId: string, organizerEpoch: number, generation = 0) {
  if (!validText(organizationId, 256) || !validText(connectionId, 256) || !validText(assignmentId, 256) || !Number.isSafeInteger(organizerEpoch) || organizerEpoch < 1
    || !Number.isSafeInteger(generation) || generation < 0) throw new CalendarProviderError('invalid')
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['ovelle-calendar-v1', organizationId, connectionId, assignmentId, organizerEpoch, generation]))))
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return { googleId: hex, microsoftTransactionId: `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}` }
}

type Options = { provider: CalendarProvider; accessToken: string; calendarId: string; fetcher?: typeof fetch; beforeRequest?: (method: string) => Promise<void> }
type Identity = Awaited<ReturnType<typeof calendarEventIdentity>>
const graphProperty = 'String {78f25a15-f7a1-4379-ae15-56a02a61ecdf} Name OvelleEvent'
function assertIdentity(identity: Identity) {
  if (!/^[0-9a-f]{64}$/.test(identity.googleId) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(identity.microsoftTransactionId)) {
    throw new CalendarProviderError('invalid')
  }
}

/** This adapter operates only on the selected calendar. Credentials stay at the
 * server boundary; a failed or ambiguous network request is never called sent. */
export function calendarProvider(options: Options) {
  if (!['google', 'microsoft'].includes(options.provider) || !validText(options.accessToken, 8192)
    || /\s/u.test(options.accessToken) || !validText(options.calendarId, 1024) || options.calendarId === '.' || options.calendarId === '..') {
    throw new CalendarProviderError('invalid')
  }
  const fetcher = options.fetcher ?? fetch
  const base = options.provider === 'google'
    ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(options.calendarId)}/events`
    : `https://graph.microsoft.com/v1.0/me/calendars/${encodeURIComponent(options.calendarId)}/events`

  async function call(method: string, url: string, body?: object): Promise<Response> {
    await options.beforeRequest?.(method)
    const headers: HeadersInit = { Authorization: `Bearer ${options.accessToken}` }
    if (body) headers['Content-Type'] = 'application/json'
    if (options.provider === 'microsoft') headers.Prefer = 'IdType="ImmutableId", outlook.timezone="UTC"'
    let response: Response
    try {
      response = await fetcher(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new CalendarProviderError('retryable')
    }
    if (response.status >= 300 && response.status < 400) throw new CalendarProviderError('rejected')
    return response
  }
  async function json(response: Response): Promise<Record<string, unknown>> {
    if (!response.body) throw new CalendarProviderError('retryable')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.byteLength
        if (size > 262_144) {
          await reader.cancel()
          throw new CalendarProviderError('retryable')
        }
        chunks.push(chunk.value)
      }
      const joined = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        joined.set(chunk, offset)
        offset += chunk.length
      }
      const result: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(joined))
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new CalendarProviderError('retryable')
      return result as Record<string, unknown>
    } catch {
      throw new CalendarProviderError('retryable')
    } finally {
      reader.releaseLock()
    }
  }
  function fail(status: number): never {
    throw new CalendarProviderError(status === 401 || status === 403 ? 'authorization' : status === 429 || status >= 500 ? 'retryable' : status === 409 || status === 412 ? 'conflict' : 'rejected')
  }
  function path(id: string) {
    if (!validText(id, 2048) || id === '.' || id === '..') throw new CalendarProviderError('invalid')
    return `${base}/${encodeURIComponent(id)}`
  }
  function payload(event: CalendarEvent, identity?: Identity) {
    const { title, startsAt, endsAt, recipient, location = '' } = inputEvent(event)
    const start = new Date(startsAt).toISOString()
    const end = new Date(endsAt).toISOString()
    if (options.provider === 'google') return {
      ...(identity ? { id: identity.googleId, extendedProperties: { private: { ovelleEvent: identity.googleId } } } : {}),
      summary: title,
      start: { dateTime: start },
      end: { dateTime: end },
      attendees: [{ email: recipient }],
      location,
    }
    return {
      ...(identity ? {
        transactionId: identity.microsoftTransactionId,
        singleValueExtendedProperties: [{ id: graphProperty, value: identity.microsoftTransactionId }],
      } : {}),
      subject: title,
      start: { dateTime: start.slice(0, -1), timeZone: 'UTC' },
      end: { dateTime: end.slice(0, -1), timeZone: 'UTC' },
      attendees: [{ emailAddress: { address: recipient }, type: 'required' }],
      location: { displayName: location },
    }
  }
  const notifications = options.provider === 'google' ? '?sendUpdates=all' : ''
  return {
    /** Recover a known creation after an ambiguous network outcome. A missing
     * result is not proof that the provider did not create it. */
    async recover(identity: Identity): Promise<string> {
      assertIdentity(identity)
      if (options.provider === 'google') {
        const response = await call('GET', path(identity.googleId))
        if (response.status === 404 || response.status === 410) throw new CalendarProviderError('conflict')
        if (!response.ok) fail(response.status)
        const event = await json(response)
        const properties = event.extendedProperties as { private?: { ovelleEvent?: unknown } } | undefined
        if (event.id !== identity.googleId || properties?.private?.ovelleEvent !== identity.googleId) throw new CalendarProviderError('conflict')
        return identity.googleId
      }
      // Search only the selected calendar, including for a nondefault organizer.
      // An empty or ambiguous response cannot rule out an in-flight creation.
      const query = new URLSearchParams({
        '$filter': `singleValueExtendedProperties/Any(ep: ep/id eq '${graphProperty}' and ep/value eq '${identity.microsoftTransactionId}')`,
        '$expand': `singleValueExtendedProperties($filter=id eq '${graphProperty}')`,
        '$select': 'id',
        '$top': '2',
      })
      const response = await call('GET', `${base}?${query}`)
      if (!response.ok) fail(response.status)
      const data = await json(response)
      const items = data.value
      if (!Array.isArray(items) || items.length !== 1 || data['@odata.nextLink'] !== undefined) throw new CalendarProviderError('conflict')
      const event = items[0] as Record<string, unknown> | null
      const properties = event?.singleValueExtendedProperties
      if (!event || !validText(event.id, 2048) || !Array.isArray(properties)
        || !properties.some((item: { id?: unknown; value?: unknown } | null) =>
          item?.id === graphProperty && item.value === identity.microsoftTransactionId)) {
        throw new CalendarProviderError('conflict')
      }
      return event.id
    },
    async create(identity: Identity, event: CalendarEvent): Promise<string> {
      assertIdentity(identity)
      let response = await call('POST', base + notifications, payload(event, identity))
      if (options.provider === 'google' && response.status === 409) {
        response = await call('GET', path(identity.googleId))
        if (!response.ok) fail(response.status)
        const existing = await json(response)
        const properties = existing.extendedProperties as { private?: { ovelleEvent?: unknown } } | undefined
        if (existing.id !== identity.googleId || properties?.private?.ovelleEvent !== identity.googleId) throw new CalendarProviderError('conflict')
        const updated = await call('PATCH', path(identity.googleId) + notifications, payload(event))
        if (!updated.ok) fail(updated.status)
        return identity.googleId
      }
      if (!response.ok) fail(response.status)
      const result = await json(response)
      if (!validText(result.id, 2048) || (options.provider === 'google' && result.id !== identity.googleId)) throw new CalendarProviderError('retryable')
      return result.id
    },
    async update(id: string, event: CalendarEvent): Promise<void> {
      const response = await call('PATCH', path(id) + notifications, payload(event))
      if (!response.ok) fail(response.status)
    },
    async cancel(id: string): Promise<void> {
      const response = await call('DELETE', path(id) + notifications)
      if (!response.ok && response.status !== 404 && response.status !== 410) fail(response.status)
    },
  }
}
