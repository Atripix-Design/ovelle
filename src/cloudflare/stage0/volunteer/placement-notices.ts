import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext, RequestContext } from '../contracts'
import { Stage0Error } from '../errors'

export type PlacementNotice = {
  sequence: number
  kind: 'confirmed' | 'changed' | 'canceled'
  title: string
  location: string
  startsAt: number
  endsAt: number
  occurredAt: number
}

const ownedNotices = `FROM volunteer_placement_notices n
  JOIN volunteer_portal_invitations i ON i.organization_id=n.organization_id AND i.assignment_id=n.assignment_id`
const noticeFields = `n.sequence,n.kind,n.title,n.location,
  n.starts_at AS startsAt,n.ends_at AS endsAt,n.occurred_at AS occurredAt`

export async function listPlacementNotices(ctx: CommandContext) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const { results } = await ctx.db.prepare(`SELECT i.id AS placementId,n.sequence,n.kind,n.title,n.occurred_at AS occurredAt
    ${ownedNotices}
    WHERE i.account_id=? AND (${session.sql})
    ORDER BY n.occurred_at DESC,n.sequence DESC,i.id LIMIT 30`)
    .bind(ctx.principal.accountId, ...session.values)
    .all<Pick<PlacementNotice, 'sequence' | 'kind' | 'title' | 'occurredAt'> & { placementId: string }>()
  return results
}

export async function latestPlacementNotice(ctx: CommandContext, placementId: string) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const notice = await ctx.db.prepare(`SELECT ${noticeFields} ${ownedNotices}
    WHERE i.id=? AND i.account_id=? AND (${session.sql}) ORDER BY n.sequence DESC LIMIT 1`)
    .bind(placementId, ctx.principal.accountId, ...session.values).first<PlacementNotice>()
  if (!notice) throw new Stage0Error('not_found')
  return notice
}

/** Read capability, account state and current revisions in one snapshot. The
 * left joins preserve a valid empty feed and retain cancellation revisions. */
export async function subscribedPlacementNotices(ctx: RequestContext, tokenDigest: string) {
  const { results } = await ctx.db.prepare(`SELECT i.id AS placementId, ${noticeFields}
    FROM volunteer_calendar_subscriptions s
    JOIN accounts a ON a.id=s.account_id AND a.disabled_at IS NULL
    LEFT JOIN volunteer_portal_invitations i ON i.account_id=s.account_id
    LEFT JOIN volunteer_placement_notices n ON n.organization_id=i.organization_id AND n.assignment_id=i.assignment_id
      AND n.sequence=(SELECT max(last.sequence) FROM volunteer_placement_notices last
        WHERE last.organization_id=i.organization_id AND last.assignment_id=i.assignment_id)
    WHERE s.token_digest=?
    ORDER BY n.starts_at,i.id`).bind(tokenDigest)
    .all<(PlacementNotice & { placementId: string }) | { placementId: string | null; sequence: null }>()
  if (results.length === 0) throw new Stage0Error('not_found')
  return results.filter((entry): entry is PlacementNotice & { placementId: string } =>
    entry.placementId !== null && entry.sequence !== null)
}

type PlacementChangeTarget = { occurrenceId: string } | { upcomingLocationId: string }

/** Append revisions in the guarded transaction that updated the shift or its
 * venue. Venue renames preserve the snapshots of shifts that have started. */
export function recordPlacementChanges(ctx: CommandContext, organizationId: string, target: PlacementChangeTarget, now: number) {
  const [filter, values] = 'occurrenceId' in target
    ? ['o.id=?', [target.occurrenceId]] as const
    : ['o.location_id=? AND o.starts_at>?', [target.upcomingLocationId, now]] as const
  return ctx.db.prepare(`INSERT INTO volunteer_placement_notices
    SELECT n.organization_id,n.assignment_id,n.sequence+1,'changed',
      o.title,l.name,o.starts_at,o.ends_at,?
    FROM volunteer_assignments a
    JOIN volunteer_occurrences o ON o.organization_id=a.organization_id AND o.id=a.occurrence_id
    JOIN locations l ON l.organization_id=o.organization_id AND l.id=o.location_id
    JOIN volunteer_placement_notices n ON n.organization_id=a.organization_id AND n.assignment_id=a.id
      AND n.sequence=(SELECT max(last.sequence) FROM volunteer_placement_notices last
        WHERE last.organization_id=a.organization_id AND last.assignment_id=a.id)
    WHERE a.organization_id=? AND ${filter} AND a.status='confirmed'
      AND (n.title<>o.title OR n.location<>l.name OR n.starts_at<>o.starts_at OR n.ends_at<>o.ends_at)`)
    .bind(now, organizationId, ...values)
}
