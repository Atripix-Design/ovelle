import type { Principal, RequestContext } from '../contracts'
import { principalFromRow, type SessionRow, loadLiveSession } from '../auth/sessions'
import { randomSecret, secretDigest, secretPattern } from '../auth/secrets'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate, givingRefreshStaleMs } from './policy'
import { stripeAuthorizationUrl, stripeExchangeCode, type StripeConfig } from './stripe'
import { sealStripeToken } from './stripe-vault'

export type StripeConnectionConfig=Readonly<{provider:StripeConfig;installLink:string;keyVersion:string;keyMaterial:Uint8Array;fetcher?:typeof fetch}>
type Attempt={state_digest:string;organization_id:string;actor_account_id:string;session_id:string;transport:Principal['transport'];livemode:number;created_at:number;expires_at:number;status:string}
const lifetime=10*60_000
export async function stripeConnectionStatus(ctx:RequestContext,principal:Principal,organizationId:string):Promise<{authorization:'not_authorized'|'authorization_saved'|'refreshing'|'attention_required';authorizationId?:string}> {
  await loadLiveSession(ctx,principal)
  const b=new Bindings(),owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now())
  if(!await ctx.db.prepare(`SELECT 1 WHERE ${owner}`).bind(...b.values).first())throw new Stage0Error('not_found')
  const q=new Bindings(),policy=givingOwnerPredicate(q,principal,organizationId,ctx.clock.now()),org=q.add(organizationId),cutoff=q.add(ctx.clock.now()-givingRefreshStaleMs)
  const row=await ctx.db.prepare(`SELECT c.state_digest, EXISTS(SELECT 1 FROM giving_stripe_refreshes r WHERE r.state_digest=c.state_digest AND r.status='claimed' AND r.started_at>${cutoff}) AS refreshing, EXISTS(SELECT 1 FROM giving_stripe_refreshes r WHERE r.state_digest=c.state_digest AND (r.status='unknown' OR (r.status='claimed' AND r.started_at<=${cutoff}))) AS attention FROM giving_stripe_connections c WHERE c.organization_id=${org} AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements x WHERE x.state_digest=c.state_digest) AND (${policy})`).bind(...q.values).first<{state_digest:string;refreshing:number;attention:number}>()
  return row?{authorization:row.refreshing?'refreshing':row.attention?'attention_required':'authorization_saved',authorizationId:row.state_digest}:{authorization:'not_authorized'}
}
function validate(config:StripeConnectionConfig) {
  if (!(config.keyMaterial instanceof Uint8Array) || config.keyMaterial.length!==32 || !/^[A-Za-z0-9_-]{1,100}$/.test(config.keyVersion))throw new Stage0Error('configuration')
  stripeAuthorizationUrl(config.provider,config.installLink,'A'.repeat(43))
}
export async function beginStripeConnection(ctx:RequestContext,principal:Principal,organizationId:string,config:StripeConnectionConfig):Promise<{url:string}> {
  validate(config)
  if(typeof organizationId!=='string' || !organizationId.trim() || organizationId.length>200 || /\p{Cc}/u.test(organizationId))throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const state=randomSecret(),digest=await secretDigest(state),now=ctx.clock.now()
  const b=new Bindings(),owner=givingOwnerPredicate(b,principal,organizationId,now),org=b.add(organizationId),actor=b.add(principal.accountId),time=b.add(now-lifetime)
  const guard=`(${owner}) AND NOT EXISTS(SELECT 1 FROM giving_stripe_connections c WHERE c.organization_id=${org} AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements r WHERE r.state_digest=c.state_digest)) AND (SELECT count(*) FROM giving_stripe_attempts WHERE organization_id=${org} AND actor_account_id=${actor} AND created_at>=${time})<10`
  await guardedBatch(ctx,guard,b.values,[ctx.db.prepare("INSERT INTO giving_stripe_attempts(state_digest,organization_id,actor_account_id,session_id,transport,livemode,generation,created_at,expires_at,status) VALUES(?,?,?,?,?,?,(SELECT count(*) FROM giving_stripe_retirements r JOIN giving_stripe_connections c ON c.state_digest=r.state_digest WHERE c.organization_id=?),?,?,'started')").bind(digest,organizationId,principal.accountId,principal.sessionId,principal.transport,config.provider.livemode?1:0,organizationId,now,now+lifetime)])
  return {url:stripeAuthorizationUrl(config.provider,config.installLink,state)}
}

/** Save the encrypted response before rechecking owner authority. Successful
 * exchange records only an authorization; permissions and data are unverified. */
