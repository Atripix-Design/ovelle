import type { Principal, RequestContext } from '../contracts'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { squareTokenStatus } from './square'
import { currentSquareCredential } from './square-credentials'
import { reconcileSquareWindow } from './square-reconcile'
import type { SquareConnectionConfig } from './square-connection'

/** Read a bounded provider snapshot for review. No payment becomes a donation
 * here; users must classify it explicitly after checking amount and donor. */
export async function collectSquareTransactions(ctx:RequestContext, principal:Principal, organizationId:string, config:SquareConnectionConfig) {
  const credential=await currentSquareCredential(ctx,principal,organizationId,config), token=credential.token
  const now=ctx.clock.now()
  if (Date.parse(token.expiresAt)<=now) throw new Stage0Error('conflict')
  await squareTokenStatus(config.provider,token,config.fetcher)
  const endTime=new Date(now).toISOString(), beginTime=new Date(now-90*86_400_000).toISOString()
  const snapshot=await reconcileSquareWindow(config.provider,token.accessToken,{beginTime,endTime,maxPages:20},config.fetcher)
  // A request may outlive a session or revocation; recheck both before returning
  // financial data that was read under the old authority.
  const q=new Bindings(), current=givingOwnerPredicate(q,principal,organizationId,ctx.clock.now()), id=q.add(credential.stateDigest)
  if (!await ctx.db.prepare(`SELECT 1 FROM giving_square_connections WHERE state_digest=${id} AND status='active' AND (${current})`).bind(...q.values).first()) throw new Stage0Error('not_found')
  return {connectionState:credential.stateDigest,merchantId:credential.merchantId,environment:credential.environment,beginTime,endTime,locations:snapshot.locations,eventualConsistency:true as const,unlinkedRefundCount:snapshot.unlinkedRefunds.length,
    payments:snapshot.candidates.map(({payment,netAmount,refundConsistency,donorMatch})=>({id:payment.id,status:payment.status,amount:payment.amount,currency:payment.currency,createdAt:payment.createdAt,updatedAt:payment.updatedAt,netAmount,refundConsistency,donorMatch}))}
}
export async function previewSquareTransactions(ctx:RequestContext, principal:Principal, organizationId:string, config:SquareConnectionConfig) {
  const {connectionState: _connectionState,merchantId: _merchantId,environment: _environment,...snapshot}=await collectSquareTransactions(ctx,principal,organizationId,config)
  const b=new Bindings(), policy=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()), org=b.add(organizationId), merchant=b.add(_merchantId), environment=b.add(_environment)
  const rows=await ctx.db.prepare(`SELECT link_id,payment_id,record_id,payment_updated_at,net_amount_cents FROM giving_square_links WHERE organization_id=${org} AND merchant_id=${merchant} AND environment=${environment} AND unlinked_at IS NULL AND (${policy})`).bind(...b.values).all<{link_id:string;payment_id:string;record_id:string;payment_updated_at:string;net_amount_cents:number}>()
  const check=new Bindings(), current=givingOwnerPredicate(check,principal,organizationId,ctx.clock.now()), state=check.add(_connectionState)
  if (!await ctx.db.prepare(`SELECT 1 FROM giving_square_connections WHERE state_digest=${state} AND status='active' AND (${current})`).bind(...check.values).first()) throw new Stage0Error('not_found')
  const links=new Map(rows.results.map(link=>[link.payment_id,link]))
  return {...snapshot,payments:snapshot.payments.map(payment=>{
    const link=links.get(payment.id)
    return {...payment,match:!link?null:{linkId:link.link_id,recordId:link.record_id,needsReview:payment.status!=='COMPLETED' || payment.refundConsistency!=='matched' || payment.netAmount!==link.net_amount_cents || payment.updatedAt!==link.payment_updated_at}}
  })}
}
