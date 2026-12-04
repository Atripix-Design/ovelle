import type { CommandContext, Principal, RequestContext } from '../contracts'
import { accessPredicate } from '../access/policy'
import { loadLiveSession } from '../auth/sessions'
import { secretDigest } from '../auth/secrets'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { recruitmentReviewActions } from '../volunteer/recruitment'
import { groupBookingStaffActions } from '../volunteer/group-bookings'
import { decodeWorkflowCursor, encodeWorkflowCursor } from '../volunteer/pagination'
import { volunteerCapabilityPredicate, volunteerEntitlementPredicate, type VolunteerAction } from '../volunteer/policy'
import { identifier } from './validation'

const day = 86_400_000
const pageSize = 12
const singleKeyWorkKinds = ['shift', 'hours', 'onboarding', 'correction', 'group-contact'] as const
const workKinds = [...singleKeyWorkKinds, 'intake'] as const
type WorkKind = typeof workKinds[number]
type Event = { id: string; sourceId: string | null; sourceName: string | null; recipientId: string | null; recipientName: string | null; expiresAt: number | null; active: number; actorName: string | null }
type Work = { kind: WorkKind; workId: string; title: string; volunteerName: string | null; program: string; location: string; activityAt: number; canManage: number; event: string | null; recipients: string }

function management(ctx: RequestContext, principal: Principal, b: Bindings, org: string, now: number, recent = false): string {
  const allowed = accessPredicate(b, principal, org, 'staff.manage_coordinators', { kind: 'organization' }, now)
  if (!recent) return allowed
  return `(${allowed}) AND EXISTS(SELECT 1 FROM stage0_live_sessions recent
    WHERE recent.id=${b.add(principal.sessionId)} AND recent.passkey_verified_at BETWEEN ${b.add(now - 300_000)} AND ${b.add(now)})`
}

function workflowRules(check: (action: VolunteerAction) => string): string {
  // Share bound predicates across work types so expanded work does not spend
  // one D1 parameter slot on the same action every time it is referenced.
  const predicates = new Map<VolunteerAction, string>()
  function required(actions: readonly VolunteerAction[]) {
    return actions.map(action => {
      let predicate = predicates.get(action)
      if (!predicate) {
        predicate = check(action)
        predicates.set(action, predicate)
      }
      return `(${predicate})`
    }).join(' AND ')
  }
  return `(CASE
    WHEN capability.kind='shift' THEN (${required(['schedule.manage'])})
    WHEN capability.kind='onboarding' THEN (${required(['readiness.review'])})
    WHEN capability.kind='group-contact' THEN (${required(groupBookingStaffActions)})
    WHEN capability.kind='intake' THEN (${required(recruitmentReviewActions)})
    WHEN capability.kind IN ('hours','correction') THEN (${required(['hours.review'])})
    ELSE 0 END)`
}

function workflowAccess(b: Bindings, principal: Principal, org: string, now: number): string {
  return workflowRules(action => volunteerCapabilityPredicate(b, principal, org, action, now))
}

/** A candidate already has program and exact workflow permissions. This test
 * works offline for the candidate. Actual recipient reads still require the
 * independent, live session and organization federation policy. */
function eligibility(b: Bindings): string {
  const scope = ['capability.program_id', 'capability.location_id'] as const
  return `vm.state='active' AND account.disabled_at IS NULL AND account.email_verified_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM passkey_credentials key WHERE key.account_id=vm.account_id AND key.disabled_at IS NULL)
    AND (vo.owner_account_id=vm.account_id OR EXISTS(SELECT 1 FROM membership_grants program_access
      WHERE program_access.membership_id=vm.id AND program_access.organization_id=vm.organization_id
        AND program_access.action='program.read' AND (program_access.scope_kind='organization' OR
          ((program_access.program_id IS NULL OR program_access.program_id=capability.program_id)
          AND (program_access.location_id IS NULL OR program_access.location_id=capability.location_id)))))
    AND ${workflowRules(action => volunteerEntitlementPredicate(b, action, ...scope))}`
}

