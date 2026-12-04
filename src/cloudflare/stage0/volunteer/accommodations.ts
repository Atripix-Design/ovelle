import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { linkedVolunteer, owner, passkey, privateText, requireAccess, staffAccess, writeWithReplay } from './private-review-access'

function canReview(b: Bindings, ctx: CommandContext, organization: string) {
  return `(${staffAccess(b, ctx, organization)}) AND ${passkey(b, ctx)}
    AND EXISTS(SELECT 1 FROM accommodation_current_reviewers
      WHERE organization_id=${b.add(organization)} AND account_id=${b.add(ctx.principal.accountId)})`
}

function configured(organization: string) {
  return `EXISTS(SELECT 1 FROM accommodation_current_reviewers WHERE organization_id=${organization})`
}

type Outcome = 'agreed' | 'alternative' | 'declined'
type Result = {
  id: string
  organizationId: string
  organizationName: string
  requestedAdjustment: string
  requestedAt: number
  version: number
  decision: Outcome | null
  plan: string | null
  respondedAt: number | null
}

const fields = `r.id,r.organization_id AS organizationId,o.name AS organizationName,
  r.requested_adjustment AS requestedAdjustment,r.requested_at AS requestedAt,
  COALESCE(s.version,0) AS version,s.decision,s.plan,s.responded_at AS respondedAt`
const requests = `FROM accommodation_requests r JOIN organizations o ON o.id=r.organization_id
  LEFT JOIN accommodation_responses s ON s.organization_id=r.organization_id AND s.request_id=r.id
    AND s.version=(SELECT max(version) FROM accommodation_responses WHERE organization_id=r.organization_id AND request_id=r.id)`

export async function listOwnAccommodations(ctx: CommandContext) {
  const list = new Bindings(), lookup = new Bindings()
  const destinations = ctx.db.prepare(`SELECT listed.id,listed.name FROM organizations listed
    WHERE (${linkedVolunteer(list, ctx)}) AND ${configured('listed.id')}
    ORDER BY listed.name,listed.id LIMIT 50`).bind(...list.values)
  // Lookup still checks tenant linkage, independently of reviewer configuration.
  const own = ctx.db.prepare(`SELECT ${fields} ${requests}
    JOIN organizations listed ON listed.id=r.organization_id
    WHERE r.volunteer_account_id=${lookup.add(ctx.principal.accountId)} AND (${linkedVolunteer(lookup, ctx)})
    ORDER BY r.requested_at DESC,r.id LIMIT 50`).bind(...lookup.values)
  const [organizations, submissions] = await ctx.db.batch([destinations, own])
  return { organizations: organizations.results, requests: submissions.results }
}

export async function accommodationAccess(ctx: CommandContext, organization: string) {
  const b = new Bindings()
  const row = await ctx.db.prepare(`SELECT
    (${owner(b, ctx, organization)}) AS manage,
    (${canReview(b, ctx, organization)}) AS review,
    current.membership_id AS reviewerId,
    COALESCE((SELECT max(version) FROM accommodation_reviewer_events WHERE organization_id=o.id),0) AS version
    FROM organizations o LEFT JOIN accommodation_current_reviewers current ON current.organization_id=o.id
    WHERE o.id=${b.add(organization)} AND (${staffAccess(b, ctx, organization)})`)
    .bind(...b.values).first<{ manage: number; review: number; reviewerId: string | null; version: number }>()
  if (!row) throw new Stage0Error('not_found')
  return { manage: Boolean(row.manage), review: Boolean(row.review), reviewer: row.manage ? { membershipId: row.reviewerId, version: row.version } : null }
}

