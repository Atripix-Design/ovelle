import type { Principal, RequestContext } from '../contracts'
import { loadLiveSession } from '../auth/sessions'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { collectSquareTransactions } from './square-preview'
import type { SquareConnectionConfig } from './square-connection'

/** Link only an owner-selected existing gift to an independently re-read,
 * completed payment with an exact reconciled USD net amount. Never infer a
 * donor from provider metadata and never create a second received gift. */
export async function linkSquarePayment(ctx:RequestContext,principal:Principal,organizationId:string,paymentId:string,recordId:string,requestKey:string,config:SquareConnectionConfig):Promise<{recordId:string}> {
  if (![paymentId,recordId].every(value=>typeof value==='string' && value.length>0 && value.length<=192 && !/\p{Cc}/u.test(value))) throw new Stage0Error('invalid_input')
  if(typeof requestKey!=='string' || !/^[A-Za-z0-9_-]{16,128}$/.test(requestKey))throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const replay=async()=>{
    const r=new Bindings(),policy=givingOwnerPredicate(r,principal,organizationId,ctx.clock.now()),org=r.add(organizationId),actor=r.add(principal.accountId),key=r.add(requestKey)
    const row=await ctx.db.prepare(`SELECT payment_id,record_id FROM giving_square_link_receipts WHERE organization_id=${org} AND actor_account_id=${actor} AND request_key=${key} AND (${policy})`).bind(...r.values).first<{payment_id:string;record_id:string}>()
    if(!row)return false
    if(row.payment_id!==paymentId || row.record_id!==recordId)throw new Stage0Error('conflict')
    return true
  }
  if(await replay())return {recordId}
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()), org=b.add(organizationId), payment=b.add(paymentId)
  const existing=await ctx.db.prepare(`SELECT l.link_id,l.record_id FROM giving_square_links l JOIN giving_square_connections c ON c.organization_id=l.organization_id AND c.merchant_id=l.merchant_id AND c.environment=l.environment AND c.status='active' WHERE l.organization_id=${org} AND l.payment_id=${payment} AND l.unlinked_at IS NULL AND (${owner})`).bind(...b.values).first<{link_id:string;record_id:string}>()
  if (existing) {
    if(existing.record_id!==recordId)throw new Stage0Error('conflict')
    const e=new Bindings(),policy=givingOwnerPredicate(e,principal,organizationId,ctx.clock.now()),link=e.add(existing.link_id)
    try {await guardedBatch(ctx,`(${policy}) AND EXISTS(SELECT 1 FROM giving_square_links l JOIN giving_square_connections c ON c.organization_id=l.organization_id AND c.merchant_id=l.merchant_id AND c.environment=l.environment AND c.status='active' WHERE l.link_id=${link} AND l.unlinked_at IS NULL)`,e.values,[ctx.db.prepare('INSERT INTO giving_square_link_receipts VALUES(?,?,?,?,?,?)').bind(organizationId,principal.accountId,requestKey,paymentId,recordId,existing.link_id)])}
    catch(error){if(!await replay())throw error}
    return {recordId}
  }
  const snapshot=await collectSquareTransactions(ctx,principal,organizationId,config), candidate=snapshot.payments.find(item=>item.id===paymentId)
  if (!candidate || candidate.status!=='COMPLETED' || candidate.currency!=='USD' || candidate.refundConsistency!=='matched' || candidate.netAmount===null || candidate.netAmount<1) throw new Stage0Error('conflict')
  const q=new Bindings(), policy=givingOwnerPredicate(q,principal,organizationId,ctx.clock.now()), oid=q.add(organizationId), id=q.add(recordId), state=q.add(snapshot.connectionState), amount=q.add(candidate.netAmount)
  const guard=`(${policy}) AND EXISTS(SELECT 1 FROM giving_square_connections WHERE state_digest=${state} AND organization_id=${oid} AND status='active') AND EXISTS(SELECT 1 FROM giving_records WHERE organization_id=${oid} AND id=${id} AND status='received' AND amount_cents=${amount})`
  const linkId=ctx.ids.next()
  try {
    await guardedBatch(ctx,guard,q.values,[ctx.db.prepare('INSERT INTO giving_square_links(link_id,organization_id,payment_id,record_id,connection_state,merchant_id,environment,payment_updated_at,checked_through,net_amount_cents,actor_account_id,session_id,linked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(linkId,organizationId,paymentId,recordId,snapshot.connectionState,snapshot.merchantId,snapshot.environment,candidate.updatedAt,snapshot.endTime,candidate.netAmount,principal.accountId,principal.sessionId,ctx.clock.now()),ctx.db.prepare('INSERT INTO giving_square_link_receipts VALUES(?,?,?,?,?,?)').bind(organizationId,principal.accountId,requestKey,paymentId,recordId,linkId)])
  } catch (error) {
    // A saved receipt is safe to replay even if the match was later removed.
    // Never recreate a match from an old request after an explicit unlink.
    if(await replay())return {recordId}
    if(error instanceof Stage0Error || (error instanceof Error && (error.message.includes('UNIQUE constraint failed') || error.message.includes('square_link_invalid_match'))))throw new Stage0Error('conflict')
    throw error
  }
  return {recordId}
}

/** An unlink is an audited state transition, not deletion of gift or source. */
export async function unlinkSquarePayment(ctx:RequestContext,principal:Principal,organizationId:string,paymentId:string,linkId:string):Promise<void> {
  if (![paymentId,linkId].every(value=>typeof value==='string' && value.length>0 && value.length<=192 && !/\p{Cc}/u.test(value))) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()), org=b.add(organizationId), payment=b.add(paymentId), link=b.add(linkId)
  const active="EXISTS(SELECT 1 FROM giving_square_connections c WHERE c.organization_id=giving_square_links.organization_id AND c.merchant_id=giving_square_links.merchant_id AND c.environment=giving_square_links.environment AND c.status='active')"
  await guardedBatch(ctx,`(${owner}) AND EXISTS(SELECT 1 FROM giving_square_links WHERE organization_id=${org} AND payment_id=${payment} AND link_id=${link} AND unlinked_at IS NULL AND ${active})`,b.values,[ctx.db.prepare(`UPDATE giving_square_links SET unlinked_at=?,unlinked_by=? WHERE organization_id=? AND payment_id=? AND link_id=? AND unlinked_at IS NULL AND ${active}`).bind(ctx.clock.now(),principal.accountId,organizationId,paymentId,linkId)])
}
