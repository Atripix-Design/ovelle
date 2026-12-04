import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { linkedVolunteer, owner, passkey, privateText, requireAccess, staffAccess, writeWithReplay } from './private-review-access'

function reviewer(b: Bindings, ctx: CommandContext, organization: string) {
  return `(${staffAccess(b,ctx,organization)}) AND ${passkey(b,ctx)}
    AND EXISTS(SELECT 1 FROM incident_current_reviewers WHERE organization_id=${b.add(organization)}
      AND account_id=${b.add(ctx.principal.accountId)})`
}

function reporter(b: Bindings, ctx: CommandContext, organization: string) {
  if (ctx.principal.transport === 'browser') return linkedVolunteer(b,ctx,organization)
  return `(${staffAccess(b,ctx,organization)}) AND ${passkey(b,ctx)}
    AND EXISTS(SELECT 1 FROM incident_current_reviewers WHERE organization_id=${b.add(organization)})`
}

export async function listIncidentReportDestinations(ctx: CommandContext) {
  const b = new Bindings(), access = linkedVolunteer(b,ctx)
  const { results } = await ctx.db.prepare(`SELECT listed.id,listed.name,
    EXISTS(SELECT 1 FROM incident_current_reviewers WHERE organization_id=listed.id) AS hasReviewer
    FROM organizations listed WHERE ${access}
    ORDER BY listed.name,listed.id LIMIT 50`).bind(...b.values).all<{ id:string; name:string; hasReviewer: number }>()
  return { organizations: results.map(row => ({ ...row, hasReviewer: Boolean(row.hasReviewer) })) }
}

export async function incidentAccess(ctx: CommandContext, organization: string) {
  const b = new Bindings()
  const result = await ctx.db.prepare(`SELECT
    (${owner(b,ctx,organization)}) AS manage,
    (${reviewer(b,ctx,organization)}) AS review,
    (${reporter(b,ctx,organization)}) AS report,
    active_reviewer.membership_id AS reviewerMembershipId,COALESCE(e.version,0) AS version
    FROM organizations auth
    LEFT JOIN incident_current_reviewers active_reviewer ON active_reviewer.organization_id=auth.id
    LEFT JOIN incident_reviewer_events e ON e.organization_id=auth.id AND e.version=(
      SELECT max(version) FROM incident_reviewer_events WHERE organization_id=auth.id)
    WHERE auth.id=${b.add(organization)} AND (${staffAccess(b,ctx,organization)})`)
    .bind(...b.values).first<{ manage:number; review:number; report:number; reviewerMembershipId:string|null; version:number }>()
  if (!result) throw new Stage0Error('not_found')
  const manage = Boolean(result.manage)
  return {
    manage, review: Boolean(result.review), report: Boolean(result.report),
    reviewer: manage ? { membershipId: result.reviewerMembershipId, version: result.version } : null,
  }
}

