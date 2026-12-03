import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { loadLiveSession } from '../auth/sessions'
import { secretDigest } from '../auth/secrets'
import { volunteerWritePredicate } from './policy'
import { draftOccurrenceStatements } from './schedule'
import { seriesClock, week, type ShiftTimes } from './series-time'

const scopeKeys = ['organizationId', 'programId', 'locationId']
const maximumOccurrences = 12
const latestStart = Date.UTC(9999, 11, 31) - 13 * week

type Scope = { organizationId: string; programId: string; locationId: string }
type SeriesReceipt = { id: string; seriesId: string; affected: number }
type SeriesMember = ShiftTimes & { id: string; timeZone: string }

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /\p{Cc}/u.test(value)) throw new Stage0Error('invalid_input')
  return value.trim()
}

function seriesScope(input: Record<string, unknown>): Scope {
  return { organizationId: text(input.organizationId), programId: text(input.programId), locationId: text(input.locationId) }
}

function times(start: unknown, end: unknown): ShiftTimes {
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end <= start || end > latestStart) throw new Stage0Error('invalid_input')
  return { startsAt: start, endsAt: end }
}

function writeScope(b: Bindings, ctx: CommandContext, scope: Scope, now: number) {
  return volunteerWritePredicate(b, ctx.principal, scope.organizationId, { kind: 'program_location', ...scope }, 'schedule.manage', now)
}

async function seriesCommand(ctx: CommandContext, scope: Scope, request: unknown, apply: (digest: string) => Promise<SeriesReceipt>) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx, ctx.principal)
  const digest = await secretDigest(JSON.stringify(['shift-series-v1', scope, request]))

  async function receipt(): Promise<SeriesReceipt | null> {
    const b = new Bindings()
    const actor = b.add(ctx.principal.accountId), org = b.add(scope.organizationId), key = b.add(ctx.idempotencyKey)
    const program = b.add(scope.programId), location = b.add(scope.locationId)
    const allowed = writeScope(b, ctx, scope, ctx.clock.now())
    const row = await ctx.db.prepare(`SELECT r.request_digest AS digest,r.occurrence_id AS id,r.series_id AS seriesId,r.affected_count AS affected
      FROM volunteer_shift_series_receipts r JOIN volunteer_shift_series s
        ON s.id=r.series_id AND s.organization_id=r.organization_id
      WHERE r.actor_account_id=${actor} AND r.organization_id=${org} AND r.idempotency_key=${key}
        AND s.program_id=${program} AND s.location_id=${location} AND (${allowed})`)
      .bind(...b.values).first<SeriesReceipt & { digest: string }>()
    if (!row) return null
    if (row.digest !== digest) throw new Stage0Error('conflict')
    return { id: row.id, seriesId: row.seriesId, affected: row.affected }
  }

  const existing = await receipt()
  if (existing) return existing
  try {
    return await apply(digest)
  } catch (error) {
    if ((error instanceof Stage0Error && error.code === 'conflict') || (error instanceof Error && error.message.includes('UNIQUE constraint failed'))) {
      const saved = await receipt()
      if (saved) return saved
      throw new Stage0Error('conflict')
    }
    throw error
  }
}

function saveReceipt(ctx: CommandContext, scope: Scope, result: SeriesReceipt, action: 'create' | 'reschedule', digest: string, now: number) {
  return ctx.db.prepare('INSERT INTO volunteer_shift_series_receipts VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(
    ctx.principal.accountId, scope.organizationId, ctx.idempotencyKey, digest, result.seriesId, result.id, result.affected,
    action, ctx.principal.sessionId, ctx.requestId, now,
  )
}

export async function createShiftSeries(ctx: CommandContext, value: unknown) {
  const input = exactObject(value, [...scopeKeys, 'title', 'startsAt', 'endsAt', 'capacity', 'count'], true)
  const scope = seriesScope(input), title = text(input.title), anchor = times(input.startsAt, input.endsAt)
  const { capacity, count } = input
  if (typeof capacity !== 'number' || !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 100000 ||
      typeof count !== 'number' || !Number.isSafeInteger(count) || count < 2 || count > maximumOccurrences)
    throw new Stage0Error('invalid_input')

  return seriesCommand(ctx, scope, ['create', title, anchor, capacity, count], async digest => {
    const now = ctx.clock.now()
    const { organizationId, programId, locationId } = scope
    const read = new Bindings()
    const org = read.add(organizationId), allowed = writeScope(read, ctx, scope, now)
    const setting = await ctx.db.prepare(`SELECT time_zone AS zone FROM organizations WHERE id=${org} AND (${allowed})`)
      .bind(...read.values).first<{ zone: string }>()
    if (!setting) throw new Stage0Error('not_found')
    if (anchor.startsAt <= now) throw new Stage0Error('invalid_input')

    const clock = seriesClock(setting.zone), seriesId = ctx.ids.next()
    const occurrences = Array.from({ length: count }, (_, position) => ({
      id: ctx.ids.next(),
      position,
      ...clock.shift(anchor, position * week, position * week),
    }))
    const result = { seriesId, id: occurrences[0].id, affected: count }
    const guard = new Bindings()
    const writeAt = ctx.clock.now()
    const policy = writeScope(guard, ctx, scope, writeAt)
    const sameZone = `EXISTS(SELECT 1 FROM organizations WHERE id=${guard.add(organizationId)} AND time_zone=${guard.add(setting.zone)})`
    await guardedBatch(ctx, `(${policy}) AND ${sameZone} AND ${guard.add(anchor.startsAt)}>${guard.add(writeAt)}`, guard.values, [
      ctx.db.prepare('INSERT INTO volunteer_shift_series VALUES(?,?,?,?,?)').bind(organizationId, seriesId, programId, locationId, setting.zone),
      ...occurrences.flatMap(occurrence => [
        ...draftOccurrenceStatements(ctx, scope, { ...occurrence, title, capacity }, now),
        ctx.db.prepare('INSERT INTO volunteer_shift_series_members VALUES(?,?,?,?)')
          .bind(organizationId, seriesId, occurrence.position, occurrence.id),
      ]),
      saveReceipt(ctx, scope, result, 'create', digest, now),
    ])
    return result
  })
}

