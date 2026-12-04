import { secretDigest } from '../auth/secrets'
import { liveSessionCondition, loadLiveSession } from '../auth/sessions'
import type { CommandContext, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { intakeForm, latestIntakeForm, parseIntakeAnswers, parseIntakeForm } from './intake-form'
import { volunteerWritePredicate } from './policy'

const open = "listing.listed=1 AND occurrence.status='published' AND occurrence.starts_at>?"
const placeAvailable = `occurrence.capacity > (
  SELECT count(*) FROM volunteer_assignments assigned
  WHERE assigned.organization_id=occurrence.organization_id AND assigned.occurrence_id=occurrence.id AND assigned.status='confirmed'
) + (
  SELECT count(*) FROM volunteer_offers offered
  WHERE offered.organization_id=occurrence.organization_id AND offered.occurrence_id=occurrence.id AND offered.state='offered' AND offered.expires_at>?
)`
const selection = `FROM volunteer_recruitment_listings listing
  JOIN volunteer_occurrences occurrence ON occurrence.organization_id=listing.organization_id AND occurrence.id=listing.occurrence_id`
const reviewSelection = `FROM volunteer_recruitment_review_state application
  JOIN volunteer_occurrences occurrence ON occurrence.organization_id=application.organization_id AND occurrence.id=application.occurrence_id`
export const recruitmentReviewActions = ['readiness.review','people.read'] as const
type IntakeOutcome = 'next_step' | 'declined'
type IntakeDecision = { id: string; outcome: IntakeOutcome; message: string; contributor: string; decidedAt: number }

export async function listPublicOpportunities(ctx: RequestContext) {
  const now = ctx.clock.now()
  const { results } = await ctx.db.prepare(`SELECT listing.id,occurrence.title,organization.name AS organizationName,
      organization.time_zone AS timeZone,occurrence.starts_at AS startsAt,occurrence.ends_at AS endsAt,
      intake.version AS formVersion,intake.fields_json AS formFields ${selection}
    JOIN organizations organization ON organization.id=listing.organization_id
    ${latestIntakeForm}
    WHERE ${open} AND ${placeAvailable} ORDER BY occurrence.starts_at,listing.id LIMIT 50`).bind(now, now)
    .all<{
      id: string; title: string; organizationName: string; timeZone: string; startsAt: number; endsAt: number
      formVersion: number | null; formFields: string | null
    }>()
  return results.map(({ formVersion, formFields, ...opportunity }) => formVersion === null ? opportunity
    : { ...opportunity, form: intakeForm({ formVersion, formFields }) })
}

export async function getOwnApplications(ctx: CommandContext) {
  const now = ctx.clock.now(), session = liveSessionCondition(ctx.principal, now)
  const rows = (await ctx.db.prepare(`SELECT application.listing_id AS id,occurrence.title,organization.name AS organizationName,
      CASE WHEN application.confirmed THEN 'confirmed' WHEN application.outcome IS NOT NULL THEN application.outcome
        WHEN application.listed=1 AND occurrence.status='published' AND occurrence.starts_at>? THEN 'pending'
        ELSE 'closed' END AS status,
      CASE WHEN application.confirmed=0 THEN application.message END AS message
    ${reviewSelection} JOIN organizations organization ON organization.id=application.organization_id
    WHERE application.applicant_account_id=? AND (${session.sql}) ORDER BY application.applied_at DESC LIMIT 50`)
    .bind(now, ctx.principal.accountId, ...session.values).all<{
      id:string; title:string; organizationName:string; status:'confirmed'|'pending'|'closed'|IntakeOutcome; message:string|null
    }>()).results
  return rows.map(({message,...item}) => ({...item,...(message === null ? {} : {message})}))
}

export async function applyForOpportunity(ctx: CommandContext, listingId: string, body: unknown) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(listingId)) throw new Stage0Error('not_found')
  const shape = exactObject(body, ['version', 'answers'])
  const input = Object.keys(shape).length ? exactObject(shape, ['version', 'answers'], true) : { version: 0, answers: [] }
  const now = ctx.clock.now(), session = liveSessionCondition(ctx.principal, now)
  // A submitted application is durable and does not reserve capacity.
  const saved = async () => ctx.db.prepare(`SELECT 1 FROM volunteer_recruitment_applications
    WHERE listing_id=? AND account_id=? AND (${session.sql})`).bind(listingId, ctx.principal.accountId, ...session.values).first()
  if (await saved()) return { applied: true }
  const formRow = await ctx.db.prepare(`SELECT intake.version AS formVersion,intake.fields_json AS formFields
    ${selection} ${latestIntakeForm} WHERE listing.id=? AND ${open} AND ${placeAvailable}`)
    .bind(listingId, now, now).first<{ formVersion: number | null; formFields: string | null }>()
  if (!formRow) throw new Stage0Error('conflict')
  const form = intakeForm(formRow)
  const answers = parseIntakeAnswers(input.version, input.answers, form)
  const existing = `SELECT 1 FROM volunteer_recruitment_applications WHERE listing_id=? AND account_id=?`
  const statements = [ctx.db.prepare(`INSERT INTO volunteer_recruitment_applications(listing_id,account_id,applied_at)
    VALUES(?,?,?)`).bind(listingId, ctx.principal.accountId, now)]
  if (form.version) statements.push(ctx.db.prepare(`INSERT INTO volunteer_intake_responses(listing_id,account_id,form_version,answers_json)
    VALUES(?,?,?,?)`).bind(listingId, ctx.principal.accountId, form.version, JSON.stringify(answers)))
  try {
    // The latest version and the live permission/capacity predicates are checked in the same write batch.
    await guardedBatch(ctx, `(${session.sql}) AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND email_verified_at IS NOT NULL)
      AND EXISTS(SELECT 1 ${selection} ${latestIntakeForm} WHERE listing.id=? AND ${open} AND ${placeAvailable}
        AND coalesce(intake.version,0)=?) AND NOT EXISTS(${existing})`,
    [...session.values, ctx.principal.accountId, listingId, now, now, form.version, listingId, ctx.principal.accountId], statements)
  } catch (error) {
    if (error instanceof Stage0Error && error.code === 'conflict' && await saved()) return { applied: true }
    throw error
  }
  return { applied: true }
}

