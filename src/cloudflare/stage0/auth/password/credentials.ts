import type { Principal, RequestContext } from '../../contracts'
import { guardedBatch } from '../../db'
import { Stage0Error } from '../../errors'
import { assertIdentityLinkPrincipal, identityLinkGuard } from '../linking'
import { randomSecret, secretDigest, secretPattern } from '../secrets'
import { consumeRegistrationProof, type RegistrationProof } from './proof'

/** The setup ID comes only from reviewed server configuration. The random
 * browser binding is distinct from the transaction selector. A future HTTP
 * adapter must keep both out of URLs and enforce Origin, CSRF and admission. */
export async function beginPasswordRegistration(ctx: RequestContext, principal: Principal, setupId: string): Promise<{ token: string; binding: string }> {
  if (principal.transport !== 'browser' || typeof setupId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(setupId)) throw new Stage0Error('invalid_input')
  const source = Object.freeze({ ...principal })
  await assertIdentityLinkPrincipal(ctx, source)
  const createdAt = ctx.clock.now()
  const token = randomSecret(), binding = randomSecret()
  const tokenDigest = await secretDigest(token), bindingDigest = await secretDigest(binding)
  const now = ctx.clock.now()
  if (now < createdAt || now >= createdAt + 300_000) throw new Stage0Error('unauthenticated')
  const authority = identityLinkGuard(source, now)
  await guardedBatch(ctx, `${authority.sql} AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND disabled_at IS NULL AND email_verified_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM password_credential_records WHERE account_id=?) AND NOT EXISTS(SELECT 1 FROM password_credential_active WHERE account_id=?)`,
  [...authority.values, source.accountId, source.accountId, source.accountId], [
    ctx.db.prepare('DELETE FROM password_registration_transactions WHERE token_digest IN (SELECT token_digest FROM password_registration_transactions WHERE expires_at<=? LIMIT 100)').bind(now),
    ctx.db.prepare('INSERT INTO password_registration_transactions(token_digest,binding_digest,account_id,session_id,setup_id,created_at,expires_at) VALUES(?,?,?,?,?,?,?)')
      .bind(tokenDigest, bindingDigest, source.accountId, source.sessionId, setupId, createdAt, createdAt + 300_000),
  ])
  return { token, binding }
}

/** Internal persistence boundary only. No HTTP route currently invokes it. */
export async function registerFirstPasswordCredential(ctx: RequestContext, principal: Principal, token: string, binding: string, registrationRecord: string, proof: RegistrationProof): Promise<void> {
  if (principal.transport !== 'browser' || typeof token !== 'string' || !secretPattern.test(token) || typeof binding !== 'string' || !secretPattern.test(binding)
    || typeof registrationRecord !== 'string' || !/^[A-Za-z0-9_-]{256}$/.test(registrationRecord)) throw new Stage0Error('invalid_input')
  const source = Object.freeze({ ...principal })
  await assertIdentityLinkPrincipal(ctx, source)
  const tokenDigest = await secretDigest(token), bindingDigest = await secretDigest(binding)
  const selectedAt = ctx.clock.now()
  const transaction = await ctx.db.prepare(`SELECT setup_id FROM password_registration_transactions WHERE token_digest=? AND binding_digest=? AND account_id=? AND session_id=?
    AND consumed_at IS NULL AND created_at<=? AND expires_at>?`).bind(tokenDigest, bindingDigest, source.accountId, source.sessionId, selectedAt, selectedAt).first<{ setup_id: string }>()
  if (!transaction) throw new Stage0Error('unauthenticated')
  const proofAt = ctx.clock.now()
  if (proofAt < selectedAt) throw new Stage0Error('unauthenticated')
  await consumeRegistrationProof(proof, source, token, binding, registrationRecord, transaction.setup_id, proofAt)
  const now = ctx.clock.now()
  if (now < proofAt) throw new Stage0Error('unauthenticated')
  const authority = identityLinkGuard(source, now)
  await guardedBatch(ctx, `${authority.sql} AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND disabled_at IS NULL AND email_verified_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM password_credential_records WHERE account_id=?) AND NOT EXISTS(SELECT 1 FROM password_credential_active WHERE account_id=?)
    AND EXISTS(SELECT 1 FROM password_registration_transactions WHERE token_digest=? AND binding_digest=? AND account_id=? AND session_id=? AND setup_id=?
      AND consumed_at IS NULL AND created_at<=? AND expires_at>?)`,
  [...authority.values, source.accountId, source.accountId, source.accountId, tokenDigest, bindingDigest, source.accountId, source.sessionId, transaction.setup_id, now, now], [
    ctx.db.prepare('UPDATE password_registration_transactions SET consumed_at=? WHERE token_digest=?').bind(now, tokenDigest),
    ctx.db.prepare(`INSERT INTO password_credential_records(account_id,version,protocol,setup_id,registration_record,created_at) VALUES(?,1,'opaque-v1',?,?,?)`)
      .bind(source.accountId, transaction.setup_id, registrationRecord, now),
    ctx.db.prepare('INSERT INTO password_credential_active(account_id,version) VALUES(?,1)').bind(source.accountId),
    ctx.db.prepare(`INSERT INTO password_credential_events(id,account_id,session_id,action,request_id,created_at) VALUES(?,?,?,'password.register',?,?)`)
      .bind(ctx.ids.next(), source.accountId, source.sessionId, ctx.requestId, now),
  ])
}
