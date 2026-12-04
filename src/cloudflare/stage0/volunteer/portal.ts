import { normalizedEmail } from '../auth/contact'
import { randomSecret, secretDigest, secretMac, secretPattern } from '../auth/secrets'
import { liveSessionCondition, loadLiveSession } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { prepareAssignment } from './assignment'
import { submitPersonalHours } from './hours'
import { volunteerWritePredicate } from './policy'
import { prepareOfferAcceptance } from './waitlist'

const week = 7 * 24 * 60 * 60 * 1_000
const slotJoin = `JOIN volunteer_occurrences o ON o.organization_id=i.organization_id AND o.id=i.occurrence_id
  JOIN volunteer_role_requirements r ON r.organization_id=i.organization_id AND r.occurrence_id=i.occurrence_id AND r.role_id=i.role_id`
const activeIssuer = `EXISTS(SELECT 1 FROM organization_memberships issuer
  WHERE issuer.id=i.issuer_membership_id AND issuer.organization_id=i.organization_id
    AND issuer.version=i.issuer_membership_version AND issuer.state='active')`
const replacementJoins = `LEFT JOIN volunteer_replacement_links link ON link.invitation_id=i.id
  LEFT JOIN volunteer_offers replacement ON replacement.organization_id=link.organization_id AND replacement.id=link.offer_id`
const activeInvite = `i.revoked_at IS NULL AND i.expires_at>? AND o.status='published'
  AND o.starts_at>? AND (${activeIssuer})
  AND (link.invitation_id IS NULL OR replacement.state='offered' AND replacement.expires_at>?)`

type Invite = {
  id: string
  organizationId: string
  occurrenceId: string
  personId: string
  roleId: string
  assignmentId: string | null
  offerId: string | null
  offerDeadline: number | null
  title: string
  organizationName: string
  role: string
  startsAt: number
  endsAt: number
  timeZone: string
}
type Placement = {
  id: string
  organizationId: string
  assignmentId: string
  programId: string
  locationId: string
  title: string
  organizationName: string
  role: string
  startsAt: number
  endsAt: number
  timeZone: string
  assignmentStatus: 'confirmed'|'canceled'
  checkedInAt: number | null
  checkedOutAt: number | null
  hoursState: 'pending'|'clarification'|'approved'|'rejected'|null
  approvedMinutes: number | null
}

export async function createPortalInvite(ctx: CommandContext, organizationId: string, value: unknown) {
  const input = exactObject(value, ['programId', 'locationId', 'occurrenceId', 'personId', 'roleId', 'email', 'offerId'])
  const { occurrenceId, personId, roleId, programId, locationId } = input as Record<string, string>
  const offerId = input.offerId
  for (const item of [occurrenceId, personId, roleId, programId, locationId, ...(offerId !== undefined ? [offerId] : [])]) {
    if (typeof item !== 'string' || !item.trim() || item.length > 256 || /\p{Cc}/u.test(item)) throw new Stage0Error('invalid_input')
  }
  const email = normalizedEmail(input.email)
  const now = ctx.clock.now()
  const b = new Bindings()
  const policy = volunteerWritePredicate(b, ctx.principal, organizationId, { kind: 'program_location', programId, locationId }, 'assignment.manage', now)
  const org = b.add(organizationId), occurrence = b.add(occurrenceId), role = b.add(roleId), person = b.add(personId), time = b.add(now)
  const scope = `EXISTS(SELECT 1 FROM volunteer_occurrences o
    JOIN volunteer_effective_readiness r ON r.organization_id=o.organization_id AND r.occurrence_id=o.id
    WHERE o.organization_id=${org} AND o.id=${occurrence} AND o.program_id=${b.add(programId)}
      AND o.location_id=${b.add(locationId)} AND o.status='published' AND o.starts_at>${time}
      AND r.role_id=${role} AND r.person_id=${person} AND r.state='ready')`
  const matchingOffer = `SELECT 1 FROM volunteer_offers x WHERE x.organization_id=${org} AND x.occurrence_id=${occurrence}
    AND x.role_id=${role} AND x.person_id=${person} AND x.state='offered' AND x.expires_at>${time}`
  const offered = typeof offerId === 'string' ? `EXISTS(${matchingOffer} AND x.id=${b.add(offerId)})` : `NOT EXISTS(${matchingOffer})`
  const id = ctx.ids.next()
  const token = randomSecret()
  const digest = await secretDigest(token)
  const contact = await secretMac(token, ['volunteer-invite-contact-v1', email])
  // Reissuing the link removes authority from the previous unclaimed copy.
  await guardedBatch(ctx, `(${policy}) AND ${scope} AND ${offered}`, b.values, [
    ctx.db.prepare(`UPDATE volunteer_portal_invitations SET revoked_at=? WHERE organization_id=? AND occurrence_id=? AND role_id=?
      AND person_id=? AND assignment_id IS NULL AND revoked_at IS NULL`).bind(now, organizationId, occurrenceId, roleId, personId),
    ctx.db.prepare(`INSERT INTO volunteer_portal_invitations(id,token_digest,organization_id,occurrence_id,person_id,role_id,contact_proof,
        issuer_membership_id,issuer_membership_version,created_at,expires_at)
      SELECT ?,?,?,?,?,?,?,m.id,m.version,?,? FROM organization_memberships m WHERE m.organization_id=? AND m.account_id=? AND m.state='active'`)
      .bind(id, digest, organizationId, occurrenceId, personId, roleId, contact, now, now + week, organizationId, ctx.principal.accountId),
    ...(typeof offerId === 'string' ? [ctx.db.prepare(`INSERT INTO volunteer_replacement_links(invitation_id,organization_id,offer_id)
      VALUES(?,?,?)`).bind(id, organizationId, offerId)] : []),
  ])
  return { url: `${ctx.config.origin}/volunteer#${token}` }
}

