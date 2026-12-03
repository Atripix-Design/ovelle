import { randomSecret, secretDigest, secretPattern } from '../auth/secrets'
import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { configuredGroupCutoff } from './group-signup-policy'

const week = 7 * 24 * 60 * 60 * 1000
const activeLink = (now: string) => `l.revoked_at IS NULL AND l.expires_at>${now}
  AND EXISTS(SELECT 1 FROM organization_memberships issuer WHERE issuer.id=l.issuer_membership_id
    AND issuer.organization_id=l.organization_id AND issuer.version=l.issuer_membership_version AND issuer.state='active')`
const bookingJoin = `JOIN volunteer_group_bookings g ON g.organization_id=l.organization_id AND g.id=l.booking_id
  JOIN volunteer_occurrences o ON o.organization_id=g.organization_id AND o.id=g.occurrence_id`
const openSignup = (now: string) => `${activeLink(now)} AND g.released_at IS NULL AND o.status='published' AND o.starts_at>${now}`
const signupClosesAt = 'min(l.expires_at,o.starts_at-l.cutoff_minutes*60000)'
const activeApplicant = "account.disabled_at IS NULL AND account.email_verified_at IS NOT NULL"

export function groupSignupProjection(now: string) {
  const newLinkDeadline = `min(${now}+${week},o.starts_at-${configuredGroupCutoff('g.organization_id')}*60000)`
  return `${newLinkDeadline} AS newSignupClosesAt,(${newLinkDeadline}>${now}) AS canIssueSignupLink,
    (SELECT l.id FROM volunteer_group_signup_links l WHERE l.organization_id=g.organization_id AND l.booking_id=g.id
      AND ${openSignup(now)} LIMIT 1) AS signupLinkId,
    (SELECT ${signupClosesAt} FROM volunteer_group_signup_links l WHERE l.organization_id=g.organization_id AND l.booking_id=g.id
      AND ${openSignup(now)} LIMIT 1) AS signupClosesAt,
    COALESCE((SELECT json_group_array(json_object('id',id,'name',name,'email',email)) FROM (
      SELECT a.id,account.display_name AS name,account.email
      FROM volunteer_group_signup_requests a
      JOIN volunteer_group_signup_links l ON l.organization_id=a.organization_id AND l.booking_id=a.booking_id AND l.id=a.link_id
      JOIN accounts account ON account.id=a.account_id
      WHERE a.organization_id=g.organization_id AND a.booking_id=g.id AND a.placement_id IS NULL
        AND ${openSignup(now)} AND ${activeApplicant}
      ORDER BY a.created_at,a.id LIMIT 100)), '[]') AS applicants`
}

export const groupReleaseRequested = `(g.released_at IS NULL AND g.held_places>0 AND EXISTS(
  SELECT 1 FROM volunteer_group_release_requests q WHERE q.organization_id=g.organization_id
    AND q.booking_id=g.id AND q.account_id=g.leader_account_id)) AS releaseRequested`

function tokenDigest(token: unknown) {
  if (typeof token !== 'string' || !secretPattern.test(token)) throw new Stage0Error('invalid_input')
  return secretDigest(token)
}

type StaffBooking = { organizationId: string; occurrenceId: string; bookingId: string; allowed: string; bindings: Bindings }
export async function createGroupSignupLink(ctx: CommandContext, scope: StaffBooking, token: unknown) {
  const digest = await tokenDigest(token)
  const { organizationId, occurrenceId, bookingId, allowed, bindings: b } = scope
  const time = ctx.clock.now()
  const now = b.add(time)
  const organization = b.add(organizationId)
  const booking = b.add(bookingId)
  const candidate = `g.organization_id=${organization} AND g.id=${booking} AND g.occurrence_id=${b.add(occurrenceId)}
    AND g.released_at IS NULL AND g.held_places>0 AND o.status='published' AND o.starts_at>${now}`
  const linkForBooking = `FROM volunteer_group_signup_links l ${bookingJoin} WHERE ${candidate} AND ${activeLink(now)}`
  const protectedReplay = async () => {
    const proof = b.values.length + 1
    return ctx.db.prepare(`SELECT l.id ${linkForBooking} AND (${allowed}) AND l.token_digest=?${proof}
      AND EXISTS(SELECT 1 FROM organization_memberships issuer
        WHERE issuer.id=l.issuer_membership_id AND issuer.account_id=?${proof + 1})`)
      .bind(...b.values, digest, ctx.principal.accountId).first<string>('id')
  }
  const url = `${ctx.config.origin}/volunteer#group=${String(token)}`
  const existing = await protectedReplay()
  if (existing) return { id: existing, url }
  const id = ctx.ids.next()
  try {
    await guardedBatch(ctx, `(${allowed}) AND EXISTS(SELECT 1 FROM volunteer_group_bookings g
      JOIN volunteer_occurrences o ON o.organization_id=g.organization_id AND o.id=g.occurrence_id WHERE ${candidate}
        AND o.starts_at-${configuredGroupCutoff('g.organization_id')}*60000>${now})
      AND NOT EXISTS(SELECT 1 ${linkForBooking})`, b.values, [
      ctx.db.prepare(`INSERT INTO volunteer_group_signup_links
        (organization_id,booking_id,id,token_digest,issuer_membership_id,issuer_membership_version,created_at,expires_at,cutoff_minutes)
        SELECT m.organization_id,?,?,?,m.id,m.version,?,?,${configuredGroupCutoff('m.organization_id')} FROM organization_memberships m
        WHERE m.organization_id=? AND m.account_id=? AND m.state='active'`)
        .bind(bookingId, id, digest, time, time + week, organizationId, ctx.principal.accountId),
    ])
  } catch (error) {
    if (!(error instanceof Stage0Error && error.code === 'conflict') &&
      !(error instanceof Error && /UNIQUE constraint failed/.test(error.message))) throw error
    const committed = await protectedReplay()
    if (committed) return { id: committed, url }
    throw new Stage0Error('conflict')
  }
  return { id, url }
}

