import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'

export const pendingMove = `EXISTS(SELECT 1 FROM volunteer_group_moves m
  WHERE m.organization_id=g.organization_id AND m.source_booking_id=g.id AND m.outcome='pending')`
const moveJSON = `json_object('id',m.id,'outcome',m.outcome,'preferredDate',m.preferred_date,
  'preferredRole',m.preferred_role,'targetTitle',m.target_title,'targetRole',m.target_role,'targetStartsAt',m.target_starts_at)`
export const moveProjection = `(SELECT ${moveJSON} FROM volunteer_group_moves m
  WHERE m.organization_id=g.organization_id AND m.source_booking_id=g.id AND m.leader_account_id=g.leader_account_id
  ORDER BY m.requested_at DESC,m.rowid DESC LIMIT 1) AS moveRequest`
type MoveRequest = {
  id: string; outcome: 'pending' | 'approved' | 'declined'; preferredDate: string | null; preferredRole: string | null
  targetTitle: string | null; targetRole: string | null; targetStartsAt: number | null
}
export const parseMove = (value: string | null) => value === null ? null : JSON.parse(value) as MoveRequest

function preferredDate(value: unknown) {
  if (value === null) return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Stage0Error('invalid_input')
  const date = new Date(value + 'T00:00:00Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Stage0Error('invalid_input')
  return value
}
function optionalText(value: unknown, limit: number) {
  if (value === null) return null
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /\p{Cc}/u.test(value)) throw new Stage0Error('invalid_input')
  return value.trim()
}
function conflict(error: unknown) {
  return error instanceof Stage0Error && error.code === 'conflict'
    || error instanceof Error && /UNIQUE constraint failed|volunteer_group_capacity_unavailable/.test(error.message)
}