export async function finishStripeConnection(ctx:RequestContext,state:string,code:string,config:StripeConnectionConfig):Promise<'authorization_saved'|'review_required'> {
  validate(config)
  if(typeof state!=='string' || !secretPattern.test(state) || typeof code!=='string' || !code || code.length>2048 || /\p{Cc}/u.test(code))throw new Stage0Error('invalid_input')
  const digest=await secretDigest(state),now=ctx.clock.now(),attempt=await ctx.db.prepare('SELECT * FROM giving_stripe_attempts WHERE state_digest=?').bind(digest).first<Attempt>()
  if(!attempt || attempt.status!=='started' || attempt.expires_at<=now || attempt.created_at>now || attempt.livemode!==(config.provider.livemode?1:0))throw new Stage0Error('not_found')
  const session=await ctx.db.prepare('SELECT * FROM stage0_live_sessions WHERE id=? AND account_id=? AND transport=? AND expires_at>? AND created_at<=?').bind(attempt.session_id,attempt.actor_account_id,attempt.transport,now,now).first<SessionRow>()
  if(!session)throw new Stage0Error('not_found')
  const principal=principalFromRow(session),b=new Bindings(),owner=givingOwnerPredicate(b,principal,attempt.organization_id,now),id=b.add(digest),deadline=b.add(now)
  await guardedBatch(ctx,`(${owner}) AND EXISTS(SELECT 1 FROM giving_stripe_attempts a WHERE a.state_digest=${id} AND a.status='started' AND a.expires_at>${deadline} AND a.generation=(SELECT count(*) FROM giving_stripe_retirements r JOIN giving_stripe_connections c ON c.state_digest=r.state_digest WHERE c.organization_id=a.organization_id))`,b.values,[ctx.db.prepare("UPDATE giving_stripe_attempts SET status='claimed' WHERE state_digest=? AND status='started'").bind(digest)])
  const token=await stripeExchangeCode(config.provider,code,config.fetcher)
  const ciphertext=await sealStripeToken(token,config.keyMaterial,{organizationId:attempt.organization_id,accountId:token.accountId,livemode:token.livemode,keyVersion:config.keyVersion})
  const saved=await ctx.db.prepare("UPDATE giving_stripe_attempts SET status='exchanged',account_id=?,key_version=?,ciphertext=? WHERE state_digest=? AND status='claimed'").bind(token.accountId,config.keyVersion,ciphertext,digest).run()
  if(saved.meta.changes!==1)throw new Stage0Error('conflict')
  const c=new Bindings(),current=givingOwnerPredicate(c,principal,attempt.organization_id,ctx.clock.now()),key=c.add(digest),org=c.add(attempt.organization_id),account=c.add(token.accountId),mode=c.add(attempt.livemode)
  const guard=`(${current}) AND EXISTS(SELECT 1 FROM giving_stripe_attempts a WHERE a.state_digest=${key} AND a.status='exchanged' AND a.generation=(SELECT count(*) FROM giving_stripe_retirements r JOIN giving_stripe_connections c ON c.state_digest=r.state_digest WHERE c.organization_id=a.organization_id)) AND NOT EXISTS(SELECT 1 FROM giving_stripe_connections c WHERE (c.organization_id=${org} OR (c.account_id=${account} AND c.livemode=${mode})) AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements r WHERE r.state_digest=c.state_digest))`
  try {
    await guardedBatch(ctx,guard,c.values,[ctx.db.prepare('INSERT INTO giving_stripe_connections(organization_id,state_digest,account_id,livemode,authorized_at) VALUES(?,?,?,?,?)').bind(attempt.organization_id,digest,token.accountId,attempt.livemode,ctx.clock.now()),ctx.db.prepare("UPDATE giving_stripe_attempts SET status='linked' WHERE state_digest=? AND status='exchanged'").bind(digest)])
    return 'authorization_saved'
  } catch(error) {
    if((error instanceof Stage0Error && error.code==='conflict') || (error instanceof Error && error.message.includes('UNIQUE constraint failed')))return 'review_required'
    throw error
  }
}

/** Retiring is a local stop, not a provider revocation. The owner must first
 * remove the app in Stripe; in-flight refreshes must finish before retirement. */
export async function retireStripeConnection(ctx:RequestContext,principal:Principal,organizationId:string,authorizationId:string):Promise<void> {
  if(typeof authorizationId!=='string' || !/^[a-f0-9]{64}$/.test(authorizationId))throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const b=new Bindings(),owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()),org=b.add(organizationId),expected=b.add(authorizationId)
  const row=await ctx.db.prepare(`SELECT c.state_digest FROM giving_stripe_connections c WHERE c.organization_id=${org} AND c.state_digest=${expected} AND (${owner}) AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements r WHERE r.state_digest=c.state_digest)`).bind(...b.values).first<{state_digest:string}>()
  if(!row)throw new Stage0Error('not_found')
  const now=ctx.clock.now(),c=new Bindings(),policy=givingOwnerPredicate(c,principal,organizationId,now),id=c.add(row.state_digest),cutoff=c.add(now-givingRefreshStaleMs)
  const guard=`(${policy}) AND EXISTS(SELECT 1 FROM giving_stripe_connections WHERE state_digest=${id}) AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements WHERE state_digest=${id}) AND NOT EXISTS(SELECT 1 FROM giving_stripe_refreshes WHERE state_digest=${id} AND status='claimed' AND started_at>${cutoff})`
  await guardedBatch(ctx,guard,c.values,[
    ctx.db.prepare("UPDATE giving_stripe_refreshes SET status='unknown',finished_at=? WHERE state_digest=? AND status='claimed' AND started_at<=?").bind(now,row.state_digest,now-givingRefreshStaleMs),
    ctx.db.prepare('INSERT INTO giving_stripe_retirements(state_digest,actor_account_id,session_id,retired_at) VALUES(?,?,?,?)').bind(row.state_digest,principal.accountId,principal.sessionId,now),
  ])
}