const candidates = `FROM organization_memberships vm
  JOIN organizations vo ON vo.id=vm.organization_id
  JOIN accounts account ON account.id=vm.account_id
  WHERE vm.organization_id=capability.organization_id`

const work = `FROM (SELECT * FROM staff_continuity_work UNION ALL SELECT * FROM staff_continuity_intake_work) capability
  LEFT JOIN staff_continuity_events e ON e.rowid=(SELECT rowid FROM staff_continuity_events previous
    WHERE previous.organization_id=capability.organization_id AND previous.work_kind=capability.kind
      AND previous.work_id=capability.work_id ORDER BY rowid DESC LIMIT 1)`

const openWork = (now: string) => `capability.open_status=1 AND (capability.closes_at IS NULL OR capability.closes_at>${now})`

export async function listStaffContinuity(ctx: RequestContext, principal: Principal, org: string, cursor?: string) {
  await loadLiveSession(ctx, principal)
  const scope = ['staff-continuity', org, principal.accountId]
  const position = cursor === undefined ? undefined : decodeWorkflowCursor(cursor, scope, 2)
  const b = new Bindings(), now = ctx.clock.now(), time = b.add(now)
  const manager = management(ctx, principal, b, org, now)
  const grant = workflowAccess(b, principal, org, now)
  const eligible = eligibility(b)
  const active = `e.expires_at>${time} AND EXISTS(SELECT 1 ${candidates} AND vm.id=e.recipient_membership_id AND vm.version=e.recipient_membership_version AND (${eligible}))`
  const after = position ? `AND (capability.activity_at,capability.kind,capability.work_id) > (${b.add(position.time)},${b.add(position.ids[0])},${b.add(position.ids[1])})` : ''
  const result = await ctx.db.prepare(`SELECT capability.kind,capability.work_id AS workId,capability.title,capability.volunteer_name AS volunteerName,
      p.name AS program,l.name AS location,capability.activity_at AS activityAt,(${manager}) AS canManage,
      CASE WHEN e.id IS NOT NULL THEN json_object('id',e.id,'sourceId',CASE WHEN (${manager}) THEN e.source_membership_id END,
        'sourceName',CASE WHEN (${manager}) THEN source_account.display_name END,
        'recipientId',e.recipient_membership_id,'recipientName',recipient_account.display_name,'expiresAt',e.expires_at,
        'active',coalesce((${active}),0),'actorName',CASE WHEN (${manager}) THEN actor.display_name END) END AS event,
      CASE WHEN (${manager}) THEN (SELECT json_group_array(json_object('id',eligible.id,'name',eligible.display_name)) FROM
        (SELECT vm.id,account.display_name ${candidates} AND (${eligible}) ORDER BY account.display_name,vm.id LIMIT 100) eligible)
        ELSE '[]' END AS recipients
    ${work}
    JOIN programs p ON p.organization_id=capability.organization_id AND p.id=capability.program_id
    JOIN locations l ON l.organization_id=capability.organization_id AND l.id=capability.location_id
    LEFT JOIN organization_memberships source ON source.id=e.source_membership_id AND source.organization_id=e.organization_id
    LEFT JOIN organization_memberships recipient ON recipient.id=e.recipient_membership_id AND recipient.organization_id=e.organization_id
    LEFT JOIN accounts source_account ON source_account.id=source.account_id
    LEFT JOIN accounts recipient_account ON recipient_account.id=recipient.account_id
    LEFT JOIN accounts actor ON actor.id=e.actor_account_id
    WHERE capability.organization_id=${b.add(org)} AND ${openWork(time)} AND (${grant})
      AND ((${manager}) OR (recipient.account_id=${b.add(principal.accountId)} AND (${active}))) ${after}
    ORDER BY capability.activity_at,capability.kind,capability.work_id LIMIT ${pageSize + 1}`).bind(...b.values).all<Work>()
  const rows = result.results.slice(0, pageSize)
  const last = rows.at(-1)
  return {
    items: rows.map(row => ({ ...row, canManage: Boolean(row.canManage),
      event: row.event ? JSON.parse(row.event) as Event : null,
      recipients: JSON.parse(row.recipients) as {id:string; name:string}[] })),
    nextCursor: last && result.results.length > pageSize ? encodeWorkflowCursor(scope, {time:last.activityAt, ids:[last.kind, last.workId]}) : null,
  }
}

