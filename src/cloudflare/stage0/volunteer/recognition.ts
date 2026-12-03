import { loadLiveSession } from '../auth/sessions'
import type { CommandContext, Principal, RequestContext } from '../contracts'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { volunteerWritePredicate } from './policy'

const milestones = [10, 25, 50] as const
type RecognitionScope = { organizationId: string; personId: string; programId: string; locationId: string }
type RecognitionState = 'queued' | 'sending' | 'retry' | 'accepted' | 'failed' | 'unknown' | 'skipped'

function ownerCondition(b: Bindings, ctx: RequestContext, principal: Principal, scope: RecognitionScope) {
  const staff = volunteerWritePredicate(b, principal, scope.organizationId,
    { kind: 'program_location', programId: scope.programId, locationId: scope.locationId }, 'hours.review', ctx.clock.now())
  return `(${staff}) AND EXISTS (SELECT 1 FROM organizations
    WHERE id=${b.add(scope.organizationId)} AND owner_account_id=${b.add(principal.accountId)})
    AND EXISTS (SELECT 1 FROM volunteer_people_scopes WHERE organization_id=${b.add(scope.organizationId)}
      AND person_id=${b.add(scope.personId)} AND program_id=${b.add(scope.programId)} AND location_id=${b.add(scope.locationId)})`
}

async function requireRecognitionOwner(ctx: RequestContext, principal: Principal, scope: RecognitionScope) {
  if (!Object.values(scope).every(value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value))) {
    throw new Stage0Error('invalid_input')
  }
  if (principal.transport !== 'desktop') throw new Stage0Error('not_found')
  await loadLiveSession(ctx, principal)
  const b = new Bindings()
  const allowed = ownerCondition(b, ctx, principal, scope)
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...b.values).first()) throw new Stage0Error('not_found')
}

export async function readRecognition(ctx: RequestContext, principal: Principal, scope: RecognitionScope, available: boolean) {
  await requireRecognitionOwner(ctx, principal, scope)
  const b = new Bindings()
  const allowed = ownerCondition(b, ctx, principal, scope)
  const { organizationId, personId } = scope
  const ownerSnapshot = await ctx.db.prepare(`SELECT coalesce((SELECT minutes FROM volunteer_recognition_approved
        WHERE organization_id=${b.add(organizationId)} AND person_id=${b.add(personId)}),0) AS minutes,
      EXISTS (SELECT 1 FROM volunteer_recognition_recipients WHERE organization_id=${b.add(organizationId)} AND person_id=${b.add(personId)}) AS optedIn,
      (SELECT json_group_object(milestone_hours,state) FROM volunteer_recognition_outbox
        WHERE organization_id=${b.add(organizationId)} AND person_id=${b.add(personId)}) AS states
    WHERE ${allowed}`).bind(...b.values).first<{ minutes: number; optedIn: number; states: string }>()
  if (!ownerSnapshot) throw new Stage0Error('not_found')
  const states = JSON.parse(ownerSnapshot.states) as Record<string, RecognitionState>
  return {
    available, approvedMinutes: ownerSnapshot.minutes, optedIn: ownerSnapshot.optedIn === 1,
    milestones: milestones.map(hours => ({ hours, state: states[String(hours)] ?? null })),
  }
}

export async function queueRecognition(ctx: CommandContext, scope: RecognitionScope, hours: unknown, available: boolean) {
  if (!milestones.some(milestone => milestone === hours)) throw new Stage0Error('invalid_input')
  const current = await readRecognition(ctx, ctx.principal, scope, available)
  if (current.milestones.some(milestone => milestone.hours === hours && milestone.state)) return current
  if (!available) throw new Stage0Error('configuration')
  const b = new Bindings()
  const now = ctx.clock.now()
  const { organizationId, personId } = scope
  const threshold = Number(hours)
  const actor = b.add(ctx.principal.accountId)
  const session = b.add(ctx.principal.sessionId)
  const time = b.add(now)
  const milestone = b.add(threshold)
  const org = b.add(organizationId)
  const person = b.add(personId)
  const allowed = ownerCondition(b, ctx, ctx.principal, scope)
  // The write and the business key share the live authorization and approval snapshot.
  await ctx.db.prepare(`INSERT INTO volunteer_recognition_outbox
    (organization_id,person_id,milestone_hours,recipient_account_id,preference_id,actor_account_id,session_id,created_at,updated_at,next_attempt_at)
    SELECT r.organization_id,r.person_id,${milestone},r.account_id,r.preference_id,${actor},${session},${time},${time},${time}
    FROM volunteer_recognition_recipients r JOIN volunteer_recognition_approved t
      ON t.organization_id=r.organization_id AND t.person_id=r.person_id
    WHERE r.organization_id=${org} AND r.person_id=${person} AND t.minutes>=${milestone}*60 AND ${allowed}
    ON CONFLICT DO NOTHING`).bind(...b.values).run()
  const saved = await readRecognition(ctx, ctx.principal, scope, available)
  if (!saved.milestones.some(milestone => milestone.hours === hours && milestone.state)) throw new Stage0Error('conflict')
  return saved
}
