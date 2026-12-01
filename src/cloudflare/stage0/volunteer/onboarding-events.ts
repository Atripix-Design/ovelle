import type { Principal, RequestContext } from '../contracts'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { loadLiveSession } from '../auth/sessions'
import { accessPredicate } from '../access/policy'

/** An unscheduled event is visible only in its authorized program/location scope. */
export async function listOnboardingEvents(ctx: RequestContext, principal: Principal, organizationId: string, programId: string, locationId: string) {
  if (![programId, locationId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value))) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx, principal)
  const b = new Bindings()
  const allowed = accessPredicate(b, principal, organizationId, 'program.read', { kind: 'program_location', programId, locationId }, ctx.clock.now())
  const rows = await ctx.db.prepare(`SELECT id,title,address,description,banner_data_url AS banner FROM onboarding_event_drafts
    WHERE organization_id=${b.add(organizationId)} AND program_id=${b.add(programId)} AND location_id=${b.add(locationId)} AND occurrence_id IS NULL AND (${allowed}) LIMIT 1`).bind(...b.values).all()
  return { events: rows.results }
}
