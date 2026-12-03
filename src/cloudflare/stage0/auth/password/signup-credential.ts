import type { RequestContext } from '../../contracts'
import { auditStatement, guardedBatch } from '../../db'
import { Stage0Error } from '../../errors'
import { secretDigest, secretPattern } from '../secrets'
import { normalizedUsername } from '../contact'
import { absoluteSessionLifetimeMs, prepareSessionIssuance, type IssuedSession, type SessionRow } from '../sessions'
import { type OpaqueServer, type OpaqueSetup, validOpaqueValue, validateOpaqueSetup } from './proof'
import { openPasswordTicket, sealPasswordTicket } from './tickets'

export interface SignupOpaqueServer extends OpaqueServer {
  createRegistrationResponse(input: { serverSetup: string; userIdentifier: string; registrationRequest: string }): { registrationResponse: string }
}
type Signup = { account_id: string; email: string; display_name: string; verified_at: number; expires_at: number }
type Claims = { tokenDigest: string; bindingDigest: string; account: string; recordDigest: string; setupId: string; setupDigest: string; expires: number; state: string }
type Browser = { token: string; binding: string }

async function loadVerifiedSignup(ctx: RequestContext, input: Browser): Promise<{ row: Signup; tokenDigest: string; bindingDigest: string }> {
  if (![input.token, input.binding].every(value => typeof value === 'string' && secretPattern.test(value))) throw new Stage0Error('invalid_input')
  const tokenDigest = await secretDigest(input.token), bindingDigest = await secretDigest(input.binding), now = ctx.clock.now()
  const row = await ctx.db.prepare(`SELECT account_id,email,display_name,verified_at,expires_at FROM password_signup_transactions
    WHERE token_digest=? AND binding_digest=? AND verified_at IS NOT NULL AND consumed_at IS NULL AND created_at<=? AND expires_at>?`)
    .bind(tokenDigest, bindingDigest, now, now).first<Signup>()
  if (!row) throw new Stage0Error('unauthenticated')
  return { row, tokenDigest, bindingDigest }
}

/** Internal ceremony; trusted HTTP composition must enforce browser CSRF,
 * Turnstile, Origin, and admission/rate limits before exposing these calls. */
export async function startSignupCredential(ctx: RequestContext, input: Browser & { request: string }, setup: OpaqueSetup, server: SignupOpaqueServer): Promise<{ response: string }> {
  input = Object.freeze({ ...input }); setup = Object.freeze({ ...setup })
  validateOpaqueSetup(setup)
  if (!validOpaqueValue(input.request, 43)) throw new Stage0Error('invalid_input')
  const { row } = await loadVerifiedSignup(ctx, input)
  let response: string
  try { response = server.createRegistrationResponse({ serverSetup: setup.secret, userIdentifier: row.account_id, registrationRequest: input.request }).registrationResponse }
  catch { throw new Stage0Error('unauthenticated') }
  if (!validOpaqueValue(response, 86)) throw new Stage0Error('unauthenticated')
  return { response }
}

export async function proveSignupCredential(ctx: RequestContext, input: Browser & { record: string; request: string }, setup: OpaqueSetup, ticketKey: Uint8Array, server: OpaqueServer): Promise<{ response: string; ticket: string }> {
  input = Object.freeze({ ...input }); setup = Object.freeze({ ...setup })
  validateOpaqueSetup(setup)
  if (!validOpaqueValue(input.record, 256) || !validOpaqueValue(input.request, 128)) throw new Stage0Error('invalid_input')
  const { row, tokenDigest, bindingDigest } = await loadVerifiedSignup(ctx, input)
  let result: ReturnType<OpaqueServer['startLogin']>
  try { result = server.startLogin({ serverSetup: setup.secret, userIdentifier: row.account_id, registrationRecord: input.record, startLoginRequest: input.request }) }
  catch { throw new Stage0Error('unauthenticated') }
  if (!validOpaqueValue(result?.serverLoginState, 171) || !validOpaqueValue(result?.loginResponse, 427)) throw new Stage0Error('unauthenticated')
  if (ctx.clock.now() >= row.expires_at) throw new Stage0Error('unauthenticated')
  const claims: Claims = { tokenDigest, bindingDigest, account: row.account_id, recordDigest: await secretDigest(input.record), setupId: setup.id,
    setupDigest: await secretDigest(setup.secret), expires: row.expires_at, state: result.serverLoginState }
  return { response: result.loginResponse, ticket: await sealPasswordTicket(claims, ticketKey, 'signup') }
}

