import { normalizedEmail } from '../auth/contact'
import { secretDigest } from '../auth/secrets'
import { liveSessionCondition, loadLiveSession } from '../auth/sessions'
import type { CommandContext, Principal, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { prepareAssignment } from './assignment'
import { createGroupSignupLink, groupSignupProjection, prepareGroupSignupAdmission, revokeGroupSignupLink } from './group-signup'
import { groupChangeProjection, pendingChange, type GroupChange } from './group-booking-changes'
import { decideGroupMove, moveProjection, parseMove, pendingMove } from './group-moves'
import { volunteerWritePredicate, type VolunteerAction } from './policy'

type Scope = { kind: 'program_location'; programId: string; locationId: string }
export type GroupBookingOperation = 'reserve' | 'assign' | 'admit' | 'release' | 'release-decision' | 'increase-decision' | 'move-decision' | 'leader' | 'signup-link' | 'revoke-signup-link'
type BookingReference = { id: string; assignmentId: string | null; releasedPlaces: number | null }

function requiredText(value: unknown, limit = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /\p{Cc}/u.test(value)) {
    throw new Stage0Error('invalid_input')
  }
  return value.trim()
}

export const groupBookingStaffActions = ['assignment.manage', 'people.read', 'readiness.review'] as const satisfies readonly VolunteerAction[]

function staffScope(b: Bindings, ctx: RequestContext, principal: Principal, organizationId: string, scope: Scope): string {
  const now = ctx.clock.now()
  return groupBookingStaffActions.map(action => (
    volunteerWritePredicate(b, principal, organizationId, scope, action, now)
  )).map(predicate => `(${predicate})`).join(' AND ')
}

function resolveInput(operation: GroupBookingOperation, value: unknown) {
  const fields = operation === 'reserve' ? ['roleId', 'name', 'places']
    : operation === 'assign' ? ['personId'] : operation === 'admit' ? ['personId', 'applicantId']
    : operation === 'move-decision' ? ['changeId', 'decision', 'targetOccurrenceId', 'targetRoleId']
    : operation === 'release-decision' || operation === 'increase-decision' ? ['changeId', 'decision']
    : operation === 'leader' ? ['email'] : operation === 'signup-link' ? ['token']
      : operation === 'revoke-signup-link' ? ['linkId'] : []
  const input = exactObject(value, ['programId', 'locationId', ...fields], true)
  const scope: Scope = { kind: 'program_location', programId: requiredText(input.programId), locationId: requiredText(input.locationId) }
  return { scope, input, fields }
}

function isConflict(error: unknown): boolean {
  return (error instanceof Stage0Error && error.code === 'conflict')
    || (error instanceof Error && /volunteer_group_\w+_unavailable|volunteer_assignment_unavailable|UNIQUE constraint failed/.test(error.message))
}