export async function revokeGroupSignupLink(ctx: CommandContext, scope: StaffBooking, linkId: string) {
  const { organizationId, occurrenceId, bookingId, allowed, bindings: b } = scope
  await guardedBatch(ctx, `(${allowed}) AND EXISTS(SELECT 1 FROM volunteer_group_signup_links l ${bookingJoin}
    WHERE g.organization_id=${b.add(organizationId)} AND g.occurrence_id=${b.add(occurrenceId)}
      AND g.id=${b.add(bookingId)} AND l.id=${b.add(linkId)})`, b.values, [
    ctx.db.prepare(`UPDATE volunteer_group_signup_links SET revoked_at=COALESCE(revoked_at,?)
      WHERE organization_id=? AND booking_id=? AND id=?`).bind(ctx.clock.now(), organizationId, bookingId, linkId),
  ])
  return { id: linkId }
}

function ownSignup(ctx: CommandContext, digest: string) {
  const now = ctx.clock.now()
  const live = liveSessionCondition(ctx.principal, now)
  const from = `FROM volunteer_group_signup_links l ${bookingJoin}
    JOIN accounts account ON account.id=?
    WHERE l.token_digest=? AND ${openSignup('?')} AND ${activeApplicant} AND (${live.sql})`
  return { from, values: [ctx.principal.accountId, digest, now, now, ...live.values] }
}

export async function previewGroupSignup(ctx: CommandContext, token: unknown) {
  const { from, values } = ownSignup(ctx, await tokenDigest(token))
  const row = await ctx.db.prepare(`SELECT o.title, o.starts_at AS startsAt, ${signupClosesAt} AS signupClosesAt,
    (SELECT time_zone FROM organizations WHERE id=g.organization_id) AS timeZone,
    CASE WHEN EXISTS(SELECT 1 FROM volunteer_group_signup_requests a WHERE a.organization_id=g.organization_id
      AND a.booking_id=g.id AND a.account_id=account.id AND a.placement_id IS NOT NULL) THEN 'confirmed'
      WHEN EXISTS(SELECT 1 FROM volunteer_group_signup_requests a WHERE a.link_id=l.id
        AND a.account_id=account.id) THEN 'requested' WHEN ${signupClosesAt}<=? THEN 'closed' WHEN g.held_places>0 THEN 'open' ELSE 'filled' END AS status
    ${from}`).bind(ctx.clock.now(), ...values).first<{ title: string; startsAt: number; signupClosesAt: number; timeZone: string; status: 'open'|'requested'|'confirmed'|'filled'|'closed' }>()
  if (!row) throw new Stage0Error('not_found')
  return row
}

export async function requestGroupSignup(ctx: CommandContext, token: unknown) {
  const preview = await previewGroupSignup(ctx, token)
  if (preview.status === 'requested' || preview.status === 'confirmed') return { status: preview.status }
  if (preview.status !== 'open') throw new Stage0Error('conflict')
  const { from, values } = ownSignup(ctx, await tokenDigest(token))
  const available = `${from} AND ${signupClosesAt}>? AND g.held_places>0 AND (SELECT count(*) FROM volunteer_group_signup_requests a
    WHERE a.link_id=l.id AND a.placement_id IS NULL)<100`
  const intakeValues = [...values, ctx.clock.now()]
  try {
    await guardedBatch(ctx, `EXISTS(SELECT 1 ${available})`, intakeValues, [
      ctx.db.prepare(`INSERT INTO volunteer_group_signup_requests(id,organization_id,booking_id,link_id,account_id,created_at)
        SELECT ?,g.organization_id,g.id,l.id,account.id,? ${available}
        ON CONFLICT(organization_id,booking_id,account_id) DO UPDATE SET id=excluded.id,link_id=excluded.link_id,created_at=excluded.created_at
          WHERE volunteer_group_signup_requests.placement_id IS NULL AND volunteer_group_signup_requests.link_id<>excluded.link_id`)
        .bind(ctx.ids.next(), ctx.clock.now(), ...intakeValues),
    ])
  } catch (error) {
    if (!(error instanceof Stage0Error && error.code === 'conflict')) throw error
    const latest = await previewGroupSignup(ctx, token)
    if (latest.status === 'requested' || latest.status === 'confirmed') return { status: latest.status }
    throw error
  }
  return { status: 'requested' }
}