/** Email proof, proposed password proof, account creation, credential and first
 * session are joined in one guarded D1 batch. No public route invokes this. */
export async function finishPasswordSignup(ctx: RequestContext, input: Browser & { record: string; ticket: string; request: string; username?:string }, setup: OpaqueSetup,
  ticketKey: Uint8Array, server: OpaqueServer): Promise<IssuedSession> {
  input = Object.freeze({ ...input }); setup = Object.freeze({ ...setup })
  const username=input.username===undefined?undefined:normalizedUsername(input.username)
  validateOpaqueSetup(setup)
  if (!validOpaqueValue(input.record, 256) || !validOpaqueValue(input.request, 86)) throw new Stage0Error('invalid_input')
  const { row, tokenDigest, bindingDigest } = await loadVerifiedSignup(ctx, input)
  const claims = await openPasswordTicket(input.ticket, ticketKey, 'signup') as Claims
  if (!claims || claims.tokenDigest !== tokenDigest || claims.bindingDigest !== bindingDigest || claims.account !== row.account_id
    || claims.recordDigest !== await secretDigest(input.record) || claims.setupId !== setup.id || claims.setupDigest !== await secretDigest(setup.secret)
    || claims.expires !== row.expires_at || !validOpaqueValue(claims.state, 171)) throw new Stage0Error('unauthenticated')
  try { if (!validOpaqueValue(server.finishLogin({ serverLoginState: claims.state, finishLoginRequest: input.request })?.sessionKey, 86)) throw new Error() }
  catch { throw new Stage0Error('unauthenticated') }
  const now = ctx.clock.now()
  if (now < row.verified_at || now >= row.expires_at) throw new Stage0Error('unauthenticated')
  const session: SessionRow = { id: ctx.ids.next(), account_id: row.account_id, transport: 'browser', method: 'password', assurance: 'authenticated',
    account_security_version: 1, external_identity_id: null, external_identity_version: null, connection_id: null, connection_version: null,
    created_at: now, authenticated_at: now, passkey_verified_at: null, expires_at: now + absoluteSessionLifetimeMs }
  const prepared = await prepareSessionIssuance(ctx, session), commitAt = ctx.clock.now()
  if (commitAt < now || commitAt >= row.expires_at) throw new Stage0Error('unauthenticated')
  await guardedBatch(ctx, `EXISTS(SELECT 1 FROM password_signup_transactions WHERE token_digest=? AND binding_digest=? AND account_id=? AND email=?
    AND verified_at=? AND consumed_at IS NULL AND created_at<=? AND expires_at>?) AND NOT EXISTS(SELECT 1 FROM accounts WHERE email=? OR id=?)`,
  [tokenDigest, bindingDigest, row.account_id, row.email, row.verified_at, commitAt, commitAt, row.email, row.account_id], [
    ctx.db.prepare('UPDATE password_signup_transactions SET consumed_at=? WHERE token_digest=?').bind(commitAt, tokenDigest),
    ctx.db.prepare('INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES(?,?,?,?,?)').bind(row.account_id, row.email, row.display_name, row.verified_at, commitAt),
    ...(username===undefined?[]:[ctx.db.prepare('INSERT INTO account_usernames(account_id,username,created_at) VALUES(?,?,?)').bind(row.account_id,username,commitAt)]),
    ctx.db.prepare("INSERT INTO password_credential_records(account_id,version,protocol,setup_id,registration_record,created_at) VALUES(?,1,'opaque-v1',?,?,?)").bind(row.account_id, setup.id, input.record, commitAt),
    ctx.db.prepare('INSERT INTO password_credential_active(account_id,version) VALUES(?,1)').bind(row.account_id),
    prepared.insert,
    ctx.db.prepare("INSERT INTO password_credential_events(id,account_id,session_id,action,request_id,created_at) VALUES(?,?,?,'password.register',?,?)").bind(ctx.ids.next(), row.account_id, session.id, ctx.requestId, commitAt),
    auditStatement(ctx, 'account.create', row.account_id, prepared.issued.principal),
    auditStatement(ctx, 'session.issue', session.id, prepared.issued.principal),
  ])
  return prepared.issued
}