export async function setIncidentReviewer(ctx: CommandContext, organization: string, input: Record<string, unknown>) {
  const { membershipId, expectedVersion } = input
  if (!(membershipId === null || (typeof membershipId === 'string' && /^[A-Za-z0-9_:-]{1,256}$/.test(membershipId))) ||
    typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw new Stage0Error('invalid_input')
  const allowed = (b: Bindings) => `(${owner(b,ctx,organization)}) AND ${passkey(b,ctx,true)}`
  const lookup = async () => {
    const b = new Bindings()
    await requireAccess(ctx,b,allowed(b))
    const found = await ctx.db.prepare(`SELECT membership_id AS membershipId,version FROM incident_reviewer_events
      WHERE organization_id=? AND actor_account_id=? AND request_key=?`)
      .bind(organization,ctx.principal.accountId,ctx.idempotencyKey).first<{membershipId:string|null;version:number}>()
    if (found && (found.membershipId!==membershipId || found.version!==expectedVersion+1)) throw new Stage0Error('conflict')
    return found
  }
  return writeWithReplay(ctx,lookup,async()=>{
    const version = expectedVersion+1
    const b = new Bindings(), access = allowed(b)
    const target = membershipId === null ? null : await ctx.db.prepare(`SELECT membership_version FROM incident_eligible_reviewers
      WHERE organization_id=? AND membership_id=?`).bind(organization,membershipId).first<number>('membership_version')
    if (membershipId !== null && target === null) throw new Stage0Error('not_found')
    const eligible = membershipId === null ? '1' : `EXISTS(SELECT 1 FROM incident_eligible_reviewers WHERE organization_id=${b.add(organization)}
      AND membership_id=${b.add(membershipId)} AND membership_version=${b.add(target)})`
    await guardedBatch(ctx,`(${access}) AND (${eligible}) AND ${b.add(expectedVersion)}
      =COALESCE((SELECT max(version) FROM incident_reviewer_events WHERE organization_id=${b.add(organization)}),0)`,b.values,[
      ctx.db.prepare(`INSERT INTO incident_reviewer_events
        (organization_id,version,membership_id,membership_version,actor_account_id,request_key,changed_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(organization,version,membershipId,target,ctx.principal.accountId,ctx.idempotencyKey,ctx.clock.now()),
    ])
    return { membershipId,version }
  })
}

export async function submitIncidentReport(ctx: CommandContext, organization: string, input: Record<string, unknown>) {
  const facts = privateText(input.facts,2000), { occurredAt } = input, now = ctx.clock.now()
  if (occurredAt !== null && (typeof occurredAt !== 'number' || !Number.isSafeInteger(occurredAt) || occurredAt < 0 || occurredAt > now)) throw new Stage0Error('invalid_input')
  const lookup = async () => {
    const b = new Bindings()
    await requireAccess(ctx,b,reporter(b,ctx,organization))
    const saved = await ctx.db.prepare(`SELECT id,facts,occurred_at,reporter_transport FROM incident_reports
      WHERE organization_id=? AND reporter_account_id=? AND request_key=?`)
      .bind(organization,ctx.principal.accountId,ctx.idempotencyKey).first<{id:string;facts:string;occurred_at:number|null;reporter_transport:string}>()
    if (saved && (saved.facts!==facts || saved.occurred_at!==occurredAt || saved.reporter_transport!==ctx.principal.transport)) throw new Stage0Error('conflict')
    return saved ? { id: saved.id } : null
  }
  return writeWithReplay(ctx,lookup,async()=>{
    const id=ctx.ids.next(), b=new Bindings()
    await guardedBatch(ctx,reporter(b,ctx,organization),b.values,[
      ctx.db.prepare(`INSERT INTO incident_reports (organization_id,id,reporter_account_id,reporter_transport,facts,occurred_at,reported_at,request_key)
        VALUES (?,?,?,?,?,?,?,?)`).bind(organization,id,ctx.principal.accountId,ctx.principal.transport,facts,occurredAt,now,ctx.idempotencyKey),
    ])
    return { id }
  })
}

type IncidentSummary = {id:string;occurredAt:number|null;reportedAt:number;reviewedAt:number|null}
type IncidentDetail = IncidentSummary & {facts:string;assessment:string|null}

function privateCase(b: Bindings, ctx: CommandContext, organization: string) {
  return `i.organization_id=${b.add(organization)} AND i.reporter_account_id<>${b.add(ctx.principal.accountId)}
    AND (${reviewer(b,ctx,organization)})`
}

const summary = 'i.id,i.occurred_at AS occurredAt,i.reported_at AS reportedAt,r.reviewed_at AS reviewedAt'
const queue = 'FROM incident_reports i LEFT JOIN incident_reviews r ON r.organization_id=i.organization_id AND r.incident_id=i.id'

export async function listIncidents(ctx: CommandContext, organization: string) {
  const access = new Bindings()
  await requireAccess(ctx,access,reviewer(access,ctx,organization))
  const b = new Bindings()
  const { results } = await ctx.db.prepare(`SELECT ${summary} ${queue} WHERE ${privateCase(b,ctx,organization)}
    ORDER BY r.reviewed_at IS NOT NULL,i.reported_at,i.id LIMIT 100`).bind(...b.values).all<IncidentSummary>()
  return { incidents:results }
}

export async function getIncident(ctx: CommandContext, organization: string, id: string) {
  const b = new Bindings()
  const found = await ctx.db.prepare(`SELECT ${summary},i.facts,r.assessment ${queue}
    WHERE i.id=${b.add(id)} AND (${privateCase(b,ctx,organization)})`).bind(...b.values).first<IncidentDetail>()
  if (!found) throw new Stage0Error('not_found')
  return found
}

export async function reviewIncident(ctx: CommandContext, organization: string, id: string, input: Record<string, unknown>) {
  const assessment = privateText(input.assessment,1000)
  const lookup=async()=>{
    await getIncident(ctx,organization,id)
    const found=await ctx.db.prepare(`SELECT incident_id AS id,assessment FROM incident_reviews
      WHERE organization_id=? AND reviewer_account_id=? AND request_key=?`)
      .bind(organization,ctx.principal.accountId,ctx.idempotencyKey).first<{id:string;assessment:string}>()
    if(found && (found.id!==id || found.assessment!==assessment))throw new Stage0Error('conflict')
    return found ? { id } : null
  }
  return writeWithReplay(ctx,lookup,async()=>{
    const b=new Bindings()
    await guardedBatch(ctx,`EXISTS(SELECT 1 ${queue} WHERE i.id=${b.add(id)}
      AND r.incident_id IS NULL AND (${privateCase(b,ctx,organization)}))`,b.values,[
      ctx.db.prepare(`INSERT INTO incident_reviews (organization_id,incident_id,reviewer_account_id,assessment,reviewed_at,request_key)
        VALUES (?,?,?,?,?,?)`).bind(organization,id,ctx.principal.accountId,assessment,ctx.clock.now(),ctx.idempotencyKey),
    ])
    return { id }
  })
}
