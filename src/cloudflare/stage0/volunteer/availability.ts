import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext, Principal, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { compareAvailability, parseAvailabilitySettings } from './availability-time'
import { volunteerWritePredicate } from './policy'

type StoredAvailability = { organizationId: string; organizationName: string; revision: number; settings: string | null }

export async function listOwnAvailability(ctx: CommandContext) {
  const session = liveSessionCondition(ctx.principal, ctx.clock.now())
  const { results } = await ctx.db.prepare(`SELECT links.organization_id AS organizationId, o.name AS organizationName,
    coalesce(a.revision, 0) AS revision, a.settings
    FROM volunteer_availability_links links
    JOIN accounts va ON va.id=links.account_id
    JOIN organizations o ON o.id=links.organization_id
    LEFT JOIN volunteer_availability a ON a.organization_id=links.organization_id AND a.account_id=links.account_id
    WHERE links.account_id=? AND va.email_verified_at IS NOT NULL AND va.disabled_at IS NULL AND (${session.sql})
    ORDER BY o.name, o.id LIMIT 101`).bind(ctx.principal.accountId, ...session.values).all<StoredAvailability>()
  return {
    organizations: results.slice(0, 100).map(({ settings, ...row }) => ({ ...row, settings: settings === null ? null : JSON.parse(settings) })),
    truncated: results.length > 100,
  }
}

export async function saveOwnAvailability(ctx: CommandContext, input: unknown) {
  const { organizationId, revision, settings } = exactObject(input, ['organizationId','revision','settings'], true)
  if (typeof organizationId !== 'string' || !/^[\w:-]{1,256}$/.test(organizationId) || typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) throw new Stage0Error('invalid_input')
  const normalized = settings === null ? null : parseAvailabilitySettings(settings)
  const now = ctx.clock.now(), accountId = ctx.principal.accountId
  const session = liveSessionCondition(ctx.principal, now)
  const linked = `EXISTS(SELECT 1 FROM volunteer_availability_links l JOIN accounts a ON a.id=l.account_id
    WHERE l.organization_id=? AND l.account_id=? AND a.email_verified_at IS NOT NULL AND a.disabled_at IS NULL)`
  await guardedBatch(ctx, `(${session.sql}) AND ${linked} AND coalesce((
    SELECT revision FROM volunteer_availability WHERE organization_id=? AND account_id=?),0)=?`,
    [...session.values, organizationId, accountId, organizationId, accountId, revision], [
      ctx.db.prepare(`INSERT INTO volunteer_availability(organization_id,account_id,revision,settings,updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(organization_id,account_id) DO UPDATE SET revision=excluded.revision,settings=excluded.settings,updated_at=excluded.updated_at`)
        .bind(organizationId, accountId, revision + 1, normalized === null ? null : JSON.stringify(normalized), now),
    ])
  return { revision: revision + 1, settings: normalized }
}

/** Reuse the current assignment authority and person/occurrence scope. A coordinator
 * sees just an advisory result for this shift, never the stored schedule or contact.
 */
export async function assignmentAvailability(ctx: RequestContext, principal: Principal, organizationId: string, occurrenceId: string, selectors: {
  programId?: string; locationId?: string; personId?: string;
}) {
  const { programId, locationId, personId } = selectors
  if (!programId || !locationId || !personId) throw new Stage0Error('invalid_input')
  const bindings = new Bindings()
  const person = bindings.add(personId)
  const selectedOrg = bindings.add(organizationId), selectedOccurrence = bindings.add(occurrenceId)
  const program = bindings.add(programId), location = bindings.add(locationId)
  const allowed = volunteerWritePredicate(bindings, principal, organizationId, { kind: 'program_location', programId, locationId }, 'assignment.manage', ctx.clock.now())
  const row = await ctx.db.prepare(`SELECT o.starts_at AS startsAt, o.ends_at AS endsAt,
    CASE WHEN a.email_verified_at IS NOT NULL AND a.disabled_at IS NULL THEN v.settings END AS settings
    FROM volunteer_occurrences o
    JOIN volunteer_people_scopes p ON p.organization_id=o.organization_id AND p.person_id=${person}
      AND p.program_id=o.program_id AND p.location_id=o.location_id
    LEFT JOIN volunteer_availability_links l ON l.organization_id=o.organization_id AND l.person_id=p.person_id
    LEFT JOIN accounts a ON a.id=l.account_id
    LEFT JOIN volunteer_availability v ON v.organization_id=l.organization_id AND v.account_id=l.account_id
    WHERE o.organization_id=${selectedOrg} AND o.id=${selectedOccurrence}
      AND o.program_id=${program} AND o.location_id=${location} AND (${allowed})`).bind(...bindings.values)
    .first<{ startsAt: number; endsAt: number; settings: string | null }>()
  if (!row) throw new Stage0Error('not_found')
  if (!row.settings) return { status: 'unknown' } as const
  return { status: compareAvailability(parseAvailabilitySettings(JSON.parse(row.settings)), row.startsAt, row.endsAt) }
}
