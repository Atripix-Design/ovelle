import type { Principal, RequestContext } from '../../contracts'
import { Stage0Error } from '../../errors'
import { assertIdentityLinkPrincipal } from '../linking'
import { secretDigest, secretPattern } from '../secrets'
import { openPasswordTicket, sealPasswordTicket } from './tickets'

/** Server implementation is selected by trusted composition, never HTTP input.
 * This interface is not currently wired to a runtime package or public route. */
export interface OpaqueServer {
  startLogin(input: { serverSetup: string; registrationRecord: string | null; startLoginRequest: string; userIdentifier: string }): { serverLoginState: string; loginResponse: string }
  finishLogin(input: { serverLoginState: string; finishLoginRequest: string }): { sessionKey: string }
}
export interface OpaqueSetup { id: string; secret: string }
interface Claims { account: string; session: string; tokenDigest: string; bindingDigest: string; recordDigest: string; setupId: string; setupDigest: string; expires: number; state: string }
declare const proofBrand: unique symbol
export interface RegistrationProof { readonly [proofBrand]: true }
const proofs = new WeakMap<object, Omit<Claims, 'state' | 'setupDigest'>>()
export const validOpaqueValue = (value: unknown, size: number): value is string => typeof value === 'string' && value.length === size && /^[A-Za-z0-9_-]+$/.test(value)
export function validateOpaqueSetup(setup: OpaqueSetup): void {
  if (!setup || typeof setup.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(setup.id) || !validOpaqueValue(setup.secret, 171)) throw new Stage0Error('configuration')
}
function validateInputs(principal: Principal, token: string, binding: string, record: string): void {
  if (principal.transport !== 'browser' || typeof token !== 'string' || !secretPattern.test(token) || typeof binding !== 'string' || !secretPattern.test(binding) || !validOpaqueValue(record, 256)) throw new Stage0Error('invalid_input')
}

/** Prove the newly registered credential before persistence. The encrypted
 * ticket carries server ephemeral state between requests; it is bound to the
 * live transaction, session, record and current server setup. Admission, CSRF
 * and rate limiting are obligations of the future HTTP adapter. */
export async function startRegistrationProof(ctx: RequestContext, principal: Principal, token: string, binding: string, record: string,
  startRequest: string, setup: OpaqueSetup, keyMaterial: Uint8Array, server: OpaqueServer): Promise<{ response: string; ticket: string }> {
  validateInputs(principal, token, binding, record); validateOpaqueSetup(setup)
  if (!validOpaqueValue(startRequest, 128)) throw new Stage0Error('invalid_input')
  const source = Object.freeze({ ...principal })
  await assertIdentityLinkPrincipal(ctx, source)
  const tokenDigest = await secretDigest(token), bindingDigest = await secretDigest(binding), now = ctx.clock.now()
  const row = await ctx.db.prepare(`SELECT expires_at FROM password_registration_transactions WHERE token_digest=? AND binding_digest=? AND account_id=? AND session_id=?
    AND setup_id=? AND consumed_at IS NULL AND created_at<=? AND expires_at>?`).bind(tokenDigest, bindingDigest, source.accountId, source.sessionId, setup.id, now, now).first<{ expires_at: number }>()
  if (!row) throw new Stage0Error('unauthenticated')
  let result: ReturnType<OpaqueServer['startLogin']>
  try { result = server.startLogin({ serverSetup: setup.secret, registrationRecord: record, startLoginRequest: startRequest, userIdentifier: source.accountId }) } catch { throw new Stage0Error('unauthenticated') }
  if (!validOpaqueValue(result?.serverLoginState, 171) || !validOpaqueValue(result?.loginResponse, 427)) throw new Stage0Error('unauthenticated')
  const current = ctx.clock.now()
  if (current < now || current >= row.expires_at) throw new Stage0Error('unauthenticated')
  const claims: Claims = { account: source.accountId, session: source.sessionId, tokenDigest, bindingDigest, recordDigest: await secretDigest(record), setupId: setup.id, setupDigest: await secretDigest(setup.secret), expires: row.expires_at, state: result.serverLoginState }
  return { response: result.loginResponse, ticket: await sealPasswordTicket(claims, keyMaterial, 'registration') }
}

export async function finishRegistrationProof(ctx: RequestContext, principal: Principal, token: string, binding: string, record: string,
  ticket: string, finishRequest: string, setup: OpaqueSetup, keyMaterial: Uint8Array, server: OpaqueServer): Promise<RegistrationProof> {
  validateInputs(principal, token, binding, record); validateOpaqueSetup(setup)
  if (!validOpaqueValue(finishRequest, 86) || typeof ticket !== 'string' || ticket.length < 40 || ticket.length > 4096) throw new Stage0Error('invalid_input')
  const claims = await openPasswordTicket(ticket, keyMaterial, 'registration') as Claims
  const now = ctx.clock.now()
  if (!claims || claims.account !== principal.accountId || claims.session !== principal.sessionId || claims.tokenDigest !== await secretDigest(token)
    || claims.bindingDigest !== await secretDigest(binding) || claims.recordDigest !== await secretDigest(record) || claims.setupId !== setup.id
    || claims.setupDigest !== await secretDigest(setup.secret) || !Number.isSafeInteger(claims.expires) || claims.expires <= now || claims.expires > now + 300_000 || !validOpaqueValue(claims.state, 171)) throw new Stage0Error('unauthenticated')
  try { if (!validOpaqueValue(server.finishLogin({ serverLoginState: claims.state, finishLoginRequest: finishRequest })?.sessionKey, 86)) throw new Error() } catch { throw new Stage0Error('unauthenticated') }
  const proof = Object.freeze({}) as RegistrationProof
  proofs.set(proof, { account: claims.account, session: claims.session, tokenDigest: claims.tokenDigest, bindingDigest: claims.bindingDigest, recordDigest: claims.recordDigest, setupId: claims.setupId, expires: claims.expires })
  return proof
}

/** A proof is process-local, one-use and bound again at the storage boundary. */
export async function consumeRegistrationProof(proof: RegistrationProof, principal: Principal, token: string, binding: string, record: string, setupId: string, now: number): Promise<void> {
  const claims = proof && typeof proof === 'object' ? proofs.get(proof) : undefined
  if (claims) proofs.delete(proof)
  if (!claims || claims.account !== principal.accountId || claims.session !== principal.sessionId || claims.tokenDigest !== await secretDigest(token)
    || claims.bindingDigest !== await secretDigest(binding) || claims.recordDigest !== await secretDigest(record) || claims.setupId !== setupId || now >= claims.expires) throw new Stage0Error('unauthenticated')
}