export async function mutateGroupBooking(
  ctx: CommandContext, organizationId: string, occurrenceId: string, operation: GroupBookingOperation, bookingId: string | null, value: unknown,
) {
  requiredText(organizationId)
  requiredText(occurrenceId)
  if (operation !== 'reserve') requiredText(bookingId)
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey ?? '')) throw new Stage0Error('invalid_input')
  const { scope, input, fields } = resolveInput(operation, value)
  const id = bookingId ?? ctx.ids.next()
  const key = ctx.idempotencyKey
  const account = ctx.principal.accountId
  const now = ctx.clock.now()
  await loadLiveSession(ctx, ctx.principal)

  const b = new Bindings()
  const authorized = staffScope(b, ctx, ctx.principal, organizationId, scope)
  const occurrence = `EXISTS(SELECT 1 FROM volunteer_occurrences
    WHERE organization_id=${b.add(organizationId)} AND id=${b.add(occurrenceId)}
      AND program_id=${b.add(scope.programId)} AND location_id=${b.add(scope.locationId)})`
  const allowed = `(${authorized}) AND ${occurrence}`
  const allowedValues = [...b.values]
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...allowedValues).first()) throw new Stage0Error('not_found')

  if (operation === 'move-decision') return decideGroupMove(ctx, {
    organizationId, occurrenceId, bookingId: id, programId: scope.programId, locationId: scope.locationId, allowed, bindings: b,
  }, input)
  const linkScope = { organizationId, occurrenceId, bookingId: id, allowed, bindings: b }
  if (operation === 'signup-link') return createGroupSignupLink(ctx, linkScope, input.token)
  if (operation === 'revoke-signup-link') return revokeGroupSignupLink(ctx, linkScope, requiredText(input.linkId))
  const digest = await secretDigest(JSON.stringify([
    'volunteer-group-booking-v1', operation, occurrenceId, bookingId, scope.programId, scope.locationId,
    ...fields.map(field => input[field]),
  ]))

  const replay = async () => {
    const receipt = await ctx.db.prepare(`SELECT e.request_digest, e.booking_id AS id,
      e.assignment_id AS assignmentId, e.released_places AS releasedPlaces
      FROM volunteer_group_booking_events e JOIN volunteer_group_bookings g
        ON g.organization_id=e.organization_id AND g.id=e.booking_id
      WHERE e.organization_id=? AND e.actor_account_id=? AND e.idempotency_key=? AND g.occurrence_id=?`)
      .bind(organizationId, account, key, occurrenceId).first<BookingReference & { request_digest: string }>()
    if (!receipt) return null
    if (!await ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...allowedValues).first()) throw new Stage0Error('not_found')
    if (receipt.request_digest !== digest) throw new Stage0Error('conflict')
    return { id: receipt.id, assignmentId: receipt.assignmentId, releasedPlaces: receipt.releasedPlaces }
  }
  const existing = await replay()
  if (existing) return existing

  const event = (kind: string, assignmentId: string | null = null) => ctx.db.prepare(`INSERT INTO volunteer_group_booking_events
    (organization_id,booking_id,actor_account_id,session_id,request_id,idempotency_key,request_digest,kind,assignment_id,leader_account_id,released_places,created_at)
    SELECT organization_id,id,?,?,?,?,?,?,?,leader_account_id,CASE WHEN ?='released' THEN held_places END,?
    FROM volunteer_group_bookings WHERE organization_id=? AND id=?`)
    .bind(account, ctx.principal.sessionId, ctx.requestId, key, digest, kind, assignmentId, kind, now, organizationId, id)

  try {
    if (operation === 'reserve') {
      const roleId = requiredText(input.roleId)
      const name = requiredText(input.name, 120)
      const places = input.places
      if (typeof places !== 'number' || !Number.isSafeInteger(places) || places < 1 || places > 100_000) {
        throw new Stage0Error('invalid_input')
      }
      await guardedBatch(ctx, allowed, b.values, [
        ctx.db.prepare(`UPDATE volunteer_offers SET state='expired'
          WHERE organization_id=? AND occurrence_id=? AND state='offered' AND expires_at<=?`).bind(organizationId, occurrenceId, now),
        ctx.db.prepare(`INSERT INTO volunteer_group_bookings
          (organization_id,id,occurrence_id,role_id,name,reserved_places,held_places,created_at) VALUES(?,?,?,?,?,?,?,?)`)
          .bind(organizationId, id, occurrenceId, roleId, name, places, places, now),
        event('reserved'),
      ])
      return { id, assignmentId: null, releasedPlaces: null }
    }

    const booking = await ctx.db.prepare(`SELECT role_id AS roleId FROM volunteer_group_bookings
      WHERE organization_id=? AND occurrence_id=? AND id=?`).bind(organizationId, occurrenceId, id).first<{ roleId: string }>()
    if (!booking) throw new Stage0Error('not_found')
    const inBooking = `g.organization_id=${b.add(organizationId)} AND g.occurrence_id=${b.add(occurrenceId)} AND g.id=${b.add(id)}`
    if (operation === 'assign' || operation === 'admit') {
      const personId = requiredText(input.personId)
      const assignmentId = ctx.ids.next()
      const openPlace = `EXISTS(SELECT 1 FROM volunteer_group_bookings g
        WHERE ${inBooking} AND g.released_at IS NULL AND g.held_places>0)`
      const admission = operation === 'admit' ? await prepareGroupSignupAdmission(ctx, b, {
        organizationId, bookingId: id, occurrenceId, personId, roleId: booking.roleId, assignmentId,
        applicantId: requiredText(input.applicantId),
      }) : null
      await guardedBatch(ctx, `(${allowed}) AND ${openPlace} AND (${admission?.pending ?? '1'})`, b.values, [
        // Release a group hold just before the canonical assignment consumes it.
        // A failed assignment, association, or receipt rolls the hold back.
        ctx.db.prepare('UPDATE volunteer_group_bookings SET held_places=held_places-1 WHERE organization_id=? AND id=?').bind(organizationId, id),
        ...prepareAssignment(ctx, assignmentId, { organizationId, occurrenceId, personId, roleId: booking.roleId }),
        ctx.db.prepare('INSERT INTO volunteer_group_assignments(organization_id,booking_id,assignment_id) VALUES(?,?,?)')
          .bind(organizationId, id, assignmentId),
        ...(admission?.statements ?? []),
        event('assigned', assignmentId),
      ])
      return { id, assignmentId, releasedPlaces: null }
    }

    const releaseHolds = () => [
      event('released'),
      ctx.db.prepare('UPDATE volunteer_group_bookings SET held_places=0,released_at=? WHERE organization_id=? AND id=?')
        .bind(now, organizationId, id),
    ]
    if (operation === 'release') {
      const releasable = `EXISTS(SELECT 1 FROM volunteer_group_bookings g
        WHERE ${inBooking} AND g.released_at IS NULL AND NOT ${pendingChange} AND NOT ${pendingMove})`
      await guardedBatch(ctx, `(${allowed}) AND ${releasable}`, b.values, releaseHolds())
      const receipt = await replay()
      if (!receipt) throw new Stage0Error('configuration')
      return receipt
    }

    if (operation === 'release-decision' || operation === 'increase-decision') {
      const kind = operation === 'release-decision' ? 'release' : 'increase'
      const changeId = requiredText(input.changeId)
      const decision = input.decision
      if (decision !== 'approved' && decision !== 'declined') throw new Stage0Error('invalid_input')
      const load = () => ctx.db.prepare(`SELECT id,kind,outcome,requested_places AS requestedPlaces FROM volunteer_group_booking_changes
        WHERE organization_id=? AND booking_id=? AND id=?`).bind(organizationId, id, changeId).first<GroupChange>()
      const reviewed = (change: GroupChange) => {
        if (change.outcome !== decision) throw new Stage0Error('conflict')
        const places = decision === 'approved' ? change.requestedPlaces : null
        return { id, assignmentId: null, releasedPlaces: kind === 'release' ? places : null,
          ...(kind === 'increase' ? { addedPlaces: places } : {}) }
      }
      const existing = await load()
      if (!existing || existing.kind !== kind) throw new Stage0Error('not_found')
      if (existing.outcome !== 'pending') return reviewed(existing)
      // A stale count requires a new request. The capacity trigger also checks
      // remaining shift and role space after expiring obsolete holds.
      const countMatches = kind === 'release' ? 'g.held_places=q.requested_places' : 'g.reserved_places=q.expected_reserved_places'
      const currentHold = decision === 'approved' ? `AND g.released_at IS NULL AND ${countMatches}
        AND EXISTS(SELECT 1 FROM volunteer_occurrences o WHERE o.organization_id=g.organization_id AND o.id=g.occurrence_id
          AND o.status='published' AND o.starts_at>${b.add(now)})` : ''
      const pending = `EXISTS(SELECT 1 FROM volunteer_group_bookings g JOIN volunteer_group_booking_changes q
        ON q.organization_id=g.organization_id AND q.booking_id=g.id AND q.leader_account_id=g.leader_account_id
        WHERE ${inBooking} AND q.id=${b.add(changeId)} AND q.outcome='pending' ${currentHold})`
      const approved = decision === 'declined' ? [] : kind === 'release' ? releaseHolds() : [
        ctx.db.prepare(`UPDATE volunteer_offers SET state='expired' WHERE organization_id=? AND occurrence_id=?
          AND state='offered' AND expires_at<=?`).bind(organizationId, occurrenceId, now),
        ctx.db.prepare(`UPDATE volunteer_group_bookings SET reserved_places=reserved_places+?,held_places=held_places+?,
          capacity_change_id=? WHERE organization_id=? AND id=?`)
          .bind(existing.requestedPlaces, existing.requestedPlaces, changeId, organizationId, id),
      ]
      try {
        await guardedBatch(ctx, `(${allowed}) AND ${pending}`, b.values, [
          ctx.db.prepare(`UPDATE volunteer_group_booking_changes SET outcome=?,decided_at=?,coordinator_account_id=?,
            coordinator_session_id=?,coordinator_request_id=? WHERE id=?`)
            .bind(decision, now, account, ctx.principal.sessionId, ctx.requestId, changeId),
          ...approved,
        ])
      } catch (error) {
        if (!isConflict(error)) throw error
        if (!await ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...allowedValues).first()) throw new Stage0Error('not_found')
        const committed = await load()
        if (!committed || committed.outcome === 'pending') throw error
        return reviewed(committed)
      }
      return reviewed({ ...existing, outcome: decision })
    }

    const email = input.email === null ? null : normalizedEmail(input.email)
    const leader = email === null ? 'NULL' : '(SELECT id FROM accounts WHERE email=? AND email_verified_at IS NOT NULL AND disabled_at IS NULL)'
    const leaderExists = email === null ? '1' : `EXISTS(SELECT 1 FROM accounts WHERE email=${b.add(email)}
      AND email_verified_at IS NOT NULL AND disabled_at IS NULL)`
    await guardedBatch(ctx, `(${allowed}) AND ${leaderExists} AND EXISTS(SELECT 1 FROM volunteer_group_bookings g WHERE ${inBooking})`, b.values, [
      ctx.db.prepare(`UPDATE volunteer_group_bookings SET leader_account_id=${leader} WHERE organization_id=? AND id=?`)
        .bind(...(email === null ? [] : [email]), organizationId, id),
      ctx.db.prepare(`UPDATE volunteer_group_booking_changes SET outcome='declined',decided_at=?,coordinator_account_id=?,
        coordinator_session_id=?,coordinator_request_id=? WHERE organization_id=? AND booking_id=? AND outcome='pending'
        AND leader_account_id IS NOT (SELECT leader_account_id FROM volunteer_group_bookings WHERE organization_id=? AND id=?)`)
        .bind(now, account, ctx.principal.sessionId, ctx.requestId, organizationId, id, organizationId, id),
      ctx.db.prepare(`UPDATE volunteer_group_moves SET outcome='declined',decided_at=?,coordinator_account_id=?,
        coordinator_session_id=?,coordinator_request_id=? WHERE organization_id=? AND source_booking_id=? AND outcome='pending'
        AND leader_account_id IS NOT (SELECT leader_account_id FROM volunteer_group_bookings WHERE organization_id=? AND id=?)`)
        .bind(now, account, ctx.principal.sessionId, ctx.requestId, organizationId, id, organizationId, id),
      event('leader_changed'),
    ])
    return { id, assignmentId: null, releasedPlaces: null }
  } catch (error) {
    if (!isConflict(error)) throw error
    const committed = await replay()
    if (committed) return committed
    throw new Stage0Error('conflict')
  }
}