export async function requestGroupMove(ctx: CommandContext, bookingId: string, value: unknown) {
  const input = exactObject(value, ['preferredDate', 'preferredRole'], true)
  const date = preferredDate(input.preferredDate), role = optionalText(input.preferredRole, 200)
  const key = ctx.idempotencyKey
  if ((!date && !role) || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new Stage0Error('invalid_input')
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  const own = `FROM volunteer_group_bookings g
    JOIN volunteer_occurrences o ON o.organization_id=g.organization_id AND o.id=g.occurrence_id
    JOIN accounts a ON a.id=g.leader_account_id AND a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL
    WHERE g.id=? AND a.id=? AND o.status='published' AND o.ends_at>? AND (${session.sql})`
  const values = [bookingId, ctx.principal.accountId, now, ...session.values]
  const read = async () => {
    const row = await ctx.db.prepare(`SELECT (SELECT ${moveJSON} FROM volunteer_group_moves m
      WHERE m.organization_id=g.organization_id AND m.source_booking_id=g.id AND m.leader_account_id=g.leader_account_id
      AND (m.request_key=? OR m.outcome='pending') ORDER BY CASE WHEN m.request_key=? THEN 0 ELSE 1 END LIMIT 1) AS moveRequest
      ${own}`).bind(key, key, ...values).first<{ moveRequest: string | null }>()
    if (!row) throw new Stage0Error('not_found')
    const previous = parseMove(row.moveRequest)
    if (previous && (previous.preferredDate !== date || previous.preferredRole !== role)) throw new Stage0Error('conflict')
    return previous
  }
  const previous = await read()
  if (previous) return { moveRequest: previous }
  const eligible = `${own} AND g.released_at IS NULL AND o.starts_at>? AND NOT ${pendingMove}
    AND NOT EXISTS(SELECT 1 FROM volunteer_group_booking_changes q
      WHERE q.organization_id=g.organization_id AND q.booking_id=g.id AND q.outcome='pending')`
  try {
    await guardedBatch(ctx, `EXISTS(SELECT 1 ${eligible})`, [...values, now], [
      ctx.db.prepare(`INSERT INTO volunteer_group_moves
        (id,organization_id,source_booking_id,leader_account_id,leader_session_id,request_key,requested_at,preferred_date,preferred_role)
        SELECT ?,g.organization_id,g.id,g.leader_account_id,?,?,?,?,? ${eligible}`)
        .bind(ctx.ids.next(), ctx.principal.sessionId, key, now, date, role, ...values, now),
    ])
  } catch (error) {
    if (!conflict(error)) throw error
    const saved = await read()
    if (!saved) throw new Stage0Error('conflict')
    return { moveRequest: saved }
  }
  return { moveRequest: await read() }
}

type StaffBooking = {
  organizationId: string; occurrenceId: string; bookingId: string; programId: string; locationId: string
  allowed: string; bindings: Bindings
}
type DecisionRow = {
  outcome: MoveRequest['outcome']; preferredDate: string | null; preferredRole: string | null; sourceRole: string
  targetBookingId: string | null; targetOccurrenceId: string | null; targetRoleId: string | null
}
export async function decideGroupMove(ctx: CommandContext, scope: StaffBooking, value: Record<string, unknown>) {
  const { organizationId, occurrenceId, bookingId, programId, locationId, allowed, bindings: b } = scope
  const changeId = optionalText(value.changeId, 256)
  const decision = value.decision
  const targetOccurrenceId = optionalText(value.targetOccurrenceId, 256), targetRoleId = optionalText(value.targetRoleId, 256)
  if (!changeId || (decision !== 'approved' && decision !== 'declined')
    || (decision === 'approved' ? !targetOccurrenceId || !targetRoleId : !!targetOccurrenceId || !!targetRoleId)) {
    throw new Stage0Error('invalid_input')
  }
  const read = () => ctx.db.prepare(`SELECT m.outcome,m.preferred_date AS preferredDate,m.preferred_role AS preferredRole,
    r.name AS sourceRole,m.target_booking_id AS targetBookingId,m.target_occurrence_id AS targetOccurrenceId,m.target_role_id AS targetRoleId
    FROM volunteer_group_moves m JOIN volunteer_group_bookings g ON g.organization_id=m.organization_id AND g.id=m.source_booking_id
    JOIN volunteer_role_requirements r ON r.organization_id=g.organization_id AND r.occurrence_id=g.occurrence_id AND r.role_id=g.role_id
    WHERE m.organization_id=? AND m.source_booking_id=? AND m.id=? AND g.occurrence_id=?`)
    .bind(organizationId, bookingId, changeId, occurrenceId).first<DecisionRow>()
  const saved = await read()
  if (!saved) throw new Stage0Error('not_found')
  const result = (row: DecisionRow) => {
    if (row.outcome !== decision || row.targetOccurrenceId !== targetOccurrenceId || row.targetRoleId !== targetRoleId) throw new Stage0Error('conflict')
    return { id: changeId, outcome: row.outcome, targetBookingId: row.targetBookingId }
  }
  if (saved.outcome !== 'pending') return result(saved)
  const now = ctx.clock.now()
  const allowedValues = [...b.values]
  const pending = `EXISTS(SELECT 1 FROM volunteer_group_moves m
    JOIN volunteer_group_bookings g ON g.organization_id=m.organization_id AND g.id=m.source_booking_id
    WHERE m.organization_id=${b.add(organizationId)} AND m.source_booking_id=${b.add(bookingId)}
      AND m.id=${b.add(changeId)} AND g.leader_account_id=m.leader_account_id AND m.outcome='pending')`
  const audit = [now, ctx.principal.accountId, ctx.principal.sessionId, ctx.requestId] as const
  try {
    if (decision === 'declined') {
      await guardedBatch(ctx, `(${allowed}) AND ${pending}`, b.values, [
        ctx.db.prepare(`UPDATE volunteer_group_moves SET outcome='declined',decided_at=?,coordinator_account_id=?,
          coordinator_session_id=?,coordinator_request_id=? WHERE id=?`).bind(...audit, changeId),
      ])
      return { id: changeId, outcome: decision, targetBookingId: null }
    }

    const target = await ctx.db.prepare(`SELECT o.title,o.starts_at AS startsAt,r.name AS role,org.time_zone AS timeZone
      FROM volunteer_occurrences o JOIN volunteer_role_requirements r ON r.organization_id=o.organization_id AND r.occurrence_id=o.id
      JOIN organizations org ON org.id=o.organization_id
      WHERE o.organization_id=? AND o.program_id=? AND o.location_id=? AND o.id=? AND r.role_id=? AND o.status='published'`)
      .bind(organizationId, programId, locationId, targetOccurrenceId, targetRoleId)
      .first<{ title: string; startsAt: number; role: string; timeZone: string }>()
    if (!target) throw new Stage0Error('not_found')
    const dateMatches = saved.preferredDate
      ? new Intl.DateTimeFormat('sv-SE', { timeZone: target.timeZone, dateStyle: 'short' }).format(target.startsAt) === saved.preferredDate
      : targetOccurrenceId === occurrenceId
    if (!dateMatches || target.role.toLowerCase() !== (saved.preferredRole ?? saved.sourceRole).toLowerCase()) {
      throw new Stage0Error('conflict')
    }

    const current = b.add(now)
    const source = `EXISTS(SELECT 1 FROM volunteer_group_bookings g JOIN volunteer_occurrences o
      ON o.organization_id=g.organization_id AND o.id=g.occurrence_id
      WHERE g.organization_id=${b.add(organizationId)} AND g.id=${b.add(bookingId)} AND g.released_at IS NULL
      AND g.held_places=g.reserved_places AND o.status='published' AND o.starts_at>${current}
      AND (g.occurrence_id<>${b.add(targetOccurrenceId)} OR g.role_id<>${b.add(targetRoleId)})
      AND NOT EXISTS(SELECT 1 FROM volunteer_group_assignments x JOIN volunteer_assignments a
        ON a.organization_id=x.organization_id AND a.id=x.assignment_id AND a.status='confirmed'
        WHERE x.organization_id=g.organization_id AND x.booking_id=g.id))`
    const destination = `EXISTS(SELECT 1 FROM volunteer_occurrences o JOIN volunteer_role_requirements r
      ON r.organization_id=o.organization_id AND r.occurrence_id=o.id
      JOIN organizations org ON org.id=o.organization_id
      WHERE o.organization_id=${b.add(organizationId)} AND o.program_id=${b.add(programId)} AND o.location_id=${b.add(locationId)}
        AND o.id=${b.add(targetOccurrenceId)} AND r.role_id=${b.add(targetRoleId)}
        AND o.status='published' AND o.starts_at>${current} AND o.starts_at=${b.add(target.startsAt)}
        AND o.title=${b.add(target.title)} AND r.name=${b.add(target.role)} AND org.time_zone=${b.add(target.timeZone)})`
    const targetBookingId = ctx.ids.next()
    // Free the original hold before reserving the target. The canonical booking
    // trigger enforces both capacity pools; failure rolls the entire transfer back.
    await guardedBatch(ctx, `(${allowed}) AND ${pending} AND ${source} AND ${destination}`, b.values, [
      ctx.db.prepare(`UPDATE volunteer_offers SET state='expired' WHERE organization_id=? AND occurrence_id=?
        AND state='offered' AND expires_at<=?`).bind(organizationId, targetOccurrenceId, now),
      ctx.db.prepare(`UPDATE volunteer_group_bookings SET held_places=0,released_at=? WHERE organization_id=? AND id=?`).bind(now, organizationId, bookingId),
      ctx.db.prepare(`INSERT INTO volunteer_group_bookings
        (organization_id,id,occurrence_id,role_id,name,reserved_places,held_places,leader_account_id,created_at)
        SELECT organization_id,?,?,?,name,reserved_places,reserved_places,leader_account_id,?
        FROM volunteer_group_bookings WHERE organization_id=? AND id=?`)
        .bind(targetBookingId, targetOccurrenceId, targetRoleId, now, organizationId, bookingId),
      ctx.db.prepare(`UPDATE volunteer_group_moves SET outcome='approved',decided_at=?,coordinator_account_id=?,
        coordinator_session_id=?,coordinator_request_id=?,target_booking_id=?,target_occurrence_id=?,target_role_id=?,
        target_title=?,target_role=?,target_starts_at=? WHERE id=?`)
        .bind(...audit, targetBookingId, targetOccurrenceId, targetRoleId, target.title, target.role, target.startsAt, changeId),
    ])
    return { id: changeId, outcome: decision, targetBookingId }
  } catch (error) {
    if (!conflict(error)) throw error
    if (!await ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...allowedValues).first()) throw new Stage0Error('not_found')
    const latest = await read()
    if (latest?.outcome === 'pending' || !latest) throw new Stage0Error('conflict')
    return result(latest)
  }
}