export async function changeStaffContinuity(ctx: CommandContext, org: string, value: unknown) {
  const input = exactObject(value, ['kind', 'workId', 'expectedEventId', 'recipientId', 'durationDays'], true)
  if (!workKinds.includes(input.kind as WorkKind)) throw new Stage0Error('invalid_input')
  const kind = input.kind as WorkKind, workId = identifier(input.workId)
  const expected = input.expectedEventId === null ? null : identifier(input.expectedEventId)
  const recipient = input.recipientId === null ? null : identifier(input.recipientId)
  const duration = input.durationDays
  if ((recipient === null) !== (duration === null) || (duration !== null &&
      (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 1 || duration > 30))
      || !/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx, ctx.principal)
  const now = ctx.clock.now()
  const expires = duration === null ? null : now + (duration as number) * day
  const digest = await secretDigest(JSON.stringify(['staff-continuity-v1', org, kind, workId, expected, recipient, duration]))
  const b = new Bindings()
  const manager = management(ctx, ctx.principal, b, org, now, true)
  const grant = workflowAccess(b, ctx.principal, org, now)
  const target = `capability.organization_id=${b.add(org)} AND capability.kind=${b.add(kind)} AND capability.work_id=${b.add(workId)}`
  const allowed = `(${manager}) AND (${grant}) AND ${target}`
  const authorized = ctx.db.prepare(`SELECT 1 ${work} WHERE ${allowed}`).bind(...b.values)
  if (!await authorized.first()) throw new Stage0Error('not_found')
  const replay = async () => {
    const saved = await ctx.db.prepare(`SELECT id,request_digest FROM staff_continuity_events
      WHERE organization_id=? AND actor_account_id=? AND idempotency_key=?`)
      .bind(org, ctx.principal.accountId, ctx.idempotencyKey).first<{id: string; request_digest: string}>()
    if (!saved) return null
    if (!await authorized.first()) throw new Stage0Error('not_found')
    if (saved.request_digest !== digest) throw new Stage0Error('conflict')
    return {id: saved.id}
  }
  const saved = await replay()
  if (saved) return saved
  const condition = `EXISTS(SELECT 1 ${work} WHERE ${allowed} AND ${openWork(b.add(now))} AND e.id IS ${b.add(expected)}
    AND ${recipient === null ? 'e.recipient_membership_id IS NOT NULL' :
      `EXISTS(SELECT 1 ${candidates} AND vm.id=${b.add(recipient)} AND (${eligibility(b)}))`})`
  const id = ctx.ids.next()
  try {
    const priorSql = 'SELECT recipient_membership_id FROM staff_continuity_events WHERE organization_id=? AND id=?'
    const intake = kind === 'intake' ? workId : null
    const recipientVersion = 'SELECT version FROM organization_memberships WHERE organization_id=? AND id=?'
    await guardedBatch(ctx, condition, b.values, [
      ctx.db.prepare(`INSERT INTO staff_continuity_events (organization_id,id,occurrence_id,submission_id,readiness_open_event_id,correction_id,group_booking_id,intake_listing_id,intake_account_id,source_membership_id,
        recipient_membership_id,recipient_membership_version,expires_at,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at)
        VALUES(?,?,?,?,?,?,?,json_extract(?, '$[0]'),json_extract(?, '$[1]'),(${priorSql}),?,(${recipientVersion}),?,?,?,?,?,?,?)`)
        .bind(org, id, ...singleKeyWorkKinds.map(value => value===kind ? workId : null), intake, intake, org, expected, recipient, org, recipient, expires, ctx.principal.accountId, ctx.principal.sessionId, ctx.requestId, ctx.idempotencyKey, digest, now),
    ])
  } catch (error) {
    if ((error instanceof Stage0Error && error.code === 'conflict') || (error instanceof Error && error.message.includes('UNIQUE constraint failed'))) {
      const committed = await replay()
      if (committed) return committed
      throw new Stage0Error('conflict')
    }
    throw error
  }
  return {id}
}
