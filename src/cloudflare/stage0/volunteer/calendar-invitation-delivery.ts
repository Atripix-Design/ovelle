import type { D1Database } from '@cloudflare/workers-types'
import type { VerifiedCalendarOrganizer } from './calendar-organizer'
import { calendarEventIdentity, calendarProvider, CalendarProviderError } from './calendar-invitation-provider'

const leaseDuration = 120_000
const providerWindow = 45_000
type DeliveryDependencies = {
  db: D1Database
  now: () => number
  /** Resolve a token for the exact server-loaded organizer and connection.
   * Report revocation only when verified; throw for transient failures. */
  accessToken: (organizer: VerifiedCalendarOrganizer) =>
    Promise<{ state: 'authorized'; accessToken: string; recheck?: () => Promise<void> } | { state: 'revoked' }>
  fetcher?: typeof fetch
}

const clock = 'WITH calendar_clock(now) AS (VALUES (?))'
const assignmentSource = `FROM volunteer_placement_notices n CROSS JOIN calendar_clock
  JOIN volunteer_portal_invitations p ON p.organization_id=n.organization_id AND p.assignment_id=n.assignment_id
  JOIN volunteer_calendar_organizers o ON o.organization_id=n.organization_id AND o.state IN ('active','draining')
  JOIN organizations g ON g.id=o.organization_id AND g.owner_account_id=o.account_id
  JOIN accounts organizer ON organizer.id=o.account_id AND organizer.disabled_at IS NULL
  JOIN organization_memberships membership ON membership.organization_id=o.organization_id
    AND membership.account_id=o.account_id AND membership.state='active'
  LEFT JOIN accounts a ON a.id=p.account_id AND a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL
  LEFT JOIN volunteer_calendar_invitation_consents c ON c.organization_id=n.organization_id AND c.account_id=a.id AND c.email=a.email AND c.enabled=1
  LEFT JOIN volunteer_calendar_invitation_deliveries d ON d.organization_id=n.organization_id AND d.assignment_id=n.assignment_id AND d.organizer_epoch=o.epoch`
const currentNotice = `n.sequence=(SELECT max(latest.sequence) FROM volunteer_placement_notices latest
  WHERE latest.organization_id=n.organization_id AND latest.assignment_id=n.assignment_id)`
const eligible = "o.state='active' AND c.account_id IS NOT NULL AND n.kind<>'canceled' AND n.starts_at>calendar_clock.now"
const work = `((${eligible}) AND (d.remote_event_id IS NULL OR d.delivered_sequence<>n.sequence OR d.delivered_email<>a.email))
  OR (NOT (${eligible}) AND (d.create_pending=1
    OR (d.remote_event_id IS NOT NULL AND d.remote_starts_at>calendar_clock.now)))`

type Snapshot = VerifiedCalendarOrganizer & {
  organizerVersion: number
  organizerEpoch: number
  recipient: string | null
  sequence: number
  title: string
  location: string
  startsAt: number
  endsAt: number
  remoteEventId: string | null
  generation: number
  createPending: number
}

/** The D1 lease fences acknowledgements and outlives the provider timeout.
 * Re-reads honor a consent or organizer change committed before provider I/O. */
