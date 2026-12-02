import type { Principal, RequestContext } from '../contracts'
import { principalFromRow, type SessionRow, loadLiveSession } from '../auth/sessions'
import { randomSecret, secretDigest, secretPattern } from '../auth/secrets'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { squareAuthorizationUrl, squareExchangeCode, squareTokenStatus, squareRevokeMerchantAuthorization, type SquareConfig } from './square'
import { sealSquareToken } from './square-vault'

/** Injected by trusted server composition; never accept keys or endpoints from a client. */
export type SquareConnectionConfig = Readonly<{ provider:SquareConfig; keyVersion:string; keyMaterial:Uint8Array; fetcher?:typeof fetch }>
type Attempt = {state_digest:string;organization_id:string;actor_account_id:string;session_id:string;transport:Principal['transport'];environment:SquareConfig['environment'];created_at:number;expires_at:number;status:string}
const lifetime = 10 * 60_000
export async function squareConnectionStatus(ctx:RequestContext, principal:Principal, organizationId:string):Promise<{authorization:'not_authorized'|'authorized'|'revoking'|'attention_required'|'refreshing';authorizationId?:string}> {
  await loadLiveSession(ctx,principal)
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now())
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${owner}`).bind(...b.values).first()) throw new Stage0Error('not_found')
  const q=new Bindings(), policy=givingOwnerPredicate(q,principal,organizationId,ctx.clock.now()), org=q.add(organizationId)
  const row=await ctx.db.prepare(`SELECT c.state_digest,c.status,EXISTS(SELECT 1 FROM giving_square_refreshes r WHERE r.state_digest=c.state_digest AND r.status='unknown') AS attention,EXISTS(SELECT 1 FROM giving_square_refreshes r WHERE r.state_digest=c.state_digest AND r.status='claimed') AS refreshing FROM giving_square_connections c WHERE c.organization_id=${org} AND c.status!='revoked' AND (${policy})`).bind(...q.values).first<{state_digest:string;status:'active'|'revoking';attention:number;refreshing:number}>()
  return row?{authorization:row.status==='revoking'?'revoking':row.refreshing?'refreshing':row.attention?'attention_required':'authorized',authorizationId:row.state_digest}:{authorization:'not_authorized'}
}
function validate(config:SquareConnectionConfig) {
  if (!(config.keyMaterial instanceof Uint8Array) || config.keyMaterial.length !== 32 || !/^[A-Za-z0-9_-]{1,100}$/.test(config.keyVersion)) throw new Stage0Error('configuration')
  // Also checks fixed provider origins, redirect URI and credential shape before
  // writing an attempt; this state is never returned or stored.
  squareAuthorizationUrl(config.provider, 'validation-state-only-000000000000000000')
}

/** The state is a secret returned only to the initiating native client. It is
 * random and single use; the database stores only its one-way digest. */
export async function beginSquareConnection(ctx:RequestContext, principal:Principal, organizationId:string, config:SquareConnectionConfig):Promise<{url:string}> {
  validate(config)
  if (typeof organizationId !== 'string' || !organizationId.trim() || organizationId.length > 200 || /\p{Cc}/u.test(organizationId)) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const state=randomSecret(), digest=await secretDigest(state), now=ctx.clock.now()
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,now)
  const org=b.add(organizationId), actor=b.add(principal.accountId), time=b.add(now-lifetime)
  const policy=`(${owner}) AND NOT EXISTS(SELECT 1 FROM giving_square_connections WHERE organization_id=${org} AND status!='revoked') AND (SELECT count(*) FROM giving_square_attempts WHERE organization_id=${org} AND actor_account_id=${actor} AND created_at>=${time})<10`
  // Square revokes every token for this app and merchant. A callback started
  // before any revocation in the same environment must not attach a token
  // that may have been invalidated, even across organizations.
  await guardedBatch(ctx,policy,b.values,[ctx.db.prepare("INSERT INTO giving_square_attempts(state_digest,organization_id,actor_account_id,session_id,transport,environment,generation,created_at,expires_at,status) VALUES(?,?,?,?,?,?,(SELECT count(*) FROM giving_square_connections WHERE environment=? AND status='revoked'),?,?,?)").bind(digest,organizationId,principal.accountId,principal.sessionId,principal.transport,config.provider.environment,config.provider.environment,now,now+lifetime,'started')])
  return {url:squareAuthorizationUrl(config.provider,state)}
}

/** Claim before talking to Square, then escrow the encrypted response before
 * rechecking live authority. If final linking fails, the encrypted response is
 * retained for operator recovery; it is never exposed as a connection. A lost
 * provider response is an unknown outcome and requires a new authorization. */
export async function finishSquareConnection(ctx:RequestContext, state:string, code:string, config:SquareConnectionConfig):Promise<'connected'|'review_required'> {
  validate(config)
  if (typeof state !== 'string' || !secretPattern.test(state) || typeof code !== 'string' || !code || code.length>1024 || /\p{Cc}/u.test(code)) throw new Stage0Error('invalid_input')
  const digest=await secretDigest(state), now=ctx.clock.now()
  const attempt=await ctx.db.prepare('SELECT * FROM giving_square_attempts WHERE state_digest=?').bind(digest).first<Attempt>()
  if (!attempt || attempt.status !== 'started' || attempt.expires_at <= now || attempt.created_at > now || attempt.environment !== config.provider.environment) throw new Stage0Error('not_found')
  const session=await ctx.db.prepare('SELECT * FROM stage0_live_sessions WHERE id=? AND account_id=? AND transport=? AND expires_at>? AND created_at<=?').bind(attempt.session_id,attempt.actor_account_id,attempt.transport,now,now).first<SessionRow>()
  if (!session) throw new Stage0Error('not_found')
  const principal=principalFromRow(session)
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,attempt.organization_id,now), key=b.add(digest), deadline=b.add(now)
  await guardedBatch(ctx,`(${owner}) AND EXISTS(SELECT 1 FROM giving_square_attempts a WHERE a.state_digest=${key} AND a.status='started' AND a.expires_at>${deadline} AND a.generation=(SELECT count(*) FROM giving_square_connections c WHERE c.environment=a.environment AND c.status='revoked'))`,b.values,[ctx.db.prepare("UPDATE giving_square_attempts SET status='claimed' WHERE state_digest=? AND status='started'").bind(digest)])
  const token=await squareExchangeCode(config.provider,code,config.fetcher)
  if (Date.parse(token.expiresAt) <= ctx.clock.now()) throw new Stage0Error('configuration')
  const ciphertext=await sealSquareToken(token,config.keyMaterial,{organizationId:attempt.organization_id,merchantId:token.merchantId,environment:attempt.environment,keyVersion:config.keyVersion})
  const saved=await ctx.db.prepare("UPDATE giving_square_attempts SET status='exchanged',merchant_id=?,key_version=?,ciphertext=? WHERE state_digest=? AND status='claimed'").bind(token.merchantId,config.keyVersion,ciphertext,digest).run()
  if (saved.meta.changes !== 1) throw new Stage0Error('conflict')
  // Keep the credential in escrow if introspection fails or the granted scope
  // differs. A successful code exchange alone does not prove usable access.
  try { await squareTokenStatus(config.provider,token,config.fetcher) } catch { return 'review_required' }
  const c=new Bindings(), current=givingOwnerPredicate(c,principal,attempt.organization_id,ctx.clock.now()), id=c.add(digest), org=c.add(attempt.organization_id), merchant=c.add(token.merchantId), env=c.add(attempt.environment)
  const guard=`(${current}) AND EXISTS(SELECT 1 FROM giving_square_attempts a WHERE a.state_digest=${id} AND a.status='exchanged' AND a.generation=(SELECT count(*) FROM giving_square_connections c WHERE c.environment=a.environment AND c.status='revoked')) AND NOT EXISTS(SELECT 1 FROM giving_square_connections WHERE status!='revoked' AND (organization_id=${org} OR (merchant_id=${merchant} AND environment=${env})))`
  try {
    await guardedBatch(ctx,guard,c.values,[
      ctx.db.prepare('INSERT INTO giving_square_connections(organization_id,state_digest,merchant_id,environment,connected_at) VALUES(?,?,?,?,?)').bind(attempt.organization_id,digest,token.merchantId,attempt.environment,ctx.clock.now()),
      ctx.db.prepare("UPDATE giving_square_attempts SET status='linked' WHERE state_digest=? AND status='exchanged'").bind(digest),
    ])
    return 'connected'
  } catch (error) {
    if ((error instanceof Stage0Error && error.code==='conflict') || (error instanceof Error && error.message.includes('UNIQUE constraint failed'))) return 'review_required'
    throw error
  }
}

/** Explicit owner action. Square revokes every token for this app and merchant.
 * Claim the operation first; a lost response remains revoking, never falsely
 * reported as revoked and never retried automatically. */
export async function revokeSquareConnection(ctx:RequestContext, principal:Principal, organizationId:string, authorizationId:string, config:SquareConnectionConfig):Promise<'revoked'|'unknown'> {
  validate(config)
  if(typeof authorizationId!=='string' || !/^[a-f0-9]{64}$/.test(authorizationId))throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()), org=b.add(organizationId),expected=b.add(authorizationId)
  const row=await ctx.db.prepare(`SELECT c.state_digest,c.merchant_id,c.environment FROM giving_square_connections c WHERE c.organization_id=${org} AND c.state_digest=${expected} AND c.status='active' AND (${owner})`).bind(...b.values).first<{state_digest:string;merchant_id:string;environment:SquareConfig['environment']}>()
  if (!row) throw new Stage0Error('not_found')
  if (row.environment!==config.provider.environment) throw new Stage0Error('configuration')
  const c=new Bindings(), guard=givingOwnerPredicate(c,principal,organizationId,ctx.clock.now()), id=c.add(row.state_digest)
  await guardedBatch(ctx,`(${guard}) AND EXISTS(SELECT 1 FROM giving_square_connections WHERE state_digest=${id} AND status='active') AND NOT EXISTS(SELECT 1 FROM giving_square_refreshes WHERE state_digest=${id} AND status='claimed')`,c.values,[ctx.db.prepare("UPDATE giving_square_connections SET status='revoking',revoking_actor_id=?,revoking_at=? WHERE state_digest=? AND status='active'").bind(principal.accountId,ctx.clock.now(),row.state_digest)])
  try { await squareRevokeMerchantAuthorization(config.provider,row.merchant_id,config.fetcher) } catch { return 'unknown' }
  const saved=await ctx.db.prepare("UPDATE giving_square_connections SET status='revoked',revoked_at=? WHERE state_digest=? AND status='revoking'").bind(ctx.clock.now(),row.state_digest).run()
  if (saved.meta.changes!==1) throw new Stage0Error('conflict')
  return 'revoked'
}
