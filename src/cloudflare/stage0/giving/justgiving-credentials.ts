import type { Principal, RequestContext } from '../contracts'
import { loadLiveSession } from '../auth/sessions'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { justGivingRefreshToken, type JustGivingToken } from './justgiving'
import { openJustGivingToken, sealJustGivingToken } from './justgiving-vault'
import type { JustGivingConnectionConfig } from './justgiving-connection'

/** A connection uniquely owns its charity and authorizing user in its realm.
 * Refresh tokens are single-use, so one claimed version owns the exchange. */
export async function currentJustGivingCredential(ctx:RequestContext,principal:Principal,organizationId:string,config:JustGivingConnectionConfig):Promise<{userId:string;environmentId:string;stateDigest:string;token:JustGivingToken}> {
  await loadLiveSession(ctx,principal)
  const b=new Bindings(),owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()),org=b.add(organizationId)
  const row=await ctx.db.prepare(`SELECT c.state_digest,c.user_id,c.environment_id,c.realm,
    COALESCE((SELECT max(version) FROM giving_justgiving_token_versions WHERE state_digest=c.state_digest),0) AS version,
    COALESCE((SELECT created_at FROM giving_justgiving_token_versions WHERE state_digest=c.state_digest ORDER BY version DESC LIMIT 1),c.authorized_at) AS issued_at,
    COALESCE((SELECT key_version FROM giving_justgiving_token_versions WHERE state_digest=c.state_digest ORDER BY version DESC LIMIT 1),a.key_version) AS key_version,
    COALESCE((SELECT ciphertext FROM giving_justgiving_token_versions WHERE state_digest=c.state_digest ORDER BY version DESC LIMIT 1),a.ciphertext) AS ciphertext
    FROM giving_justgiving_connections c JOIN giving_justgiving_attempts a ON a.state_digest=c.state_digest WHERE c.organization_id=${org} AND NOT EXISTS(SELECT 1 FROM giving_justgiving_retirements r WHERE r.state_digest=c.state_digest) AND (${owner})`).bind(...b.values).first<{state_digest:string;user_id:string;environment_id:string;realm:'staging'|'production';version:number;issued_at:number;key_version:string;ciphertext:string}>()
  if(!row)throw new Stage0Error('not_found')
  if(row.realm!==config.provider.realm || row.key_version!==config.keyVersion)throw new Stage0Error('configuration')
  if(await ctx.db.prepare("SELECT 1 FROM giving_justgiving_refreshes WHERE state_digest=? AND status IN ('claimed','unknown')").bind(row.state_digest).first())throw new Stage0Error('conflict')
  const context={organizationId,userId:row.user_id,environmentId:row.environment_id,realm:row.realm,keyVersion:row.key_version}
  let token=await openJustGivingToken(row.ciphertext,config.keyMaterial,context)
  const elapsed=ctx.clock.now()-row.issued_at
  if(elapsed<0)throw new Stage0Error('configuration')
  const lifetime=token.expiresIn*1000,margin=Math.min(600_000,Math.floor(lifetime/10))
  if(elapsed>=lifetime-margin){
    const c=new Bindings(),policy=givingOwnerPredicate(c,principal,organizationId,ctx.clock.now()),id=c.add(row.state_digest),version=c.add(row.version)
    const guard=`(${policy}) AND EXISTS(SELECT 1 FROM giving_justgiving_connections WHERE state_digest=${id}) AND NOT EXISTS(SELECT 1 FROM giving_justgiving_retirements WHERE state_digest=${id}) AND COALESCE((SELECT max(version) FROM giving_justgiving_token_versions WHERE state_digest=${id}),0)=${version} AND NOT EXISTS(SELECT 1 FROM giving_justgiving_refreshes WHERE state_digest=${id} AND status IN ('claimed','unknown'))`
    await guardedBatch(ctx,guard,c.values,[ctx.db.prepare("INSERT INTO giving_justgiving_refreshes(state_digest,base_version,status,actor_account_id,session_id,started_at) VALUES(?,?,'claimed',?,?,?)").bind(row.state_digest,row.version,principal.accountId,principal.sessionId,ctx.clock.now())])
    let refreshed:JustGivingToken
    try {refreshed=await justGivingRefreshToken(config.provider,token.refreshToken,row.user_id,row.environment_id,config.fetcher)}
    catch {await ctx.db.prepare("UPDATE giving_justgiving_refreshes SET status='unknown',finished_at=? WHERE state_digest=? AND base_version=? AND status='claimed'").bind(ctx.clock.now(),row.state_digest,row.version).run();throw new Stage0Error('conflict')}
    const ciphertext=await sealJustGivingToken(refreshed,config.keyMaterial,context)
    await ctx.db.batch([ctx.db.prepare('INSERT INTO giving_justgiving_token_versions(state_digest,version,key_version,ciphertext,created_at) VALUES(?,?,?,?,?)').bind(row.state_digest,row.version+1,row.key_version,ciphertext,ctx.clock.now()),ctx.db.prepare("UPDATE giving_justgiving_refreshes SET status='completed',finished_at=? WHERE state_digest=? AND base_version=? AND status='claimed'").bind(ctx.clock.now(),row.state_digest,row.version)])
    token=refreshed
  }
  const d=new Bindings(),current=givingOwnerPredicate(d,principal,organizationId,ctx.clock.now()),id=d.add(row.state_digest)
  if(!await ctx.db.prepare(`SELECT 1 FROM giving_justgiving_connections WHERE state_digest=${id} AND NOT EXISTS(SELECT 1 FROM giving_justgiving_retirements WHERE state_digest=${id}) AND (${current})`).bind(...d.values).first())throw new Stage0Error('not_found')
  return {userId:row.user_id,environmentId:row.environment_id,stateDigest:row.state_digest,token}
}
