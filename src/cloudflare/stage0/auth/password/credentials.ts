import type { Principal, RequestContext } from '../../contracts'
import { guardedBatch } from '../../db'
import { Stage0Error } from '../../errors'
import { assertIdentityLinkPrincipal, identityLinkGuard } from '../linking'

/** Internal persistence boundary for the first credential on an existing,
 * verified account. A future protocol adapter must validate its own registration
 * ceremony and bind setupId to server configuration before calling this; no HTTP
 * route currently invokes it. Replacement/recovery are deliberately unsupported. */
export async function registerFirstPasswordCredential(ctx: RequestContext, principal: Principal, setupId: string, registrationRecord: string): Promise<void> {
  if (principal.transport !== 'browser' || typeof setupId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(setupId)
    || typeof registrationRecord !== 'string' || !/^[A-Za-z0-9_-]{256}$/.test(registrationRecord)) throw new Stage0Error('invalid_input')
  const source = Object.freeze({ ...principal })
  await assertIdentityLinkPrincipal(ctx, source)
  const now = ctx.clock.now(), authority = identityLinkGuard(source, now)
  await guardedBatch(ctx, `${authority.sql} AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND disabled_at IS NULL AND email_verified_at IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM password_credential_records WHERE account_id=?) AND NOT EXISTS(SELECT 1 FROM password_credential_active WHERE account_id=?)`,
  [...authority.values, source.accountId, source.accountId, source.accountId], [
    ctx.db.prepare(`INSERT INTO password_credential_records(account_id,version,protocol,setup_id,registration_record,created_at) VALUES(?,1,'opaque-v1',?,?,?)`)
      .bind(source.accountId, setupId, registrationRecord, now),
    ctx.db.prepare('INSERT INTO password_credential_active(account_id,version) VALUES(?,1)').bind(source.accountId),
    ctx.db.prepare(`INSERT INTO password_credential_events(id,account_id,session_id,action,request_id,created_at) VALUES(?,?,?,'password.register',?,?)`)
      .bind(ctx.ids.next(), source.accountId, source.sessionId, ctx.requestId, now),
  ])
}
