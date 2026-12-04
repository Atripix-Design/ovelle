import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'

export type GroupChange = { id: string; outcome: 'pending' | 'approved' | 'declined'; requestedPlaces: number }
export const pendingChange = `EXISTS(SELECT 1 FROM volunteer_group_booking_changes q
  WHERE q.organization_id=g.organization_id AND q.booking_id=g.id AND q.outcome='pending')`
export const groupChangeProjection = `(SELECT json_object('id',q.id,'outcome',q.outcome,'requestedPlaces',q.requested_places)
  FROM volunteer_group_booking_changes q WHERE q.organization_id=g.organization_id
    AND q.booking_id=g.id AND q.leader_account_id=g.leader_account_id
  ORDER BY q.requested_at DESC,q.rowid DESC LIMIT 1) AS changeRequest,
  ${pendingChange} AS releaseRequested`

export async function requestGroupRelease(ctx: CommandContext, bookingId: string, value: unknown) {
  const { expectedHeldPlaces } = exactObject(value, ['expectedHeldPlaces'])
  if (expectedHeldPlaces !== undefined && (typeof expectedHeldPlaces !== 'number'
    || !Number.isSafeInteger(expectedHeldPlaces) || expectedHeldPlaces < 1 || expectedHeldPlaces > 100_000)) throw new Stage0Error('invalid_input')
  const key = ctx.idempotencyKey || null
  if (key && !/^[A-Za-z0-9_-]{16,128}$/.test(key)) throw new Stage0Error('invalid_input')
  const now = ctx.clock.now()
  const session = liveSessionCondition(ctx.principal, now)
  const account = ctx.principal.accountId
  const own = `FROM volunteer_group_bookings g
    JOIN accounts account ON account.id=g.leader_account_id
    JOIN volunteer_occurrences o ON o.organization_id=g.organization_id AND o.id=g.occurrence_id
    WHERE g.id=? AND account.id=? AND account.email_verified_at IS NOT NULL AND account.disabled_at IS NULL
      AND o.status='published' AND o.ends_at>? AND (${session.sql})`
  const values = [bookingId, account, now, ...session.values]
  if (!await ctx.db.prepare(`SELECT 1 ${own}`).bind(...values).first()) throw new Stage0Error('not_found')

  const latest = async () => {
    const row = await ctx.db.prepare(`SELECT (SELECT json_object('id',q.id,'outcome',q.outcome,'requestedPlaces',q.requested_places)
      FROM volunteer_group_booking_changes q
      WHERE q.organization_id=g.organization_id AND q.booking_id=g.id AND q.leader_account_id=g.leader_account_id
        AND (q.request_key=? OR q.outcome='pending')
      ORDER BY CASE WHEN q.request_key=? THEN 0 ELSE 1 END LIMIT 1) AS receipt ${own}`)
      .bind(key, key, ...values).first<{ receipt: string | null }>()
    if (!row) throw new Stage0Error('not_found')
    const change = row.receipt ? JSON.parse(row.receipt) as GroupChange : null
    if (change && expectedHeldPlaces !== undefined && expectedHeldPlaces !== change.requestedPlaces) throw new Stage0Error('conflict')
    return change
  }
  const existing = await latest()
  if (existing) return { requested: true, changeRequest: existing }

  const eligible = `${own} AND g.released_at IS NULL AND g.held_places>0 AND o.starts_at>?
    AND (? IS NULL OR g.held_places=?) AND NOT ${pendingChange}`
  const expected = expectedHeldPlaces as number | undefined ?? null
  const guardedValues = [...values, now, expected, expected]
  try {
    await guardedBatch(ctx, `EXISTS(SELECT 1 ${eligible})`, guardedValues, [
      ctx.db.prepare(`INSERT INTO volunteer_group_booking_changes
        (id,organization_id,booking_id,leader_account_id,leader_session_id,request_key,requested_at,requested_places)
        SELECT ?,g.organization_id,g.id,g.leader_account_id,?,?,?,g.held_places ${eligible}`)
        .bind(ctx.ids.next(), ctx.principal.sessionId, key, now, ...guardedValues),
    ])
  } catch (error) {
    if (!(error instanceof Stage0Error && error.code === 'conflict') && !(error instanceof Error && /UNIQUE constraint failed/.test(error.message))) throw error
    const committed = await latest()
    if (committed) return { requested: true, changeRequest: committed }
    throw new Stage0Error('conflict')
  }
  const committed = await latest()
  if (!committed) throw new Stage0Error('conflict')
  return { requested: true, changeRequest: committed }
}