const groupMembers = `
  FROM volunteer_group_assignments m JOIN volunteer_assignments a
    ON a.organization_id=m.organization_id AND a.id=m.assignment_id AND a.status='confirmed'
  WHERE m.organization_id=g.organization_id AND m.booking_id=g.id`
const memberSummary = `COALESCE((SELECT json_group_array(json_object('name',name,'readiness',readiness)) FROM (
  SELECT p.display_name AS name,COALESCE(v.state,'pending') AS readiness
  FROM volunteer_group_assignments m JOIN volunteer_assignments a
    ON a.organization_id=m.organization_id AND a.id=m.assignment_id AND a.status='confirmed'
  JOIN volunteer_people p ON p.organization_id=a.organization_id AND p.id=a.person_id
  LEFT JOIN volunteer_effective_readiness v
    ON v.organization_id=a.organization_id AND v.occurrence_id=a.occurrence_id AND v.role_id=a.role_id AND v.person_id=a.person_id
  WHERE m.organization_id=g.organization_id AND m.booking_id=g.id
  ORDER BY p.display_name,a.id LIMIT 100)), '[]') AS members`

const bookingProjection = `g.id,g.name,g.reserved_places AS reservedPlaces,g.held_places AS heldPlaces,
  (SELECT count(*) ${groupMembers}) AS confirmedPlaces,
  g.released_at AS releasedAt,r.name AS role,o.title AS shift,o.starts_at AS startsAt`
