import type { Principal, RequestContext } from '../contracts'
import { loadLiveSession } from '../auth/sessions'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { squareRefreshToken, squareTokenStatus, type SquareEnvironment, type SquareToken } from './square'
import { openSquareToken, sealSquareToken } from './square-vault'
import type { SquareConnectionConfig } from './square-connection'

/** Resolve an owner-authorized credential and serialize any needed refresh.
 * Claimed/unknown refreshes fail closed: the provider may have processed a
 * request whose response was lost, so a second exchange is not automatic. */
export async function currentSquareCredential(ctx:RequestContext,principal:Principal,organizationId:string,config:SquareConnectionConfig):Promise<{stateDigest:string;merchantId:string;environment:SquareEnvironment;token:SquareToken}> {
  await loadLiveSession(ctx,principal)
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()), org=b.add(organizationId)
  const row=await ctx.db.prepare(`SELECT c.state_digest,c.merchant_id,c.environment,
    COALESCE((SELECT max(version) FROM giving_square_token_versions WHERE state_digest=c.state_digest),0) AS version,
    COALESCE((SELECT created_at FROM giving_square_token_versions WHERE state_digest=c.state_digest ORDER BY version DESC LIMIT 1),c.connected_at) AS issued_at,
    COALESCE((SELECT key_version FROM giving_square_token_versions WHERE state_digest=c.state_digest ORDER BY version DESC LIMIT 1),a.key_version) AS key_version,
    COALESCE((SELECT ciphertext FROM giving_square_token_versions WHERE state_digest=c.state_digest ORDER BY version DESC LIMIT 1),a.ciphertext) AS ciphertext
    FROM giving_square_connections c JOIN giving_square_attempts a ON a.state_digest=c.state_digest
    WHERE c.organization_id=${org} AND c.status='active' AND (${owner})`).bind(...b.values).first<{state_digest:string;merchant_id:string;environment:SquareEnvironment;version:number;issued_at:number;key_version:string;ciphertext:string}>()
  if (!row) throw new Stage0Error('not_found')
  if (row.environment!==config.provider.environment || row.key_version!==config.keyVersion) throw new Stage0Error('configuration')
  if (await ctx.db.prepare("SELECT 1 FROM giving_square_refreshes WHERE state_digest=? AND status IN ('claimed','unknown')").bind(row.state_digest).first()) throw new Stage0Error('conflict')
  const context={organizationId,merchantId:row.merchant_id,environment:row.environment,keyVersion:row.key_version}
  let token=await openSquareToken(row.ciphertext,config.keyMaterial,context)
  if (ctx.clock.now()-row.issued_at >= 7*86_400_000 || Date.parse(token.expiresAt)-ctx.clock.now() <= 48*60*60_000) {
    const c=new Bindings(), policy=givingOwnerPredicate(c,principal,organizationId,ctx.clock.now()), id=c.add(row.state_digest), version=c.add(row.version)
    const guard=`(${policy}) AND EXISTS(SELECT 1 FROM giving_square_connections WHERE state_digest=${id} AND status='active') AND COALESCE((SELECT max(version) FROM giving_square_token_versions WHERE state_digest=${id}),0)=${version} AND NOT EXISTS(SELECT 1 FROM giving_square_refreshes WHERE state_digest=${id} AND status IN ('claimed','unknown'))`
    await guardedBatch(ctx,guard,c.values,[ctx.db.prepare("INSERT INTO giving_square_refreshes(state_digest,base_version,status,actor_account_id,session_id,started_at) VALUES(?,?,'claimed',?,?,?)").bind(row.state_digest,row.version,principal.accountId,principal.sessionId,ctx.clock.now())])
    let refreshed:SquareToken
    try { refreshed=await squareRefreshToken(config.provider,token.refreshToken,row.merchant_id,config.fetcher) }
    catch {
      await ctx.db.prepare("UPDATE giving_square_refreshes SET status='unknown',finished_at=? WHERE state_digest=? AND base_version=? AND status='claimed'").bind(ctx.clock.now(),row.state_digest,row.version).run()
      throw new Stage0Error('conflict')
    }
    const ciphertext=await sealSquareToken(refreshed,config.keyMaterial,context)
    let verified=false
    try { await squareTokenStatus(config.provider,refreshed,config.fetcher); verified=Date.parse(refreshed.expiresAt)>ctx.clock.now() } catch { /* Retain encrypted material for recovery. */ }
    await ctx.db.batch([
      ctx.db.prepare('INSERT INTO giving_square_token_versions(state_digest,version,key_version,ciphertext,created_at) VALUES(?,?,?,?,?)').bind(row.state_digest,row.version+1,row.key_version,ciphertext,ctx.clock.now()),
      ctx.db.prepare("UPDATE giving_square_refreshes SET status=?,finished_at=? WHERE state_digest=? AND base_version=? AND status='claimed'").bind(verified?'completed':'unknown',ctx.clock.now(),row.state_digest,row.version),
    ])
    if (!verified) throw new Stage0Error('conflict')
    token=refreshed
  }
  const d=new Bindings(), current=givingOwnerPredicate(d,principal,organizationId,ctx.clock.now()), id=d.add(row.state_digest)
  if (!await ctx.db.prepare(`SELECT 1 FROM giving_square_connections WHERE state_digest=${id} AND status='active' AND (${current})`).bind(...d.values).first()) throw new Stage0Error('not_found')
  return {stateDigest:row.state_digest,merchantId:row.merchant_id,environment:row.environment,token}
}
