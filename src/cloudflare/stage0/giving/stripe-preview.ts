import type { Principal, RequestContext } from '../contracts'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { currentStripeCredential } from './stripe-credentials'
import { reconcileStripeWindow } from './stripe-reconcile'
import type { StripeConnectionConfig } from './stripe-connection'

/** A bounded owner-only review; payments do not automatically become gifts. */
export async function collectStripeTransactions(ctx:RequestContext,principal:Principal,organizationId:string,config:StripeConnectionConfig) {
  const {accountId,stateDigest,token}=await currentStripeCredential(ctx,principal,organizationId,config)
  const until=Math.floor(ctx.clock.now()/1000),from=until-90*86_400
  const snapshot=await reconcileStripeWindow(config.provider,token.accessToken,{createdGte:from,createdLt:until,maxPages:20},config.fetcher)
  const b=new Bindings(),owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()),org=b.add(organizationId),account=b.add(accountId),mode=b.add(token.livemode?1:0),digest=b.add(stateDigest)
  if(!await ctx.db.prepare(`SELECT 1 FROM giving_stripe_connections c WHERE c.organization_id=${org} AND c.account_id=${account} AND c.livemode=${mode} AND c.state_digest=${digest} AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements r WHERE r.state_digest=c.state_digest) AND (${owner})`).bind(...b.values).first())throw new Stage0Error('not_found')
  return {connectionState:stateDigest,accountId,livemode:token.livemode,createdGte:from,createdLt:until,unlinkedRefundCount:snapshot.unlinkedRefunds.length,unlinkedDisputeCount:snapshot.unlinkedDisputes.length,
    payments:snapshot.candidates.map(({charge,netAmount,refundConsistency,disputeCount,hasUnsettledRefund,donorMatch})=>({id:charge.id,status:charge.status,paid:charge.paid,amount:charge.captured,currency:charge.currency,created:charge.created,netAmount,refundConsistency,disputeCount,hasUnsettledRefund,donorMatch}))}
}

export async function previewStripeTransactions(ctx:RequestContext,principal:Principal,organizationId:string,config:StripeConnectionConfig) {
  const {connectionState,accountId,livemode,...snapshot}=await collectStripeTransactions(ctx,principal,organizationId,config)
  const b=new Bindings(),policy=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()),org=b.add(organizationId),account=b.add(accountId),mode=b.add(livemode?1:0)
  const rows=await ctx.db.prepare(`SELECT link_id,charge_id,record_id,net_amount_cents FROM giving_stripe_links WHERE organization_id=${org} AND account_id=${account} AND livemode=${mode} AND unlinked_at IS NULL AND (${policy})`).bind(...b.values).all<{link_id:string;charge_id:string;record_id:string;net_amount_cents:number}>()
  const c=new Bindings(),owner=givingOwnerPredicate(c,principal,organizationId,ctx.clock.now()),id=c.add(connectionState)
  if(!await ctx.db.prepare(`SELECT 1 FROM giving_stripe_connections WHERE state_digest=${id} AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements WHERE state_digest=${id}) AND (${owner})`).bind(...c.values).first())throw new Stage0Error('not_found')
  const links=new Map(rows.results.map(link=>[link.charge_id,link]))
  return {...snapshot,payments:snapshot.payments.map(payment=>{const link=links.get(payment.id);return {...payment,match:!link?null:{linkId:link.link_id,recordId:link.record_id,needsReview:payment.netAmount===null || payment.netAmount!==link.net_amount_cents}}})}
}