async function deliver(deps: DeliveryDependencies, organizationId: string, assignmentId: string) {
  const { db } = deps
  const now = deps.now()
  const lease = crypto.randomUUID()
  const claim = await db.prepare(`${clock} INSERT INTO volunteer_calendar_invitation_deliveries
    (organization_id,assignment_id,organizer_epoch,lease_id,lease_until)
    SELECT n.organization_id,n.assignment_id,o.epoch,?,? ${assignmentSource}
    WHERE n.organization_id=? AND n.assignment_id=? AND ${currentNotice} AND (${work})
      AND coalesce(d.retry_after,0)<=?
    ON CONFLICT(organization_id,organizer_epoch,assignment_id) DO UPDATE SET lease_id=excluded.lease_id,lease_until=excluded.lease_until
    WHERE volunteer_calendar_invitation_deliveries.lease_until IS NULL OR volunteer_calendar_invitation_deliveries.lease_until<=?
    RETURNING assignment_id`).bind(now, lease, now + leaseDuration, organizationId, assignmentId, now, now).first()
  if (!claim) return 'skipped'
  const snapshot = () => db.prepare(`${clock} SELECT n.organization_id AS organizationId,o.account_id AS accountId,o.provider,
    o.connection_id AS connectionId,o.calendar_id AS calendarId,o.version AS organizerVersion,o.epoch AS organizerEpoch,
    CASE WHEN ${eligible} THEN a.email ELSE NULL END AS recipient,n.sequence,n.title,n.location,
    n.starts_at AS startsAt,n.ends_at AS endsAt,d.remote_event_id AS remoteEventId,d.generation,d.create_pending AS createPending
    ${assignmentSource} WHERE n.organization_id=? AND n.assignment_id=? AND ${currentNotice}
      AND d.lease_id=? AND d.lease_until>? AND (${work})`).bind(deps.now(), organizationId, assignmentId, lease, deps.now() + providerWindow).first<Snapshot>()
  try {
    const organizer = await snapshot()
    if (!organizer) return 'skipped'
    const [authorization, identity] = await Promise.all([
      deps.accessToken({ organizationId, accountId: organizer.accountId, provider: organizer.provider,
        connectionId: organizer.connectionId, calendarId: organizer.calendarId }),
      calendarEventIdentity(organizationId, organizer.connectionId, assignmentId, organizer.organizerEpoch, organizer.generation),
    ])
    if (authorization.state === 'revoked') {
      await db.prepare(`UPDATE volunteer_calendar_organizers SET state='authorization_lost',version=version+1
        WHERE organization_id=? AND epoch=? AND state<>'authorization_lost'`).bind(organizationId, organizer.organizerEpoch).run()
      return 'failed'
    }
    let row = await snapshot()
    if (!row || row.organizerVersion !== organizer.organizerVersion) return 'skipped'
    const pendingBeforeClaim = row.createPending === 1
    if (row.recipient && !row.remoteEventId && !pendingBeforeClaim) {
      // Retain the ambiguous-create marker before provider I/O. A later
      // cancellation can find this event without sending it a second time.
      const marked = await db.prepare(`UPDATE volunteer_calendar_invitation_deliveries SET create_pending=1,remote_starts_at=?
        WHERE organization_id=? AND assignment_id=? AND lease_id=? AND lease_until>?
        RETURNING assignment_id`).bind(row.startsAt, organizationId, assignmentId, lease, deps.now() + providerWindow).first()
      if (!marked) return 'skipped'
      row = await snapshot()
      if (!row?.recipient || row.organizerVersion !== organizer.organizerVersion) {
        // No external create was attempted, so this new marker is safe to clear.
        await db.prepare(`UPDATE volunteer_calendar_invitation_deliveries SET create_pending=0,remote_starts_at=NULL
          WHERE organization_id=? AND assignment_id=? AND lease_id=?`).bind(organizationId, assignmentId, lease).run()
        return 'skipped'
      }
    }
    const planned = row
    // Even an adapter's multi-request reconciliation must check current
    // ownership, consent and revision before each provider operation.
    const provider = calendarProvider({
      provider: planned.provider, accessToken: authorization.accessToken, calendarId: planned.calendarId, fetcher: deps.fetcher,
      async beforeRequest(method) {
        await authorization.recheck?.()
        const current = await snapshot()
        if (!current || current.organizerVersion !== planned.organizerVersion) throw new CalendarProviderError('authorization')
        if (method === 'POST' || method === 'PATCH') {
          if (current.recipient !== planned.recipient || current.sequence !== planned.sequence) throw new CalendarProviderError('conflict')
        } else if (method === 'DELETE' && current.recipient) throw new CalendarProviderError('conflict')
      },
    })
    let remoteId = row.remoteEventId
    let generation = row.generation
    if (row.recipient) {
      const event = { title: row.title, location: row.location, startsAt: row.startsAt, endsAt: row.endsAt, recipient: row.recipient }
      if (remoteId) {
        // A lost update response might have moved the remote event forward.
        // Retain that latest possible start until the provider acknowledges it.
        await db.prepare(`UPDATE volunteer_calendar_invitation_deliveries SET remote_starts_at=max(remote_starts_at,?)
          WHERE organization_id=? AND assignment_id=? AND lease_id=?`).bind(row.startsAt, organizationId, assignmentId, lease).run()
        await provider.update(remoteId, event)
      } else {
        remoteId = await provider.create(identity, event)
        if (pendingBeforeClaim && row.provider === 'microsoft') await provider.update(remoteId, event)
      }
    } else {
      if (!remoteId && row.createPending) {
        remoteId = await provider.recover(identity)
        // Record the recovered provider ID before deletion, in case the DELETE
        // succeeds remotely but its response is lost.
        const recovered = await db.prepare(`UPDATE volunteer_calendar_invitation_deliveries SET remote_event_id=?
          WHERE organization_id=? AND assignment_id=? AND lease_id=? RETURNING assignment_id`)
          .bind(remoteId, organizationId, assignmentId, lease).first()
        if (!recovered) return 'skipped'
      }
      if (remoteId) {
        await provider.cancel(remoteId)
        remoteId = null
        generation++
      }
    }
    // Preserve the provider identity even if consent changed during provider
    // I/O. Work selection will then remove it or apply the new revision.
    const saved = await db.prepare(`UPDATE volunteer_calendar_invitation_deliveries
      SET remote_event_id=?,remote_starts_at=?,delivered_sequence=?,delivered_email=?,generation=?,create_pending=0,retry_after=0
      WHERE organization_id=? AND assignment_id=? AND lease_id=? RETURNING assignment_id`)
      .bind(remoteId, remoteId === null ? null : row.startsAt, row.sequence, row.recipient, generation, organizationId, assignmentId, lease).first()
    return saved ? 'delivered' : 'skipped'
  } catch (error) {
    // Keep failed entries from monopolizing a bounded sweep. Authorization or
    // ambiguous recovery errors take longer than ordinary transient provider I/O.
    const delay = error instanceof CalendarProviderError && error.kind === 'retryable' ? 60_000 : 3_600_000
    await db.prepare(`UPDATE volunteer_calendar_invitation_deliveries SET retry_after=?
      WHERE organization_id=? AND assignment_id=? AND lease_id=?`).bind(deps.now() + delay, organizationId, assignmentId, lease).run()
    return 'failed'
  } finally {
    await db.prepare(`UPDATE volunteer_calendar_invitation_deliveries SET lease_id=NULL,lease_until=NULL
      WHERE organization_id=? AND assignment_id=? AND lease_id=?`).bind(organizationId, assignmentId, lease).run()
  }
}

/** A bounded sweep of one organization's trusted organizer. The scheduler
 * calls this server-side with an organization-scoped token resolver. */
export async function runCalendarInvitations(deps: DeliveryDependencies, organizationId: string,
  budget: { limit: number; canStart?: () => boolean } = { limit: 25 }) {
  const now = deps.now()
  const { results } = await deps.db.prepare(`${clock} SELECT n.assignment_id AS assignmentId ${assignmentSource}
    WHERE n.organization_id=? AND ${currentNotice} AND (${work})
      AND (d.lease_until IS NULL OR d.lease_until<=?) AND coalesce(d.retry_after,0)<=?
    ORDER BY coalesce(d.retry_after,0),n.starts_at,n.assignment_id LIMIT ?`)
    .bind(now, organizationId, now, now, budget.limit).all<{ assignmentId: string }>()
  const counts = { delivered: 0, failed: 0, skipped: 0 }
  for (const { assignmentId } of results) {
    if (budget.canStart && !budget.canStart()) break
    counts[await deliver(deps, organizationId, assignmentId)]++
  }
  return counts
}
