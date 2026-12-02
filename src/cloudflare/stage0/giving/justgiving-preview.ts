import type { Principal, RequestContext } from '../contracts'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { currentJustGivingCredential } from './justgiving-credentials'
import { justGivingDonationReport } from './justgiving'
import type { JustGivingConnectionConfig } from './justgiving-connection'

/** The returned report is an owner-only preview, not imported giving. */
export async function previewJustGivingDonations(ctx:RequestContext,principal:Principal,organizationId:string,config:JustGivingConnectionConfig) {
  const {stateDigest,token}=await currentJustGivingCredential(ctx,principal,organizationId,config)
  const end=ctx.clock.now(),start=end-30*86_400_000
  const donations=await justGivingDonationReport(config.provider,token.accessToken,{start,end,now:end},config.fetcher)
  const b=new Bindings(),owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()),id=b.add(stateDigest),org=b.add(organizationId)
  if(!await ctx.db.prepare(`SELECT 1 FROM giving_justgiving_connections WHERE state_digest=${id} AND organization_id=${org} AND NOT EXISTS(SELECT 1 FROM giving_justgiving_retirements WHERE state_digest=${id}) AND (${owner})`).bind(...b.values).first())throw new Stage0Error('not_found')
  return {start,end,donations}
}