const bookingFrom = `FROM volunteer_group_bookings g
  JOIN volunteer_occurrences o ON o.organization_id=g.organization_id AND o.id=g.occurrence_id
  JOIN volunteer_role_requirements r ON r.organization_id=g.organization_id AND r.occurrence_id=g.occurrence_id AND r.role_id=g.role_id`

type BookingRow = {
  id: string; name: string; reservedPlaces: number; heldPlaces: number; confirmedPlaces: number; releasedAt: number | null
  role: string; shift: string; startsAt: number; members: string
}

export async function listGroupBookings(
  ctx: RequestContext, principal: Principal, organizationId: string, occurrenceId: string, selectors: Record<string, string>,
) {
  const { scope } = resolveInput('release', selectors)
  await loadLiveSession(ctx, principal)
  const b = new Bindings()
  const policy = staffScope(b, ctx, principal, organizationId, scope)
  const scopedShift = `o.organization_id=${b.add(organizationId)} AND o.id=${b.add(occurrenceId)}
    AND o.program_id=${b.add(scope.programId)} AND o.location_id=${b.add(scope.locationId)}`
  const allowed = `(${policy}) AND ${scopedShift}`
  if (!await ctx.db.prepare(`SELECT 1 FROM volunteer_occurrences o WHERE ${allowed}`).bind(...b.values).first()) throw new Stage0Error('not_found')
  const rows = await ctx.db.prepare(`SELECT ${bookingProjection},g.role_id AS roleId,
    (g.leader_account_id IS NOT NULL) AS hasLeader,${groupChangeProjection},${moveProjection},${groupSignupProjection(b.add(ctx.clock.now()))},${memberSummary}
    ${bookingFrom} WHERE ${allowed} ORDER BY g.created_at,g.id LIMIT 101`)
    .bind(...b.values).all<BookingRow & { roleId: string; hasLeader: number; releaseRequested: number; changeRequest: string | null; moveRequest: string | null; signupLinkId: string | null; signupClosesAt: number | null; newSignupClosesAt: number; canIssueSignupLink: number; applicants: string }>()
  return {
    bookings: rows.results.slice(0, 100).map(row => ({ ...row, hasLeader: row.hasLeader === 1, canIssueSignupLink: row.canIssueSignupLink === 1, releaseRequested: row.releaseRequested === 1, changeRequest: row.changeRequest ? JSON.parse(row.changeRequest) as GroupChange : null, applicants: JSON.parse(row.applicants), moveRequest: parseMove(row.moveRequest), members: JSON.parse(row.members) })),
    truncated: rows.results.length > 100,
  }
}

