import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { volunteerWritePredicate } from './policy'

const open = "listing.listed=1 AND occurrence.status='published' AND occurrence.starts_at>?"
const placeAvailable = `occurrence.capacity > (
  SELECT count(*) FROM volunteer_assignments assigned
  WHERE assigned.organization_id=occurrence.organization_id AND assigned.occurrence_id=occurrence.id AND assigned.status='confirmed'
) + (
  SELECT count(*) FROM volunteer_offers offered
  WHERE offered.organization_id=occurrence.organization_id AND offered.occurrence_id=occurrence.id AND offered.state='offered' AND offered.expires_at>?
)`
const selection = `FROM volunteer_recruitment_listings listing
  JOIN volunteer_occurrences occurrence ON occurrence.organization_id=listing.organization_id AND occurrence.id=listing.occurrence_id`
const ownApplications = `FROM volunteer_recruitment_applications application
  JOIN volunteer_recruitment_listings listing ON listing.id=application.listing_id
  JOIN volunteer_occurrences occurrence ON occurrence.organization_id=listing.organization_id AND occurrence.id=listing.occurrence_id`
const confirmed = `EXISTS(SELECT 1 FROM volunteer_portal_invitations invitation
  JOIN volunteer_assignments assignment ON assignment.organization_id=invitation.organization_id AND assignment.id=invitation.assignment_id
  WHERE invitation.organization_id=listing.organization_id AND invitation.occurrence_id=listing.occurrence_id
    AND invitation.account_id=application.account_id AND assignment.status='confirmed')`

export async function listPublicOpportunities(ctx: RequestContext) {
  const now = ctx.clock.now()
  return (await ctx.db.prepare(`SELECT listing.id,occurrence.title,organization.name AS organizationName,
      organization.time_zone AS timeZone,occurrence.starts_at AS startsAt,occurrence.ends_at AS endsAt ${selection}
    JOIN organizations organization ON organization.id=listing.organization_id
    WHERE ${open} AND ${placeAvailable} ORDER BY occurrence.starts_at,listing.id LIMIT 50`).bind(now, now).all()).results
}

export async function getOwnApplications(ctx: CommandContext) {
  const now = ctx.clock.now(), session = liveSessionCondition(ctx.principal, now)
  return (await ctx.db.prepare(`SELECT listing.id,occurrence.title,organization.name AS organizationName,
      CASE WHEN ${confirmed} THEN 'confirmed' WHEN ${open} THEN 'pending' ELSE 'closed' END AS status
    ${ownApplications} JOIN organizations organization ON organization.id=listing.organization_id
    WHERE application.account_id=? AND (${session.sql}) ORDER BY application.applied_at DESC LIMIT 50`)
    .bind(now, ctx.principal.accountId, ...session.values).all()).results
}

export async function applyForOpportunity(ctx: CommandContext, listingId: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(listingId)) throw new Stage0Error('not_found')
  const now = ctx.clock.now(), session = liveSessionCondition(ctx.principal, now)
  // A submitted application is durable and does not reserve capacity.
  const saved = async () => ctx.db.prepare(`SELECT 1 FROM volunteer_recruitment_applications
    WHERE listing_id=? AND account_id=? AND (${session.sql})`).bind(listingId, ctx.principal.accountId, ...session.values).first()
  if (await saved()) return { applied: true }
  try {
    await guardedBatch(ctx, `(${session.sql}) AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND email_verified_at IS NOT NULL)
      AND EXISTS(SELECT 1 ${selection} WHERE listing.id=? AND ${open} AND ${placeAvailable})`,
    [...session.values, ctx.principal.accountId, listingId, now, now], [
      ctx.db.prepare(`INSERT INTO volunteer_recruitment_applications(listing_id,account_id,applied_at)
        VALUES(?,?,?) ON CONFLICT(listing_id,account_id) DO NOTHING`).bind(listingId, ctx.principal.accountId, now),
    ])
  } catch (error) {
    if (error instanceof Stage0Error && error.code === 'conflict' && await saved()) return { applied: true }
    throw error
  }
  return { applied: true }
}

function staffSelection(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown, update = false) {
  const value = exactObject(body, update ? ['programId','locationId','listed'] : ['programId','locationId'], true)
  const { programId, locationId, listed } = value
  if (typeof programId !== 'string' || typeof locationId !== 'string' ||
    ![programId, locationId].every(id => id.length > 0 && id.length <= 256 && !/\p{Cc}/u.test(id)) ||
    update && typeof listed !== 'boolean') throw new Stage0Error('invalid_input')
  const b = new Bindings(), now = ctx.clock.now()
  const scope = { kind: 'program_location' as const, programId, locationId }
  const target = `occurrence.organization_id=${b.add(organizationId)} AND occurrence.id=${b.add(occurrenceId)}
      AND occurrence.program_id=${b.add(programId)} AND occurrence.location_id=${b.add(locationId)}`
  const manage = volunteerWritePredicate(b, ctx.principal, organizationId, scope, 'schedule.manage', now)
  return { b, now, scope, target, manage, listed: listed === true }
}

export async function setRecruitmentListing(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown) {
  const { b, now, target, manage, listed } = staffSelection(ctx, organizationId, occurrenceId, body, true)
  const published = listed ? `AND occurrence.status='published' AND occurrence.starts_at>${b.add(now)}` : ''
  await guardedBatch(ctx, `EXISTS(SELECT 1 FROM volunteer_occurrences occurrence WHERE ${target} AND (${manage}) ${published})`, b.values, [
    ctx.db.prepare(`INSERT INTO volunteer_recruitment_listings VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(organization_id,occurrence_id) DO UPDATE SET listed=excluded.listed,updated_at=excluded.updated_at,
        actor_account_id=excluded.actor_account_id,session_id=excluded.session_id`)
      .bind(ctx.ids.next(), organizationId, occurrenceId, Number(listed), now, ctx.principal.accountId, ctx.principal.sessionId),
  ])
  return { listed }
}

export async function getRecruitmentReview(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown) {
  const { b, now, scope, target, manage } = staffSelection(ctx, organizationId, occurrenceId, body)
  const review = volunteerWritePredicate(b, ctx.principal, organizationId, scope, 'readiness.review', now)
  const readPeople = volunteerWritePredicate(b, ctx.principal, organizationId, scope, 'people.read', now)
  const selected = await ctx.db.prepare(`SELECT coalesce(listing.listed,0) AS listed,(${manage}) AS canManage,
      ((${review}) AND (${readPeople})) AS canReview FROM volunteer_occurrences occurrence
    LEFT JOIN volunteer_recruitment_listings listing ON listing.organization_id=occurrence.organization_id AND listing.occurrence_id=occurrence.id
    WHERE ${target} AND ((${manage}) OR ((${review}) AND (${readPeople})))`).bind(...b.values)
    .first<{ listed: number; canManage: number; canReview: number }>()
  if (!selected) throw new Stage0Error('not_found')
  const rows = selected.canReview ? await ctx.db.prepare(`SELECT account.id,account.display_name AS name,account.email,
      CASE WHEN ${confirmed} THEN 'confirmed' ELSE 'pending' END AS status
    ${ownApplications} JOIN accounts account ON account.id=application.account_id
    WHERE ${target} AND (${review}) AND (${readPeople})
    ORDER BY status DESC,application.applied_at,account.id LIMIT 50`).bind(...b.values).all() : null
  return { listed: !!selected.listed, canManage: !!selected.canManage, applicants: rows?.results ?? [] }
}