function staffSelection(ctx: CommandContext, organizationId: string, occurrenceId: string, { programId, locationId }: Record<string, unknown>, includeManagement = true) {
  if (typeof programId !== 'string' || typeof locationId !== 'string' ||
    ![programId, locationId].every(id => id.length > 0 && id.length <= 256 && !/\p{Cc}/u.test(id))) throw new Stage0Error('invalid_input')
  const b = new Bindings(), now = ctx.clock.now()
  const scope = { kind: 'program_location' as const, programId, locationId }
  const target = `occurrence.organization_id=${b.add(organizationId)} AND occurrence.id=${b.add(occurrenceId)}
      AND occurrence.program_id=${b.add(programId)} AND occurrence.location_id=${b.add(locationId)}`
  const manage = includeManagement ? volunteerWritePredicate(b, ctx.principal, organizationId, scope, 'schedule.manage', now) : '0'
  return { b, now, scope, target, manage }
}

export async function setRecruitmentListing(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown) {
  const value = exactObject(body, ['programId','locationId','listed'], true)
  const { listed } = value
  if (typeof listed !== 'boolean') throw new Stage0Error('invalid_input')
  const { b, now, target, manage } = staffSelection(ctx, organizationId, occurrenceId, value)
  const published = listed ? `AND occurrence.status='published' AND occurrence.starts_at>${b.add(now)}` : ''
  await guardedBatch(ctx, `EXISTS(SELECT 1 FROM volunteer_occurrences occurrence WHERE ${target} AND (${manage}) ${published})`, b.values, [
    ctx.db.prepare(`INSERT INTO volunteer_recruitment_listings VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(organization_id,occurrence_id) DO UPDATE SET listed=excluded.listed,updated_at=excluded.updated_at,
        actor_account_id=excluded.actor_account_id,session_id=excluded.session_id`)
      .bind(ctx.ids.next(), organizationId, occurrenceId, Number(listed), now, ctx.principal.accountId, ctx.principal.sessionId),
  ])
  return { listed }
}

