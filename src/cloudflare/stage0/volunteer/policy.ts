import type { Principal, Scope } from '../contracts'
import { Bindings } from '../db'
import { accessPredicate } from '../access/policy'

export const volunteerActions = Object.freeze(['people.read','people.create','schedule.manage','assignment.manage','readiness.review','attendance.manage','hours.review'] as const)
export type VolunteerAction = typeof volunteerActions[number]

/** Compose existing live-session and scope enforcement with a separate grant.
 * This SQL belongs in the same guarded transaction as the protected write.
 */
export function volunteerWritePredicate(b: Bindings, principal: Principal, organizationId: string, scope: Scope & { kind: 'program_location'; programId: string; locationId: string }, action: VolunteerAction, now: number): string {
  const base = accessPredicate(b, principal, organizationId, 'program.read', scope, now)
  return volunteerPredicate(b, principal, organizationId, action, base, b.add(scope.programId), b.add(scope.locationId))
}

/** Uses the fixed capability row alias also used by the base access policy. */
export function volunteerCapabilityPredicate(b: Bindings, principal: Principal, organizationId: string, action: VolunteerAction, now: number): string {
  const base = accessPredicate(b, principal, organizationId, 'program.read', {kind:'organization'}, now, 'capability')
  return volunteerPredicate(b, principal, organizationId, action, base, 'capability.program_id', 'capability.location_id')
}

function volunteerPredicate(b: Bindings, principal: Principal, organizationId: string, action: VolunteerAction, base: string, program: string, location: string): string {
  const org = b.add(organizationId)
  const account = b.add(principal.accountId)
  return `(${base}) AND EXISTS(SELECT 1 FROM organizations vo JOIN organization_memberships vm ON vm.organization_id=vo.id
    JOIN stage0_live_sessions vs ON vs.account_id=vm.account_id AND vs.id=${b.add(principal.sessionId)}
    WHERE vo.id=${org} AND vm.account_id=${account} AND vm.state='active'
      -- Every workflow grant can expose or change volunteer records; require
      -- user-verified passkey assurance regardless of the member's preset.
      AND vs.assurance='passkey'
      AND ${volunteerEntitlementPredicate(b, action, program, location)})`
}

// Membership entitlement only. Callers enforce session and scope policy separately.
export function volunteerEntitlementPredicate(b: Bindings, action: VolunteerAction, program: string, location: string): string {
  return `(vo.owner_account_id=vm.account_id OR EXISTS(SELECT 1 FROM volunteer_grants vg
    WHERE vg.organization_id=vo.id AND vg.membership_id=vm.id AND vg.action=${b.add(action)}
      AND (vg.program_id IS NULL OR vg.program_id=${program}) AND (vg.location_id IS NULL OR vg.location_id=${location})))`
}
