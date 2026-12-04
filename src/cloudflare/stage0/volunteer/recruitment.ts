import { liveSessionCondition } from '../auth/sessions'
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
const ownApplications = `FROM volunteer_recruitment_applications application
  JOIN volunteer_recruitment_listings listing ON listing.id=application.listing_id
  JOIN volunteer_occurrences occurrence ON occurrence.organization_id=listing.organization_id AND occurrence.id=listing.occurrence_id`
const confirmed = `EXISTS(SELECT 1 FROM volunteer_portal_invitations invitation
  JOIN volunteer_assignments assignment ON assignment.organization_id=invitation.organization_id AND assignment.id=invitation.assignment_id
  WHERE invitation.organization_id=listing.organization_id AND invitation.occurrence_id=listing.occurrence_id
    AND invitation.account_id=application.account_id AND assignment.status='confirmed')`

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
  return (await ctx.db.prepare(`SELECT listing.id,occurrence.title,organization.name AS organizationName,
      CASE WHEN ${confirmed} THEN 'confirmed' WHEN ${open} THEN 'pending' ELSE 'closed' END AS status
    ${ownApplications} JOIN organizations organization ON organization.id=listing.organization_id
    WHERE application.account_id=? AND (${session.sql}) ORDER BY application.applied_at DESC LIMIT 50`)
    .bind(now, ctx.principal.accountId, ...session.values).all()).results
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

function staffSelection(ctx: CommandContext, organizationId: string, occurrenceId: string, { programId, locationId }: Record<string, unknown>) {
  if (typeof programId !== 'string' || typeof locationId !== 'string' ||
    ![programId, locationId].every(id => id.length > 0 && id.length <= 256 && !/\p{Cc}/u.test(id))) throw new Stage0Error('invalid_input')
  const b = new Bindings(), now = ctx.clock.now()
  const scope = { kind: 'program_location' as const, programId, locationId }
  const target = `occurrence.organization_id=${b.add(organizationId)} AND occurrence.id=${b.add(occurrenceId)}
      AND occurrence.program_id=${b.add(programId)} AND occurrence.location_id=${b.add(locationId)}`
  const manage = volunteerWritePredicate(b, ctx.principal, organizationId, scope, 'schedule.manage', now)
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

export async function getRecruitmentReview(ctx: CommandContext, organizationId: string, occurrenceId: string, body: unknown) {
  const { b, now, scope, target, manage } = staffSelection(ctx, organizationId, occurrenceId, exactObject(body, ['programId','locationId'], true))
  const review = volunteerWritePredicate(b, ctx.principal, organizationId, scope, 'readiness.review', now)
  const readPeople = volunteerWritePredicate(b, ctx.principal, organizationId, scope, 'people.read', now)
  const selected = await ctx.db.prepare(`SELECT coalesce(listing.listed,0) AS listed,(${manage}) AS canManage,
      ((${review}) AND (${readPeople})) AS canReview,intake.version AS formVersion,intake.fields_json AS formFields FROM volunteer_occurrences occurrence
    LEFT JOIN volunteer_recruitment_listings listing ON listing.organization_id=occurrence.organization_id AND listing.occurrence_id=occurrence.id
    ${latestIntakeForm}
    WHERE ${target} AND ((${manage}) OR ((${review}) AND (${readPeople})))`).bind(...b.values)
    .first<{ listed: number; canManage: number; canReview: number; formVersion: number|null; formFields: string|null }>()
  if (!selected) throw new Stage0Error('not_found')
  const rows = selected.canReview ? await ctx.db.prepare(`SELECT account.id,account.display_name AS name,account.email,
      CASE WHEN ${confirmed} THEN 'confirmed' ELSE 'pending' END AS status,
      submitted.form_version AS formVersion,submitted.answers_json AS formAnswers,original.fields_json AS formFields
    ${ownApplications} JOIN accounts account ON account.id=application.account_id
    LEFT JOIN volunteer_intake_responses submitted ON submitted.listing_id=application.listing_id AND submitted.account_id=application.account_id
    LEFT JOIN volunteer_intake_forms original ON original.listing_id=submitted.listing_id AND original.version=submitted.form_version
    WHERE ${target} AND (${review}) AND (${readPeople})
    ORDER BY status DESC,application.applied_at,account.id LIMIT 50`).bind(...b.values)
    .all<{ id: string; name: string; email: string; status: 'pending'|'confirmed'; formVersion: number|null; formFields: string|null; formAnswers: string|null }>() : null
  const applicants = rows?.results.map(({ formVersion, formFields, formAnswers, ...applicant }) => {
    if (formAnswers === null) return applicant
    const answers = JSON.parse(formAnswers) as (string | boolean | null)[]
    const responses = intakeForm({ formVersion, formFields }).fields.map(({ label }, index) => ({ label, answer: answers[index] }))
    return { ...applicant, intake: { version: formVersion, responses } }
  }) ?? []
  return { listed: !!selected.listed, canManage: !!selected.canManage, applicants,
    ...(selected.canManage ? { form: intakeForm(selected) } : {}) }
}