export async function saveRecruitmentForm(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown) {
  const value = exactObject(body, ['programId', 'locationId', 'version', 'fields'], true)
  const { version, fields } = parseIntakeForm(value.version, value.fields)
  const { b, now, target, manage } = staffSelection(ctx, organizationId, occurrenceId, value)
  const block = `EXISTS(SELECT 1 FROM volunteer_occurrences occurrence
    LEFT JOIN volunteer_recruitment_listings listing ON listing.organization_id=occurrence.organization_id AND listing.occurrence_id=occurrence.id
    ${latestIntakeForm}
    WHERE ${target} AND (${manage}) AND coalesce(intake.version,0)=${b.add(version)})`
  await guardedBatch(ctx, block, b.values, [
    ctx.db.prepare(`INSERT INTO volunteer_recruitment_listings VALUES(?,?,?,0,?,?,?)
      ON CONFLICT(organization_id,occurrence_id) DO NOTHING`)
      .bind(ctx.ids.next(), organizationId, occurrenceId, now, ctx.principal.accountId, ctx.principal.sessionId),
    ctx.db.prepare(`INSERT INTO volunteer_intake_forms(listing_id,version,fields_json,saved_at,actor_account_id,session_id)
      SELECT id,?,?,?,?,? FROM volunteer_recruitment_listings WHERE organization_id=? AND occurrence_id=?`)
      .bind(version + 1, JSON.stringify(fields), now, ctx.principal.accountId, ctx.principal.sessionId, organizationId, occurrenceId),
  ])
  return { version: version + 1, fields }
}

function recruitmentReviewPolicy(b: Bindings, ctx: CommandContext, organizationId: string, scope: ReturnType<typeof staffSelection>['scope'], now: number) {
  return recruitmentReviewActions.map(action => volunteerWritePredicate(b, ctx.principal, organizationId, scope, action, now))
    .map(predicate => `(${predicate})`).join(' AND ')
}

export async function getRecruitmentReview(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown) {
  const { b, now, scope, target, manage } = staffSelection(ctx, organizationId, occurrenceId, exactObject(body, ['programId','locationId'], true))
  const review = recruitmentReviewPolicy(b, ctx, organizationId, scope, now)
  const selected = await ctx.db.prepare(`SELECT coalesce(listing.listed,0) AS listed,(${manage}) AS canManage,
      (${review}) AS canReview,intake.version AS formVersion,intake.fields_json AS formFields FROM volunteer_occurrences occurrence
    LEFT JOIN volunteer_recruitment_listings listing ON listing.organization_id=occurrence.organization_id AND listing.occurrence_id=occurrence.id
    ${latestIntakeForm}
    WHERE ${target} AND ((${manage}) OR (${review}))`).bind(...b.values)
    .first<{ listed: number; canManage: number; canReview: number; formVersion: number|null; formFields: string|null }>()
  if (!selected) throw new Stage0Error('not_found')
  const rows = selected.canReview ? await ctx.db.prepare(`SELECT account.id,account.display_name AS name,account.email,
      CASE WHEN application.confirmed THEN 'confirmed' WHEN application.outcome IS NOT NULL THEN application.outcome ELSE 'pending' END AS status,
      (application.confirmed=0 AND occurrence.status='published' AND occurrence.starts_at>${b.add(now)}) AS canDecide,
      application.decision_id AS decisionId,application.outcome,application.message,contributor.display_name AS contributor,
      application.created_at AS decidedAt,submitted.form_version AS formVersion,submitted.answers_json AS formAnswers,original.fields_json AS formFields
    ${reviewSelection} JOIN accounts account ON account.id=application.applicant_account_id
    LEFT JOIN accounts contributor ON contributor.id=application.actor_account_id
    LEFT JOIN volunteer_intake_responses submitted ON submitted.listing_id=application.listing_id AND submitted.account_id=application.applicant_account_id
    LEFT JOIN volunteer_intake_forms original ON original.listing_id=submitted.listing_id AND original.version=submitted.form_version
    WHERE ${target} AND (${review})
    ORDER BY (application.decision_id IS NULL AND application.confirmed=0) DESC,application.applied_at,account.id LIMIT 50`).bind(...b.values)
    .all<{ id: string; name: string; email: string; status: 'pending'|'confirmed'|IntakeOutcome; canDecide:number;
      decisionId:string|null; outcome:IntakeOutcome|null; message:string|null; contributor:string|null; decidedAt:number|null;
      formVersion: number|null; formFields: string|null; formAnswers: string|null }>() : null
  const applicants = rows?.results.map(({ formVersion, formFields, formAnswers, decisionId, outcome, message, contributor, decidedAt, canDecide, ...row }) => {
    const decision = decisionId && {id:decisionId,outcome,message,contributor,decidedAt} as IntakeDecision | null
    const applicant = {...row, canDecide:Boolean(canDecide), ...(decision ? {decision} : {})}
    if (formAnswers === null) return applicant
    const answers = JSON.parse(formAnswers) as (string | boolean | null)[]
    const responses = intakeForm({ formVersion, formFields }).fields.map(({ label }, index) => ({ label, answer: answers[index] }))
    return { ...applicant, intake: { version: formVersion, responses } }
  }) ?? []
  return { listed: !!selected.listed, canManage: !!selected.canManage, applicants,
    ...(selected.canManage ? { form: intakeForm(selected) } : {}) }
}

