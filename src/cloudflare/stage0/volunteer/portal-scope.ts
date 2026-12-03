import { liveSessionCondition } from '../auth/sessions'
import type { Principal } from '../contracts'
import type { Bindings } from '../db'

/** A volunteer account may access only the assignment accepted by that account. */
export function personalAssignmentPredicate(
  bindings: Bindings, principal: Principal, organizationId: string, assignmentId: string, now: number,
): string {
  const session = liveSessionCondition(principal, now)
  let index = 0
  const live = session.sql.replaceAll('?', () => bindings.add(session.values[index++]))
  return `(${live}) AND EXISTS(SELECT 1 FROM volunteer_portal_invitations vpi
    WHERE vpi.organization_id=${bindings.add(organizationId)} AND vpi.assignment_id=${bindings.add(assignmentId)}
      AND vpi.account_id=${bindings.add(principal.accountId)})`
}
