import type { RequestContext } from '../../contracts'
import { auditStatement, guardedBatch } from '../../db'
import { Stage0Error } from '../../errors'
import { normalizedEmail, normalizedUsername } from '../contact'
import { finishAuthAttempt, reserveAuthAttempt } from '../limits'
import { randomSecret, secretDigest, secretMac, secretPattern } from '../secrets'
import { absoluteSessionLifetimeMs, prepareSessionIssuance, type IssuedSession, type SessionRow } from '../sessions'
import { type OpaqueServer, type OpaqueSetup, validOpaqueValue, validateOpaqueSetup } from './proof'
import { openPasswordTicket, sealPasswordTicket } from './tickets'

type Credential = { account_id: string; email:string; security_version: number; version: number; registration_record: string }
type Transaction = { account_id: string | null; credential_version: number | null; account_security_version: number | null; attempt_id: string; expires_at: number }
type Ticket = { tokenDigest: string; bindingDigest: string; setupId: string; setupDigest: string; expires: number; state: string }

/** Internal only. The future HTTP adapter must enforce exact Origin, CSRF and
 * Turnstile before exposing this flow, and keep selectors/bindings out of URLs. */
export async function startPasswordLogin(ctx: RequestContext, input: { email: string; request: string; ip: string }, setup: OpaqueSetup,
  ticketKey: Uint8Array, budgetKey: Uint8Array, server: OpaqueServer): Promise<{ token: string; binding: string; ticket: string; response: string }> {
  if(typeof input.email!=='string')throw new Stage0Error('invalid_input')
  const selector = input.email.includes('@') ? normalizedEmail(input.email) : normalizedUsername(input.email), profile = Object.freeze({ ...setup })
  validateOpaqueSetup(profile)
  if (!validOpaqueValue(input.request, 128)) throw new Stage0Error('invalid_input')
  const row = await ctx.db.prepare(`SELECT a.id AS account_id,a.email,a.security_version,p.version,p.registration_record FROM accounts a
    JOIN password_credential_active c ON c.account_id=a.id JOIN password_credential_records p ON p.account_id=c.account_id AND p.version=c.version
    LEFT JOIN account_usernames u ON u.account_id=a.id
    WHERE (a.email=? OR u.username=?) AND a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL AND p.protocol='opaque-v1' AND p.setup_id=?`)
    .bind(selector,selector,profile.id).first<Credential>()
  // Email and username aliases for one account share the same keyed attempt
  // budget. The global operation and IP budgets apply before this lookup.
  const lease = await reserveAuthAttempt(ctx, { email:row?.email ?? selector, ip: input.ip }, budgetKey)
  let persisted = false
  try {
    // Compute the fake identity even for known accounts to avoid a branch-specific
    // secret derivation. Unknown accounts still get a real OPAQUE fake response.
    const fakeId = await secretMac(budgetKey, ['ovelle:opaque-unknown:v1', selector])
    let response: ReturnType<OpaqueServer['startLogin']>
    try { response = server.startLogin({ serverSetup: profile.secret, registrationRecord: row?.registration_record ?? null, startLoginRequest: input.request, userIdentifier: row?.account_id ?? fakeId }) }
    catch { throw new Stage0Error('unauthenticated') }
    if (!validOpaqueValue(response?.serverLoginState, 171) || !validOpaqueValue(response?.loginResponse, 427)) throw new Stage0Error('unauthenticated')
    const createdAt = ctx.clock.now(), token = randomSecret(), binding = randomSecret()
    const tokenDigest = await secretDigest(token), bindingDigest = await secretDigest(binding), setupDigest = await secretDigest(profile.secret)
    const ticket = await sealPasswordTicket({ tokenDigest, bindingDigest, setupId: profile.id, setupDigest, expires: createdAt + 300_000, state: response.serverLoginState }, ticketKey, 'login')
    const now = ctx.clock.now()
    if (now < createdAt || now >= createdAt + 300_000) throw new Stage0Error('unauthenticated')
    await ctx.db.batch([
      ctx.db.prepare('DELETE FROM password_login_transactions WHERE token_digest IN (SELECT token_digest FROM password_login_transactions WHERE expires_at<=? LIMIT 100)').bind(now),
      ctx.db.prepare(`INSERT INTO password_login_transactions(token_digest,binding_digest,account_id,credential_version,account_security_version,setup_id,setup_digest,attempt_id,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(tokenDigest, bindingDigest, row?.account_id ?? null, row?.version ?? null, row?.security_version ?? null, profile.id, setupDigest, lease, createdAt, createdAt + 300_000),
    ])
    persisted = true
    return { token, binding, ticket, response: response.loginResponse }
  } finally { if (!persisted) await finishAuthAttempt(ctx, lease, false) }
}

/** Verification and session issuance are bound to the current account epoch and
 * active credential in one guarded D1 batch. No public route invokes this yet. */
export async function finishPasswordLogin(ctx: RequestContext, input: { token: string; binding: string; ticket: string; request: string; ip: string }, setup: OpaqueSetup,
  ticketKey: Uint8Array, budgetKey: Uint8Array, server: OpaqueServer): Promise<IssuedSession> {
  const profile = Object.freeze({ ...setup }); validateOpaqueSetup(profile)
  if (typeof input.token !== 'string' || !secretPattern.test(input.token) || typeof input.binding !== 'string' || !secretPattern.test(input.binding) || !validOpaqueValue(input.request, 86)) throw new Stage0Error('invalid_input')
  // Every finish, including retries, consumes a separate per-IP budget on failure.
  const lease = await reserveAuthAttempt(ctx, { email: 'opaque-login-finish', ip: input.ip }, budgetKey)
  let success = false, startLease: string | null = null
  try {
    const tokenDigest = await secretDigest(input.token), bindingDigest = await secretDigest(input.binding), setupDigest = await secretDigest(profile.secret)
    const selectedAt = ctx.clock.now()
    const row = await ctx.db.prepare(`SELECT account_id,credential_version,account_security_version,attempt_id,expires_at FROM password_login_transactions
      WHERE token_digest=? AND binding_digest=? AND setup_id=? AND setup_digest=? AND consumed_at IS NULL AND created_at<=? AND expires_at>?`)
      .bind(tokenDigest, bindingDigest, profile.id, setupDigest, selectedAt, selectedAt).first<Transaction>()
    if (!row) throw new Stage0Error('unauthenticated')
    startLease = row.attempt_id
    const ticket = await openPasswordTicket(input.ticket, ticketKey, 'login') as Ticket
    if (!ticket || ticket.tokenDigest !== tokenDigest || ticket.bindingDigest !== bindingDigest || ticket.setupId !== profile.id || ticket.setupDigest !== setupDigest
      || ticket.expires !== row.expires_at || !validOpaqueValue(ticket.state, 171)) throw new Stage0Error('unauthenticated')
    try { if (!validOpaqueValue(server.finishLogin({ serverLoginState: ticket.state, finishLoginRequest: input.request })?.sessionKey, 86)) throw new Error() }
    catch { throw new Stage0Error('unauthenticated') }
    if (!row.account_id || row.credential_version === null || row.account_security_version === null) throw new Stage0Error('unauthenticated')
    const now = ctx.clock.now()
    if (now < selectedAt || now >= row.expires_at) throw new Stage0Error('unauthenticated')
    const session: SessionRow = { id: ctx.ids.next(), account_id: row.account_id, transport: 'browser', method: 'password', assurance: 'authenticated',
      account_security_version: row.account_security_version, external_identity_id: null, external_identity_version: null, connection_id: null, connection_version: null,
      created_at: now, authenticated_at: now, passkey_verified_at: null, expires_at: now + absoluteSessionLifetimeMs }
    const prepared = await prepareSessionIssuance(ctx, session)
    const commitAt = ctx.clock.now()
    if (commitAt < now || commitAt >= row.expires_at) throw new Stage0Error('unauthenticated')
    await guardedBatch(ctx, `EXISTS(SELECT 1 FROM password_login_transactions WHERE token_digest=? AND binding_digest=? AND account_id=? AND credential_version=?
      AND account_security_version=? AND setup_id=? AND setup_digest=? AND consumed_at IS NULL AND created_at<=? AND expires_at>?)
      AND EXISTS(SELECT 1 FROM accounts a JOIN password_credential_active c ON c.account_id=a.id
        JOIN password_credential_records p ON p.account_id=c.account_id AND p.version=c.version
        WHERE a.id=? AND a.disabled_at IS NULL AND a.email_verified_at IS NOT NULL AND a.security_version=? AND c.version=? AND p.setup_id=? AND p.protocol='opaque-v1')`,
    [tokenDigest, bindingDigest, row.account_id, row.credential_version, row.account_security_version, profile.id, setupDigest, commitAt, commitAt,
      row.account_id, row.account_security_version, row.credential_version, profile.id], [
      ctx.db.prepare('UPDATE password_login_transactions SET consumed_at=? WHERE token_digest=?').bind(commitAt, tokenDigest),
      prepared.insert, auditStatement(ctx, 'session.issue', session.id, prepared.issued.principal),
    ])
    success = true
    return prepared.issued
  } finally {
    await finishAuthAttempt(ctx, lease, success)
    if (startLease) await finishAuthAttempt(ctx, startLease, success)
  }
}