async function ownInvite(ctx: CommandContext, proof: { digest: string; contact: string }): Promise<Invite> {
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  const row = await ctx.db.prepare(`SELECT i.id,i.organization_id AS organizationId,i.occurrence_id AS occurrenceId,i.person_id AS personId,
      i.role_id AS roleId,i.assignment_id AS assignmentId,replacement.id AS offerId,MIN(replacement.expires_at,i.expires_at,o.starts_at) AS offerDeadline,o.title,org.name AS organizationName,r.name AS role,o.starts_at AS startsAt,
      o.ends_at AS endsAt,org.time_zone AS timeZone
    FROM volunteer_portal_invitations i ${slotJoin} ${replacementJoins} JOIN organizations org ON org.id=i.organization_id
    JOIN accounts account ON account.id=? AND account.email_verified_at IS NOT NULL
    WHERE i.token_digest=? AND i.contact_proof=? AND (${session.sql}) AND ((i.assignment_id IS NULL AND ${activeInvite}) OR i.account_id=account.id)`)
    .bind(ctx.principal.accountId, proof.digest, proof.contact, ...session.values, now, now, now).first<Invite>()
  if (!row) throw new Stage0Error('not_found')
  return row
}

async function inviteProof(ctx: CommandContext, token: unknown) {
  if (typeof token !== 'string' || !secretPattern.test(token)) throw new Stage0Error('invalid_input')
  const email = await ctx.db.prepare('SELECT email FROM accounts WHERE id=? AND email_verified_at IS NOT NULL AND disabled_at IS NULL')
    .bind(ctx.principal.accountId).first<string>('email')
  if (!email) throw new Stage0Error('not_found')
  // The token keys the contact proof, so a database read cannot enumerate invited email addresses.
  return { digest: await secretDigest(token), contact: await secretMac(token, ['volunteer-invite-contact-v1', email]) }
}

export async function previewPortalInvite(ctx: CommandContext, token: unknown) {
  const { title, organizationName, role, startsAt, endsAt, timeZone, assignmentId, offerDeadline } = await ownInvite(ctx, await inviteProof(ctx, token))
  return { title, organizationName, role, startsAt, endsAt, timeZone, accepted: assignmentId !== null, ...(offerDeadline !== null ? { replacement: true, offerDeadline } : {}) }
}