/** Record a volunteer-facing outcome while the application is unplaced.
 * Receipt replay and the new decision both require the same live review scope. */
export async function decideRecruitmentIntake(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown) {
  const input = exactObject(body, ['programId','locationId','applicantId','expectedDecisionId','outcome','message'], true)
  const { applicantId, expectedDecisionId, outcome, message } = input
  const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value)
  if (!validId(applicantId) || (expectedDecisionId !== null && !validId(expectedDecisionId)) ||
      (outcome !== 'next_step' && outcome !== 'declined') || typeof message !== 'string' ||
      !message.trim() || message.trim().length > 500 || /\p{Cc}/u.test(message) ||
      !/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx, ctx.principal)
  const { b, now, scope, target } = staffSelection(ctx, organizationId, occurrenceId, input, false)
  const text = message.trim()
  const review = recruitmentReviewPolicy(b, ctx, organizationId, scope, now)
  const where = `${target} AND application.applicant_account_id=${b.add(applicantId)} AND (${review})`
  const authorized = ctx.db.prepare(`SELECT application.listing_id AS listingId ${reviewSelection} WHERE ${where}`).bind(...b.values)
  const application = await authorized.first<{listingId:string}>()
  if (!application) throw new Stage0Error('not_found')
  const digest = await secretDigest(JSON.stringify(['intake-review-v1',organizationId,occurrenceId,scope.programId,scope.locationId,applicantId,expectedDecisionId,outcome,text]))
  const replay = async () => {
    const saved = await ctx.db.prepare(`SELECT id,request_digest FROM volunteer_intake_review_events
      WHERE organization_id=? AND actor_account_id=? AND idempotency_key=?`)
      .bind(organizationId,ctx.principal.accountId,ctx.idempotencyKey).first<{id:string;request_digest:string}>()
    if (!saved) return null
    if (!await authorized.first()) throw new Stage0Error('not_found')
    if (saved.request_digest !== digest) throw new Stage0Error('conflict')
    return {id:saved.id}
  }
  const existing = await replay()
  if (existing) return existing
  const condition = `EXISTS(SELECT 1 ${reviewSelection} WHERE ${where} AND application.listing_id=${b.add(application.listingId)}
    AND application.confirmed=0 AND occurrence.status='published' AND occurrence.starts_at>${b.add(now)}
    AND application.decision_id IS ${b.add(expectedDecisionId)})`
  const id = ctx.ids.next()
  try {
    await guardedBatch(ctx, condition,b.values,[ctx.db.prepare(`INSERT INTO volunteer_intake_review_events
      (organization_id,id,listing_id,applicant_account_id,outcome,message,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(organizationId,id,application.listingId,applicantId,outcome,text,
        ctx.principal.accountId,ctx.principal.sessionId,ctx.requestId,ctx.idempotencyKey,digest,now)])
  } catch (error) {
    if ((error instanceof Stage0Error && error.code === 'conflict') ||
        (error instanceof Error && error.message.includes('UNIQUE constraint failed'))) {
      const saved = await replay()
      if (saved) return saved
      throw new Stage0Error('conflict')
    }
    throw error
  }
  return {id}
}
