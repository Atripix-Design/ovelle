import type { RequestContext } from '../../contracts'
import { guardedBatch } from '../../db'
import { Stage0Error } from '../../errors'
import { normalizedEmail } from '../contact'
import { schedulePasswordVerification } from '../contact-delivery'
import { consumeAuthEmailBudget, consumePasswordCodeAttempt, finishAuthAttempt, reserveAuthAttempt } from '../limits'
import { isPasswordCode, newPasswordEmailProof, passwordEmailProofDigest } from './email-proof'
import { randomSecret, secretDigest, secretPattern } from '../secrets'
import { type OpaqueServer, type OpaqueSetup, validOpaqueValue, validateOpaqueSetup } from './proof'
import { type SignupOpaqueServer } from './signup-credential'
import { openPasswordTicket, sealPasswordTicket } from './tickets'

// Email alone must not weaken the existing step-up/recovery policy for privileged
// organization accounts. Rechecked at each proof boundary and the final write.
const eligible = `a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM organizations o WHERE o.owner_account_id=a.id)
  AND NOT EXISTS(SELECT 1 FROM organization_memberships m WHERE m.account_id=a.id AND m.state='active' AND m.preset='admin')`
type Browser = { token: string; binding: string }
type Reset = { account_id: string; email: string; credential_version: number; security_version: number; verified_at: number; expires_at: number }
type Claims = { tokenDigest: string; bindingDigest: string; account: string; version: number; epoch: number; recordDigest: string; setupId: string; setupDigest: string; expires: number; state: string }

/** Generic response whether the address is absent, ineligible or delivery fails.
 * The future public adapter must enforce Origin, CSRF, Turnstile, trusted IP,
 * generic error mapping and secure browser-bound cookies. */
