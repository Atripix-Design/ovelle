import type { D1Database } from '@cloudflare/workers-types'
import { createOidcSettingsResolver } from '../auth/oidc/settings'
import { loadStage0Config, type Stage0Config } from '../config'
import { runCalendarInvitations } from './calendar-invitation-delivery'
import { CalendarProviderError } from './calendar-invitation-provider'
import { calendarOrganizerDispatchCandidates, calendarOrganizerTokenResolver } from './calendar-organizer-credentials'
import { calendarOrganizerRuntime, calendarOrganizerSchemaReady, type CalendarOrganizerProviderSettings } from './calendar-organizer-runtime'

const organizersPerTick = 2
const assignmentsPerOrganizer = 2
// A refresh plus Google's create/conflict lookup/update is the longest path.
const requestsPerAssignment = 4
const providerRequestsPerOrganizer = assignmentsPerOrganizer * requestsPerAssignment
// The existing cron runs every five minutes. The dispatch lease ends before
// the next tick, and a new provider request must fit within the current lease.
const dispatchLease = 270_000
const providerWindow = 15_000
const assignmentWindow = 60_000
type HostedEnvironment = Extract<Stage0Config['environment'], 'development' | 'production'>
type Options = { now?: () => number; fetcher?: typeof fetch }
type Summary = { state: 'disabled' | 'skipped' | 'completed' | 'failed'; organizers: number; delivered: number; failed: number; skipped: number }
const summary = (state: Summary['state']): Summary => ({ state, organizers: 0, delivered: 0, failed: 0, skipped: 0 })

/** Runs alongside the existing hosted cron. No calendar work can start until
 * the current environment, allowlist, provider registrations and schema agree. */
export async function runScheduledCalendarInvitations(env: Record<string, unknown> & { DB: D1Database },
  environment: HostedEnvironment, origin: string, tick: number, options: Options = {}): Promise<Summary> {
  const runtime = calendarOrganizerRuntime(env)
  if (!runtime || env.APP_ENV !== environment || env.AUTH_ORIGIN !== origin) return summary('disabled')
  const { DB: db } = env
  const now = options.now ?? Date.now
  const startedAt = now()
  if (!Number.isSafeInteger(tick) || tick < 0 || tick > startedAt) return summary('skipped')
  if (!await calendarOrganizerSchemaReady(db)) return summary('disabled')

  const lease = crypto.randomUUID()
  let acquired = false
  try {
    const config = loadStage0Config(env)
    const getOidcSettings = createOidcSettingsResolver(db, env)
    const expiresAt = startedAt + dispatchLease
    const claimed = await db.prepare(`UPDATE volunteer_calendar_dispatch SET last_tick=?,lease_id=?,lease_until=?
      WHERE id=1 AND (last_tick IS NULL OR last_tick<?) AND (lease_until IS NULL OR lease_until<=?) RETURNING cursor`)
      .bind(tick, lease, expiresAt, tick, startedAt).first<string>('cursor')
    if (claimed === null) return summary('skipped')
    acquired = true

    const registered = await Promise.all(Object.values(runtime.providers).map(async profile => {
      try {
        const current = await getOidcSettings(profile.provider)
        return current.connectionId === profile.identityConnectionId && current.clientId === profile.clientId
          && current.connectionVersion === profile.version ? profile : undefined
      } catch { return undefined }
    }))
    const providers = registered.filter((value): value is CalendarOrganizerProviderSettings => value !== undefined)
    if (providers.length === 0) return summary('disabled')
    const candidates = await calendarOrganizerDispatchCandidates(db, runtime.organizations, providers, claimed, organizersPerTick)
    const result = summary('completed')
    const ctx = { db, config, clock: { now }, ids: { next: () => crypto.randomUUID() } }
    const fetcher = options.fetcher ?? fetch
    for (const candidate of candidates) {
      if (now() + assignmentWindow >= expiresAt) break
      const profile = providers.find(provider => provider.provider === candidate.provider)!
      let callsLeft = providerRequestsPerOrganizer
      const budgetedFetch: typeof fetch = async (input, init) => {
        if (callsLeft <= 0 || now() + providerWindow >= expiresAt) throw new CalendarProviderError('retryable')
        callsLeft--
        return fetcher(input, init)
      }
      try {
        const accessToken = calendarOrganizerTokenResolver(ctx, { [profile.provider]: { ...profile, fetcher: budgetedFetch } })
        const delivery = await runCalendarInvitations({ db, now, accessToken, fetcher: budgetedFetch }, candidate.organizationId, {
          limit: assignmentsPerOrganizer, canStart: () => callsLeft >= requestsPerAssignment && now() + assignmentWindow < expiresAt,
        })
        result.delivered += delivery.delivered
        result.failed += delivery.failed
        result.skipped += delivery.skipped
      } catch { result.failed++ }
      result.organizers++
      // Progress even after a failed organizer, so it cannot occupy the first
      // slot on every tick. A superseded invocation cannot update the cursor.
      await db.prepare('UPDATE volunteer_calendar_dispatch SET cursor=? WHERE id=1 AND lease_id=?')
        .bind(candidate.organizationId, lease).run()
    }
    return result
  } catch { return summary('failed') }
  finally {
    if (acquired) await db.prepare('UPDATE volunteer_calendar_dispatch SET lease_id=NULL,lease_until=NULL WHERE id=1 AND lease_id=?')
      .bind(lease).run().catch(() => undefined)
  }
}
