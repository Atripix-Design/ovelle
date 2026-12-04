import type { Principal, RequestContext } from '../contracts'
import { loadLiveSession } from '../auth/sessions'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { volunteerWritePredicate } from './policy'

type Counts = {
  confirmed: number
  attended: number
  noShows: number
  openCheckouts: number
  awaitingReview: number
  approvedMinutes: number
}

type ReportTotals = Counts & { shifts: number }

type ReportRow = Counts & {
  id: string | null
  title: string
  startsAt: number
  totals: string
  matchingShifts: number
}

const detailLimit = 50

/** Reports and their provider admission use the same live scope and grants. */
export function participationScopePredicate(bindings: Bindings, principal: Principal, organizationId: string,
  { programId, locationId }: { programId: string; locationId: string }, now: number): string {
  const scope = { kind: 'program_location' as const, programId, locationId }
  const attendance = volunteerWritePredicate(bindings, principal, organizationId, scope, 'attendance.manage', now)
  const hours = volunteerWritePredicate(bindings, principal, organizationId, scope, 'hours.review', now)
  return `(${attendance}) AND (${hours})`
}

/** Report by shift start, including the lower instant and excluding the upper.
 * Effective attendance and the latest approval describe different facts.
 * The totals and filtered details share a single authorized database snapshot. */
async function readReportRows(ctx: RequestContext, principal: Principal, organizationId: string, query: Record<string, string>, view: 'details' | 'totals') {
  const { programId, locationId, from, until, filter } = query
  const start = Number(from)
  const end = Number(until)
  if (![programId, locationId].every(id => id && id.length <= 256 && !/\p{Cc}/u.test(id))
    || !/^\d{1,15}$/.test(from ?? '') || !/^\d{1,15}$/.test(until ?? '')
    || start >= end || end - start > 93 * 86_400_000
    || (filter !== 'all' && filter !== 'attention')) {
    throw new Stage0Error('invalid_input')
  }

  await loadLiveSession(ctx, principal)
  const b = new Bindings()
  const now = ctx.clock.now()
  const allowed = participationScopePredicate(b, principal, organizationId, { programId, locationId }, now)

  const selection = view === 'details' ? `
    , filtered AS (
      SELECT * FROM shifts
      WHERE ${b.add(filter)} = 'all' OR noShows > 0 OR openCheckouts > 0 OR awaitingReview > 0
    )
    SELECT filtered.*, totals.totals, (SELECT count(*) FROM filtered) AS matchingShifts
    FROM allowed CROSS JOIN totals LEFT JOIN filtered ON 1
    ORDER BY filtered.startsAt DESC, filtered.id
    LIMIT ${detailLimit}` : 'SELECT totals.totals FROM allowed CROSS JOIN totals'

  // An expected volunteer without check-in is never counted as a no-show.
  const result = await ctx.db.prepare(`
    WITH allowed AS (
      SELECT 1 WHERE ${allowed}
    ), shifts AS (
      SELECT ${view === 'details' ? 'o.id, o.title, o.starts_at AS startsAt,' : ''}
        count(a.id) AS confirmed,
        count(t.checked_in_at) AS attended,
        count(CASE WHEN t.checked_in_at IS NULL AND presence.state = 'no_show' THEN 1 END) AS noShows,
        count(CASE WHEN o.ends_at <= ${b.add(now)} AND t.checked_in_at IS NOT NULL AND t.checked_out_at IS NULL THEN 1 END) AS openCheckouts,
        count(CASE WHEN h.state IN ('pending', 'clarification') THEN 1 END) AS awaitingReview,
        coalesce(sum(CASE WHEN h.state = 'approved' AND d.decision IN ('approve', 'adjust') THEN d.approved_minutes END), 0) AS approvedMinutes
      FROM allowed CROSS JOIN volunteer_occurrences o
      LEFT JOIN volunteer_assignments a ON a.organization_id = o.organization_id AND a.occurrence_id = o.id AND a.status = 'confirmed'
      LEFT JOIN volunteer_effective_attendance t ON t.organization_id = a.organization_id AND t.assignment_id = a.id
      LEFT JOIN volunteer_current_presence presence ON presence.organization_id = a.organization_id AND presence.assignment_id = a.id
      LEFT JOIN volunteer_hours_submissions h ON h.organization_id = a.organization_id AND h.assignment_id = a.id
      LEFT JOIN volunteer_hours_decisions d ON d.organization_id = h.organization_id AND d.submission_id = h.id
        AND d.rowid = (SELECT latest.rowid FROM volunteer_hours_decisions latest
          WHERE latest.organization_id = h.organization_id AND latest.submission_id = h.id ORDER BY latest.rowid DESC LIMIT 1)
      WHERE o.organization_id = ${b.add(organizationId)} AND o.program_id = ${b.add(programId)} AND o.location_id = ${b.add(locationId)}
        AND o.status = 'published' AND o.starts_at >= ${b.add(start)} AND o.starts_at < ${b.add(end)}
      GROUP BY o.id
    ), totals AS (
      SELECT json_object(
        'shifts', count(*), 'confirmed', coalesce(sum(confirmed), 0), 'attended', coalesce(sum(attended), 0),
        'noShows', coalesce(sum(noShows), 0), 'openCheckouts', coalesce(sum(openCheckouts), 0),
        'awaitingReview', coalesce(sum(awaitingReview), 0), 'approvedMinutes', coalesce(sum(approvedMinutes), 0)
      ) AS totals FROM shifts
    )
    ${selection}`).bind(...b.values).all<ReportRow>()
  if (!result.results.length) throw new Stage0Error('not_found')
  return result.results
}

/** The explanation path receives aggregates without selecting detail fields. */
export async function readParticipationTotals(ctx: RequestContext, principal: Principal, organizationId: string, query: Record<string, string>): Promise<ReportTotals> {
  const [row] = await readReportRows(ctx, principal, organizationId, { ...query, filter: 'all' }, 'totals')
  return JSON.parse(row.totals) as ReportTotals
}

export async function readParticipationReport(ctx: RequestContext, principal: Principal, organizationId: string, query: Record<string, string>) {
  const rows = await readReportRows(ctx, principal, organizationId, query, 'details')
  const first = rows[0]
  return {
    totals: JSON.parse(first.totals) as ReportTotals,
    matchingShifts: first.matchingShifts,
    shifts: rows.flatMap(({ id, title, startsAt, confirmed, attended, noShows, openCheckouts, awaitingReview, approvedMinutes }) =>
      id === null ? [] : [{ id, title, startsAt, confirmed, attended, noShows, openCheckouts, awaitingReview, approvedMinutes }]),
  }
}
