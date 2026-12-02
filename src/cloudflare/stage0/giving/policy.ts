import type { Principal } from '../contracts'
import { accessPredicate } from '../access/policy'
import { Bindings } from '../db'

// An abandoned refresh must not hold a connection forever. Owner-initiated
// removal can mark it unknown after this interval; it never retries the token.
export const givingRefreshStaleMs = 10 * 60_000

/** Financial records are restricted to the live organization owner until a
 * separate financial-access grant exists. Generic volunteer access is not
 * authority to read or mutate donations or provider connections. */
export function givingOwnerPredicate(b:Bindings, principal:Principal, organizationId:string, now:number):string {
  const base = accessPredicate(b, principal, organizationId, 'organization.read', { kind:'organization' }, now)
  return `(${base}) AND EXISTS(SELECT 1 FROM organizations go WHERE go.id=${b.add(organizationId)} AND go.owner_account_id=${b.add(principal.accountId)})`
}