/** A future change moves times on the same local dates. Bulk changes apply to
 * uncommitted drafts only, and concurrency with normal shift edits aborts the batch. */
export async function rescheduleShiftSeries(ctx: CommandContext, value: unknown) {
  const input = exactObject(value, [...scopeKeys, 'seriesId', 'occurrenceId', 'startsAt', 'endsAt', 'expectedStartsAt', 'expectedEndsAt'], true)
  const scope = seriesScope(input), seriesId = text(input.seriesId), occurrenceId = text(input.occurrenceId)
  const next = times(input.startsAt, input.endsAt), expected = times(input.expectedStartsAt, input.expectedEndsAt)
  return seriesCommand(ctx, scope, ['reschedule', seriesId, occurrenceId, expected, next], async digest => {
    const now = ctx.clock.now()
    const { organizationId, programId, locationId } = scope
    const b = new Bindings()
    const org = b.add(organizationId), series = b.add(seriesId), occurrence = b.add(occurrenceId)
    const program = b.add(programId), location = b.add(locationId), allowed = writeScope(b, ctx, scope, now)
    const { results: members } = await ctx.db.prepare(`SELECT o.id,o.starts_at AS startsAt,o.ends_at AS endsAt,s.time_zone AS timeZone
      FROM volunteer_shift_series_members pivot
      JOIN volunteer_shift_series s ON s.organization_id=pivot.organization_id AND s.id=pivot.series_id
      JOIN volunteer_shift_series_members m ON m.organization_id=s.organization_id AND m.series_id=s.id AND m.position>=pivot.position
      JOIN volunteer_occurrences o ON o.organization_id=m.organization_id AND o.id=m.occurrence_id
      WHERE s.organization_id=${org} AND s.id=${series} AND pivot.occurrence_id=${occurrence}
        AND s.program_id=${program} AND s.location_id=${location} AND (${allowed})
      ORDER BY m.position`).bind(...b.values).all<SeriesMember>()
    const anchor = members[0]
    if (!anchor) throw new Stage0Error('not_found')
    if (anchor.startsAt !== expected.startsAt || anchor.endsAt !== expected.endsAt) throw new Stage0Error('conflict')
    if (anchor.startsAt <= now || next.startsAt <= now) throw new Stage0Error('conflict')
    const clock = seriesClock(anchor.timeZone)
    const moved = members.map(member => {
      const shifted = clock.move(member, expected, next)
      return { ...member, ...(member.id === occurrenceId ? next : shifted) }
    })
    const result = { seriesId, id: occurrenceId, affected: moved.length }
    const guard = new Bindings()
    const writeAt = ctx.clock.now()
    const at = guard.add(writeAt), tenant = guard.add(organizationId)
    const scopedProgram = guard.add(programId), scopedLocation = guard.add(locationId)
    const expectedRows = guard.add(JSON.stringify(members.map(({ id, startsAt, endsAt }) => ({ id, startsAt, endsAt }))))
    const policy = writeScope(guard, ctx, scope, writeAt)
    if (moved.some(member => member.startsAt <= writeAt)) throw new Stage0Error('conflict')

    // Matching every prior value protects against both single edits and another
    // series reschedule. Even a canceled assignment remains historical evidence.
    await guardedBatch(ctx, `(${policy}) AND NOT EXISTS(
      SELECT 1 FROM json_each(${expectedRows}) previous WHERE NOT EXISTS (
        SELECT 1 FROM volunteer_occurrences o WHERE o.organization_id=${tenant} AND o.id=json_extract(previous.value,'$.id')
          AND o.program_id=${scopedProgram} AND o.location_id=${scopedLocation}
          AND o.status='draft' AND o.starts_at>${at} AND o.starts_at=json_extract(previous.value,'$.startsAt')
          AND o.ends_at=json_extract(previous.value,'$.endsAt')
          AND NOT EXISTS(SELECT 1 FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id)
          AND NOT EXISTS(SELECT 1 FROM volunteer_readiness r WHERE r.organization_id=o.organization_id AND r.occurrence_id=o.id)
          AND NOT EXISTS(SELECT 1 FROM volunteer_waitlist w WHERE w.organization_id=o.organization_id AND w.occurrence_id=o.id)
          AND NOT EXISTS(SELECT 1 FROM volunteer_portal_invitations i WHERE i.organization_id=o.organization_id AND i.occurrence_id=o.id)
      )
    )`, guard.values, [
      ...moved.map(member => ctx.db.prepare('UPDATE volunteer_occurrences SET starts_at=?,ends_at=? WHERE organization_id=? AND id=?')
        .bind(member.startsAt, member.endsAt, organizationId, member.id)),
      saveReceipt(ctx, scope, result, 'reschedule', digest, now),
    ])
    return result
  })
}