export async function prepareGroupSignupAdmission(ctx: CommandContext, b: Bindings, input: {
  organizationId: string; bookingId: string; occurrenceId: string; roleId: string; personId: string; applicantId: string; assignmentId: string
}) {
  const { organizationId, bookingId, occurrenceId, roleId, personId, applicantId, assignmentId } = input
  const time = ctx.clock.now()
  const membership = `FROM volunteer_group_signup_requests a
    JOIN volunteer_group_signup_links l ON l.organization_id=a.organization_id AND l.booking_id=a.booking_id AND l.id=a.link_id
    ${bookingJoin} JOIN accounts account ON account.id=a.account_id
    WHERE a.organization_id=${b.add(organizationId)} AND a.booking_id=${b.add(bookingId)} AND a.id=${b.add(applicantId)}
      AND a.placement_id IS NULL AND ${activeApplicant} AND ${openSignup(b.add(time))}`
  const placementId = ctx.ids.next()
  // Give an approved account the ordinary portal placement identity. No second
  // invitation URL is issued, and the random invitation secret is discarded.
  const digest = await secretDigest(randomSecret())
  return { pending: `EXISTS(SELECT 1 ${membership})`, statements: [
    ctx.db.prepare(`UPDATE volunteer_portal_invitations SET revoked_at=? WHERE organization_id=? AND occurrence_id=?
      AND role_id=? AND person_id=? AND assignment_id IS NULL AND revoked_at IS NULL`)
      .bind(time, organizationId, occurrenceId, roleId, personId),
    ctx.db.prepare(`INSERT INTO volunteer_portal_invitations
      (id,token_digest,organization_id,occurrence_id,role_id,person_id,contact_proof,
      issuer_membership_id,issuer_membership_version,created_at,expires_at)
      SELECT ?,?,?,?,?,?,?,m.id,m.version,?,? FROM organization_memberships m
      WHERE m.organization_id=? AND m.account_id=? AND m.state='active'`)
      .bind(placementId, digest, organizationId, occurrenceId, roleId, personId, randomSecret(), time, time + week,
        organizationId, ctx.principal.accountId),
    ctx.db.prepare(`UPDATE volunteer_portal_invitations SET account_id=(SELECT account_id FROM volunteer_group_signup_requests
      WHERE organization_id=? AND booking_id=? AND id=?),assignment_id=? WHERE id=?`)
      .bind(organizationId, bookingId, applicantId, assignmentId, placementId),
    ctx.db.prepare(`UPDATE volunteer_group_signup_requests SET placement_id=? WHERE organization_id=? AND booking_id=? AND id=?`)
      .bind(placementId, organizationId, bookingId, applicantId),
  ] }
}

export async function requestGroupRelease(ctx: CommandContext, bookingId: string) {
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  const booking = await ctx.db.prepare(`SELECT g.organization_id AS organizationId FROM volunteer_group_bookings g
    JOIN accounts account ON account.id=g.leader_account_id
    WHERE g.id=? AND account.id=? AND ${activeApplicant} AND (${session.sql})`)
    .bind(bookingId, ctx.principal.accountId, ...session.values).first<{ organizationId: string }>()
  if (!booking) throw new Stage0Error('not_found')
  const eligible = `EXISTS(SELECT 1 FROM volunteer_group_bookings g
    JOIN accounts account ON account.id=g.leader_account_id
    JOIN volunteer_occurrences o ON o.organization_id=g.organization_id AND o.id=g.occurrence_id
    WHERE g.organization_id=? AND g.id=? AND account.id=? AND ${activeApplicant}
      AND g.released_at IS NULL AND g.held_places>0 AND o.status='published' AND o.starts_at>?)`
  await guardedBatch(ctx, `(${session.sql}) AND ${eligible}`,
    [...session.values, booking.organizationId, bookingId, ctx.principal.accountId, now], [
      ctx.db.prepare(`INSERT INTO volunteer_group_release_requests(organization_id,booking_id,account_id,requested_at)
        VALUES(?,?,?,?) ON CONFLICT DO NOTHING`).bind(booking.organizationId, bookingId, ctx.principal.accountId, now),
    ])
  return { requested: true }
}