export async function beginPasswordReset(ctx: RequestContext, input: { email: string; ip: string; delivery?: 'link' | 'code' }, budgetKey: Uint8Array): Promise<Browser> {
  const email = normalizedEmail(input.email), ip = input.ip
  await consumeAuthEmailBudget(ctx, { email, ip }, budgetKey)
  const account = await ctx.db.prepare(`SELECT a.id,a.security_version,c.version FROM accounts a JOIN password_credential_active c ON c.account_id=a.id
    WHERE a.email=? AND ${eligible}`).bind(email).first<{ id: string; security_version: number; version: number }>()
  const token = randomSecret(), binding = randomSecret(), contact = newPasswordEmailProof(input.delivery), now = ctx.clock.now()
  await ctx.db.batch([
    ctx.db.prepare('DELETE FROM password_reset_transactions WHERE token_digest IN (SELECT token_digest FROM password_reset_transactions WHERE expires_at<=? LIMIT 100)').bind(now),
    ctx.db.prepare(`INSERT INTO password_reset_transactions(token_digest,binding_digest,email,account_id,credential_version,security_version,contact_digest,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).bind(await secretDigest(token), await secretDigest(binding), email, account?.id ?? null, account?.version ?? null,
      account?.security_version ?? null, account ? await passwordEmailProofDigest('reset', { token, binding }, contact, budgetKey) : null, now, now + 900_000),
  ])
  await schedulePasswordVerification(ctx, email, contact, 'password-reset', Boolean(account), input.delivery)
  return { token, binding }
}

const current = `EXISTS(SELECT 1 FROM accounts a JOIN password_credential_active c ON c.account_id=a.id
  WHERE a.id=? AND a.email=? AND a.security_version=? AND c.version=? AND ${eligible})`

export async function confirmPasswordResetEmail(ctx: RequestContext, input: Browser & { contact: string; ip: string }, budgetKey: Uint8Array): Promise<void> {
  input = Object.freeze({ ...input })
  if (![input.token, input.binding].every(value => typeof value === 'string' && secretPattern.test(value))) throw new Stage0Error('invalid_input')
  if (isPasswordCode(input.contact)) await consumePasswordCodeAttempt(ctx, 'reset', input.token, budgetKey)
  const token = await secretDigest(input.token), binding = await secretDigest(input.binding), contact = await passwordEmailProofDigest('reset', input, input.contact, budgetKey), now = ctx.clock.now()
  const row = await ctx.db.prepare(`SELECT account_id,email,credential_version,security_version FROM password_reset_transactions
    WHERE token_digest=? AND binding_digest=? AND contact_digest=? AND verified_at IS NULL AND consumed_at IS NULL AND created_at<=? AND expires_at>?`)
    .bind(token, binding, contact, now, now).first<Reset>()
  const lease = await reserveAuthAttempt(ctx, { email: row?.email ?? 'password-reset-confirm', ip: input.ip }, budgetKey)
  let success = false
  try {
    if (!row) throw new Stage0Error('unauthenticated')
    const commitAt = ctx.clock.now()
    if (commitAt < now) throw new Stage0Error('unauthenticated')
    await guardedBatch(ctx, `EXISTS(SELECT 1 FROM password_reset_transactions WHERE token_digest=? AND binding_digest=? AND contact_digest=?
      AND verified_at IS NULL AND consumed_at IS NULL AND created_at<=? AND expires_at>?) AND ${current}`,
    [token, binding, contact, commitAt, commitAt, row.account_id, row.email, row.security_version, row.credential_version], [
      ctx.db.prepare('UPDATE password_reset_transactions SET verified_at=? WHERE token_digest=?').bind(commitAt, token),
    ])
    success = true
  } finally { await finishAuthAttempt(ctx, lease, success) }
}

async function loadReset(ctx: RequestContext, input: Browser): Promise<{ row: Reset; token: string; binding: string }> {
  if (![input.token, input.binding].every(value => typeof value === 'string' && secretPattern.test(value))) throw new Stage0Error('invalid_input')
  const token = await secretDigest(input.token), binding = await secretDigest(input.binding), now = ctx.clock.now()
  const row = await ctx.db.prepare(`SELECT account_id,email,credential_version,security_version,verified_at,expires_at FROM password_reset_transactions
    WHERE token_digest=? AND binding_digest=? AND verified_at IS NOT NULL AND consumed_at IS NULL AND created_at<=? AND expires_at>?`)
    .bind(token, binding, now, now).first<Reset>()
  if (!row || !await ctx.db.prepare(`SELECT 1 WHERE ${current}`).bind(row.account_id, row.email, row.security_version, row.credential_version).first()) throw new Stage0Error('unauthenticated')
  return { row, token, binding }
}

/** Ceremony helpers are internal only. The eventual adapter must bound all
 * requests and reserve per-IP admission before invoking cryptography. */
export async function startResetCredential(ctx: RequestContext, input: Browser & { request: string }, setup: OpaqueSetup, server: SignupOpaqueServer): Promise<{ response: string }> {
  input = Object.freeze({ ...input }); setup = Object.freeze({ ...setup }); validateOpaqueSetup(setup)
  if (!validOpaqueValue(input.request, 43)) throw new Stage0Error('invalid_input')
  const { row } = await loadReset(ctx, input)
  let response: string
  try { response = server.createRegistrationResponse({ serverSetup: setup.secret, userIdentifier: row.account_id, registrationRequest: input.request }).registrationResponse }
  catch { throw new Stage0Error('unauthenticated') }
  if (!validOpaqueValue(response, 86)) throw new Stage0Error('unauthenticated')
  return { response }
}

export async function proveResetCredential(ctx: RequestContext, input: Browser & { record: string; request: string }, setup: OpaqueSetup, ticketKey: Uint8Array, server: OpaqueServer): Promise<{ response: string; ticket: string }> {
  input = Object.freeze({ ...input }); setup = Object.freeze({ ...setup }); validateOpaqueSetup(setup)
  if (!validOpaqueValue(input.record, 256) || !validOpaqueValue(input.request, 128)) throw new Stage0Error('invalid_input')
  const { row, token, binding } = await loadReset(ctx, input)
  let result: ReturnType<OpaqueServer['startLogin']>
  try { result = server.startLogin({ serverSetup: setup.secret, userIdentifier: row.account_id, registrationRecord: input.record, startLoginRequest: input.request }) }
  catch { throw new Stage0Error('unauthenticated') }
  if (!validOpaqueValue(result?.serverLoginState, 171) || !validOpaqueValue(result?.loginResponse, 427) || ctx.clock.now() >= row.expires_at) throw new Stage0Error('unauthenticated')
  const claims: Claims = { tokenDigest: token, bindingDigest: binding, account: row.account_id, version: row.credential_version, epoch: row.security_version,
    recordDigest: await secretDigest(input.record), setupId: setup.id, setupDigest: await secretDigest(setup.secret), expires: row.expires_at, state: result.serverLoginState }
  return { response: result.loginResponse, ticket: await sealPasswordTicket(claims, ticketKey, 'reset') }
}

/** Reset never issues a session. Atomic version/epoch guards revoke all prior
 * sessions and admit only one competing recovery, even during role changes. */
export async function finishPasswordReset(ctx: RequestContext, input: Browser & { record: string; ticket: string; request: string }, setup: OpaqueSetup,
  ticketKey: Uint8Array, server: OpaqueServer): Promise<void> {
  input = Object.freeze({ ...input }); setup = Object.freeze({ ...setup }); validateOpaqueSetup(setup)
  if (!validOpaqueValue(input.record, 256) || !validOpaqueValue(input.request, 86)) throw new Stage0Error('invalid_input')
  const { row, token, binding } = await loadReset(ctx, input)
  const claims = await openPasswordTicket(input.ticket, ticketKey, 'reset') as Claims
  if (!claims || claims.tokenDigest !== token || claims.bindingDigest !== binding || claims.account !== row.account_id || claims.version !== row.credential_version
    || claims.epoch !== row.security_version || claims.recordDigest !== await secretDigest(input.record) || claims.setupId !== setup.id
    || claims.setupDigest !== await secretDigest(setup.secret) || claims.expires !== row.expires_at || !validOpaqueValue(claims.state, 171)) throw new Stage0Error('unauthenticated')
  try { if (!validOpaqueValue(server.finishLogin({ serverLoginState: claims.state, finishLoginRequest: input.request })?.sessionKey, 86)) throw new Error() }
  catch { throw new Stage0Error('unauthenticated') }
  const now = ctx.clock.now()
  if (now < row.verified_at || now >= row.expires_at) throw new Stage0Error('unauthenticated')
  await guardedBatch(ctx, `EXISTS(SELECT 1 FROM password_reset_transactions WHERE token_digest=? AND binding_digest=? AND account_id=?
    AND credential_version=? AND security_version=? AND verified_at=? AND consumed_at IS NULL AND created_at<=? AND expires_at>?) AND ${current}`,
  [token, binding, row.account_id, row.credential_version, row.security_version, row.verified_at, now, now,
    row.account_id, row.email, row.security_version, row.credential_version], [
    ctx.db.prepare('UPDATE password_reset_transactions SET consumed_at=? WHERE token_digest=?').bind(now, token),
    ctx.db.prepare("INSERT INTO password_credential_records(account_id,version,protocol,setup_id,registration_record,created_at) VALUES(?,?,'opaque-v1',?,?,?)").bind(row.account_id, row.credential_version + 1, setup.id, input.record, now),
    ctx.db.prepare('UPDATE password_credential_active SET version=? WHERE account_id=?').bind(row.credential_version + 1, row.account_id),
    ctx.db.prepare('UPDATE accounts SET security_version=security_version+1 WHERE id=?').bind(row.account_id),
    ctx.db.prepare('UPDATE sessions SET revoked_at=coalesce(revoked_at,?) WHERE account_id=?').bind(now, row.account_id),
    ctx.db.prepare('INSERT INTO password_reset_events(id,account_id,from_version,to_version,request_id,created_at) VALUES(?,?,?,?,?,?)')
      .bind(ctx.ids.next(), row.account_id, row.credential_version, row.credential_version + 1, ctx.requestId, now),
  ])
}