/** The browser observes only bookings explicitly appointed to its signed-in account. */
export async function listLedGroupBookings(ctx: CommandContext) {
  await loadLiveSession(ctx, ctx.principal)
  const live = liveSessionCondition(ctx.principal, ctx.clock.now())
  const rows = await ctx.db.prepare(`SELECT ${bookingProjection},org.name AS organization,org.time_zone AS timeZone,
    (g.released_at IS NULL AND g.held_places>0 AND o.starts_at>?1) AS canRequestRelease,
    (g.released_at IS NULL AND o.starts_at>?1) AS canRequestIncrease,
    ${groupChangeProjection},${moveProjection},${memberSummary}
    ${bookingFrom} JOIN organizations org ON org.id=g.organization_id
    JOIN accounts leader ON leader.id=g.leader_account_id AND leader.disabled_at IS NULL AND leader.email_verified_at IS NOT NULL
    WHERE g.leader_account_id=? AND (${live.sql}) AND o.status='published' AND o.ends_at>? ORDER BY o.starts_at DESC,g.id LIMIT 101`)
    .bind(ctx.clock.now(), ctx.principal.accountId, ...live.values, ctx.clock.now()).all<BookingRow & { organization: string; timeZone: string; releaseRequested: number; changeRequest: string | null; moveRequest: string | null; canRequestRelease: number; canRequestIncrease: number }>()
  return { bookings: rows.results.slice(0, 100).map(row => ({ ...row, canRequestRelease: row.canRequestRelease === 1, canRequestIncrease: row.canRequestIncrease === 1, releaseRequested: row.releaseRequested === 1, changeRequest: row.changeRequest ? JSON.parse(row.changeRequest) as GroupChange : null, moveRequest: parseMove(row.moveRequest), members: JSON.parse(row.members) })), truncated: rows.results.length > 100 }
}