export async function setAccommodationReviewer(ctx: CommandContext, organization: string, value: Record<string, unknown>) {
  const { membershipId, expectedVersion } = value
  if (!(membershipId === null || typeof membershipId === 'string' && /^[A-Za-z0-9_:-]{1,256}$/.test(membershipId)) ||
      typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= Number.MAX_SAFE_INTEGER) {
    throw new Stage0Error('invalid_input')
  }
  const allowed = (b: Bindings) => `(${owner(b, ctx, organization)}) AND ${passkey(b, ctx, true)}`
  const lookup = async () => {
    const b = new Bindings()
    await requireAccess(ctx, b, allowed(b))
    const prior = await ctx.db.prepare(`SELECT membership_id AS membershipId,version FROM accommodation_reviewer_events
      WHERE organization_id=? AND actor_account_id=? AND request_key=?`)
      .bind(organization, ctx.principal.accountId, ctx.idempotencyKey).first<{ membershipId: string | null; version: number }>()
    if (prior && (prior.membershipId !== membershipId || prior.version !== expectedVersion + 1)) throw new Stage0Error('conflict')
    return prior
  }
  return writeWithReplay(ctx, lookup, async () => {
    const version = expectedVersion + 1
    const b = new Bindings()
    const access = allowed(b)
    const memberVersion = membershipId === null ? null : await ctx.db.prepare(`SELECT membership_version
      FROM incident_eligible_reviewers WHERE organization_id=? AND membership_id=?`).bind(organization, membershipId).first<number>('membership_version')
    if (membershipId !== null && memberVersion === null) throw new Stage0Error('not_found')
    const eligible = membershipId === null ? '1' : `EXISTS(SELECT 1 FROM incident_eligible_reviewers WHERE organization_id=${b.add(organization)}
      AND membership_id=${b.add(membershipId)} AND membership_version=${b.add(memberVersion)})`
    await guardedBatch(ctx, `(${access}) AND (${eligible}) AND ${b.add(expectedVersion)}
      =COALESCE((SELECT max(version) FROM accommodation_reviewer_events WHERE organization_id=${b.add(organization)}),0)`, b.values, [
      ctx.db.prepare(`INSERT INTO accommodation_reviewer_events(organization_id,version,membership_id,membership_version,actor_account_id,request_key,changed_at)
        VALUES (?,?,?,?,?,?,?)`).bind(organization, version, membershipId, memberVersion, ctx.principal.accountId, ctx.idempotencyKey, ctx.clock.now()),
    ])
    return { membershipId, version }
  })
}

// Assistant entry is restricted to the appointed reviewer and verified linked volunteers.
function volunteerCandidates(organization: string) {
  return `FROM accounts a WHERE a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM volunteer_portal_invitations i WHERE i.organization_id=${organization}
      AND i.account_id=a.id AND i.assignment_id IS NOT NULL)`
}

export async function accommodationVolunteers(ctx: CommandContext, organization: string) {
  const gate = new Bindings()
  await requireAccess(ctx, gate, canReview(gate, ctx, organization))
  const b = new Bindings()
  const { results } = await ctx.db.prepare(`SELECT a.id,a.display_name AS name ${volunteerCandidates(b.add(organization))}
    AND a.id<>${b.add(ctx.principal.accountId)} AND (${canReview(b, ctx, organization)}) ORDER BY a.display_name,a.id LIMIT 50`)
    .bind(...b.values).all<{ id: string; name: string }>()
  return { volunteers: results }
}