export async function acceptPortalInvite(ctx: CommandContext, token: unknown) {
  const proof = await inviteProof(ctx, token)
  const invite = await ownInvite(ctx, proof)
  if (invite.assignmentId !== null) return { id: invite.id }
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  const assignmentId = ctx.ids.next()
  try {
    // Existing assignment triggers enforce readiness, held places, capacity and shift conflicts.
    await guardedBatch(ctx, `(${session.sql}) AND EXISTS(SELECT 1 FROM volunteer_portal_invitations i ${slotJoin} ${replacementJoins}
      JOIN accounts account ON account.id=? AND account.email_verified_at IS NOT NULL
      WHERE i.id=? AND i.contact_proof=? AND i.assignment_id IS NULL AND ${activeInvite})`,
    [...session.values, ctx.principal.accountId, invite.id, proof.contact, now, now, now], [
      ...(invite.offerId ? prepareOfferAcceptance(ctx, invite.organizationId, invite.offerId, null) : []),
      ...prepareAssignment(ctx, assignmentId, invite),
      ctx.db.prepare('UPDATE volunteer_portal_invitations SET account_id=?,assignment_id=? WHERE id=?')
        .bind(ctx.principal.accountId, assignmentId, invite.id),
    ])
  } catch (error) {
    if ((error instanceof Stage0Error && error.code === 'conflict') ||
      (error instanceof Error && /volunteer_assignment_unavailable|UNIQUE constraint failed/.test(error.message))) {
      const latest = await ownInvite(ctx, proof)
      if (latest.assignmentId !== null) return { id: latest.id }
      throw new Stage0Error('conflict')
    }
    throw error
  }
  return { id: invite.id }
}

export async function listPortalPlacements(ctx: CommandContext) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const rows = await ctx.db.prepare(`SELECT i.id,
      o.title,org.name AS organizationName,r.name AS role,o.starts_at AS startsAt,o.ends_at AS endsAt,org.time_zone AS timeZone,
      a.status AS assignmentStatus,t.checked_in_at AS checkedInAt,t.checked_out_at AS checkedOutAt,h.state AS hoursState,
      CASE WHEN h.state='approved' THEN decision.approved_minutes END AS approvedMinutes
    FROM volunteer_portal_invitations i ${slotJoin} JOIN organizations org ON org.id=i.organization_id
    JOIN volunteer_assignments a ON a.organization_id=i.organization_id AND a.id=i.assignment_id
    LEFT JOIN volunteer_effective_attendance t ON t.organization_id=a.organization_id AND t.assignment_id=a.id
    LEFT JOIN volunteer_hours_submissions h ON h.organization_id=a.organization_id AND h.assignment_id=a.id
    LEFT JOIN volunteer_hours_decisions decision ON decision.organization_id=h.organization_id AND decision.submission_id=h.id
      AND decision.rowid=(SELECT max(last.rowid) FROM volunteer_hours_decisions last WHERE last.organization_id=h.organization_id AND last.submission_id=h.id)
    WHERE i.account_id=? AND (${session.sql}) ORDER BY o.starts_at DESC,i.id LIMIT 50`)
    .bind(ctx.principal.accountId, ...session.values).all<Omit<Placement, 'organizationId'|'assignmentId'|'programId'|'locationId'>>()
  return rows.results
}

export async function submitPortalHours(ctx: CommandContext, inviteId: string, value: unknown) {
  await loadLiveSession(ctx, ctx.principal)
  const hours = exactObject(value, ['startAt', 'endAt', 'breakMinutes'], true)
  const row = await ctx.db.prepare(`SELECT i.organization_id AS organizationId,i.assignment_id AS assignmentId,
      o.program_id AS programId,o.location_id AS locationId
    FROM volunteer_portal_invitations i ${slotJoin} WHERE i.id=? AND i.account_id=? AND i.assignment_id IS NOT NULL`)
    .bind(inviteId, ctx.principal.accountId).first<Pick<Placement, 'organizationId'|'assignmentId'|'programId'|'locationId'>>()
  if (!row) throw new Stage0Error('not_found')
  await submitPersonalHours(ctx, { ...row, ...hours })
  return { submitted: true }
}