export async function requestAccommodation(ctx: CommandContext, organization: string, adjustmentInput: unknown, assistedAccount?: string) {
  const adjustment = privateText(adjustmentInput, 1200)
  const actor = ctx.principal.accountId
  const volunteer = assistedAccount ?? actor
  const source = assistedAccount === undefined ? 'volunteer' : 'staff_assisted'
  const allowed = (b: Bindings) => {
    if (source === 'volunteer') return `(${linkedVolunteer(b, ctx, organization)}) AND ${configured(b.add(organization))}`
    return `(${canReview(b, ctx, organization)}) AND EXISTS(SELECT 1 ${volunteerCandidates(b.add(organization))}
      AND a.id=${b.add(volunteer)}) AND ${b.add(volunteer)}<>${b.add(actor)}`
  }
  const lookup = async () => {
    const b = new Bindings()
    await requireAccess(ctx, b, allowed(b))
    const prior = await ctx.db.prepare(`SELECT id,volunteer_account_id AS volunteer,source,requested_adjustment AS adjustment
      FROM accommodation_requests WHERE organization_id=? AND created_by_account_id=? AND request_key=?`)
      .bind(organization, actor, ctx.idempotencyKey).first<{ id: string; volunteer: string; source: string; adjustment: string }>()
    if (prior && (prior.volunteer !== volunteer || prior.adjustment !== adjustment || prior.source !== source)) throw new Stage0Error('conflict')
    return prior ? { id: prior.id } : null
  }
  return writeWithReplay(ctx, lookup, async () => {
    const id = ctx.ids.next(), b = new Bindings()
    await guardedBatch(ctx, allowed(b), b.values, [
      ctx.db.prepare(`INSERT INTO accommodation_requests(organization_id,id,volunteer_account_id,created_by_account_id,source,requested_adjustment,requested_at,request_key)
        VALUES (?,?,?,?,?,?,?,?)`).bind(organization, id, volunteer, actor, source, adjustment, ctx.clock.now(), ctx.idempotencyKey),
    ])
    return { id }
  })
}

function privateCase(b: Bindings, ctx: CommandContext, organization: string) {
  return `r.organization_id=${b.add(organization)} AND r.volunteer_account_id<>${b.add(ctx.principal.accountId)}
    AND (${canReview(b, ctx, organization)})`
}

export async function listAccommodations(ctx: CommandContext, organization: string) {
  const gate = new Bindings()
  await requireAccess(ctx, gate, canReview(gate, ctx, organization))
  const b = new Bindings()
  const { results } = await ctx.db.prepare(`SELECT ${fields},a.display_name AS volunteerName ${requests}
    JOIN accounts a ON a.id=r.volunteer_account_id WHERE ${privateCase(b, ctx, organization)}
    ORDER BY r.requested_at DESC,r.id LIMIT 50`).bind(...b.values).all<Result & { volunteerName: string }>()
  return { requests: results }
}

export async function respondToAccommodation(ctx: CommandContext, organization: string, id: string, input: Record<string, unknown>) {
  const { decision, expectedVersion } = input
  const plan = privateText(input.plan, 1200)
  if ((decision !== 'agreed' && decision !== 'alternative' && decision !== 'declined') ||
      typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion >= Number.MAX_SAFE_INTEGER) {
    throw new Stage0Error('invalid_input')
  }
  const lookup = async () => {
    const b = new Bindings()
    await requireAccess(ctx, b, `EXISTS(SELECT 1 FROM accommodation_requests r WHERE r.id=${b.add(id)} AND (${privateCase(b, ctx, organization)}))`)
    const prior = await ctx.db.prepare(`SELECT request_id AS id,version,decision,plan FROM accommodation_responses
      WHERE organization_id=? AND reviewer_account_id=? AND request_key=?`)
      .bind(organization, ctx.principal.accountId, ctx.idempotencyKey).first<{ id: string; version: number; decision: Outcome; plan: string }>()
    if (prior && (prior.id !== id || prior.version !== expectedVersion + 1 || prior.decision !== decision || prior.plan !== plan)) throw new Stage0Error('conflict')
    return prior ? { id, version: prior.version } : null
  }
  return writeWithReplay(ctx, lookup, async () => {
    const version = expectedVersion + 1
    const b = new Bindings()
    await guardedBatch(ctx, `EXISTS(SELECT 1 FROM accommodation_requests r WHERE r.id=${b.add(id)}
      AND (${privateCase(b, ctx, organization)}) AND ${b.add(expectedVersion)}=COALESCE(
        (SELECT max(version) FROM accommodation_responses WHERE organization_id=r.organization_id AND request_id=r.id),0))`, b.values, [
      ctx.db.prepare(`INSERT INTO accommodation_responses(organization_id,request_id,version,reviewer_account_id,decision,plan,responded_at,request_key)
        VALUES (?,?,?,?,?,?,?,?)`).bind(organization, id, version, ctx.principal.accountId, decision, plan, ctx.clock.now(), ctx.idempotencyKey),
    ])
    return { id, version }
  })
}
