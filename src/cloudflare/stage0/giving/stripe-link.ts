import type { Principal, RequestContext } from '../contracts'
import { loadLiveSession } from '../auth/sessions'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { givingOwnerPredicate } from './policy'
import { collectStripeTransactions } from './stripe-preview'
import type { StripeConnectionConfig } from './stripe-connection'

/** Link only an owner-selected existing gift to an independently re-read,
 * successful charge with an exact reconciled USD net amount. Never infer a
 * donor from provider metadata and never create a second received gift. */
export async function linkStripePayment(ctx:RequestContext,principal:Principal,organizationId:string,chargeId:string,recordId:string,requestKey:string,config:StripeConnectionConfig):Promise<{recordId:string}> {
  if (![chargeId,recordId].every(value=>typeof value==='string' && value.length>0 && value.length<=192 && !/\p{Cc}/u.test(value))) throw new Stage0Error('invalid_input')
  if(typeof requestKey!=='string' || !/^[A-Za-z0-9_-]{16,128}$/.test(requestKey))throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const replay=async()=>{
    const r=new Bindings(),policy=givingOwnerPredicate(r,principal,organizationId,ctx.clock.now()),org=r.add(organizationId),actor=r.add(principal.accountId),key=r.add(requestKey)
    const row=await ctx.db.prepare(`SELECT charge_id,record_id FROM giving_stripe_link_receipts WHERE organization_id=${org} AND actor_account_id=${actor} AND request_key=${key} AND (${policy})`).bind(...r.values).first<{charge_id:string;record_id:string}>()
    if(!row)return false
    if(row.charge_id!==chargeId || row.record_id!==recordId)throw new Stage0Error('conflict')
    return true
  }
  if(await replay())return {recordId}
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()), org=b.add(organizationId), payment=b.add(chargeId)
  const existing=await ctx.db.prepare(`SELECT l.link_id,l.record_id FROM giving_stripe_links l JOIN giving_stripe_connections c ON c.organization_id=l.organization_id AND c.account_id=l.account_id AND c.livemode=l.livemode AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements x WHERE x.state_digest=c.state_digest) WHERE l.organization_id=${org} AND l.charge_id=${payment} AND l.unlinked_at IS NULL AND (${owner})`).bind(...b.values).first<{link_id:string;record_id:string}>()
  if (existing) {
    if(existing.record_id!==recordId)throw new Stage0Error('conflict')
    const e=new Bindings(),policy=givingOwnerPredicate(e,principal,organizationId,ctx.clock.now()),link=e.add(existing.link_id)
    try {await guardedBatch(ctx,`(${policy}) AND EXISTS(SELECT 1 FROM giving_stripe_links l JOIN giving_stripe_connections c ON c.organization_id=l.organization_id AND c.account_id=l.account_id AND c.livemode=l.livemode AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements x WHERE x.state_digest=c.state_digest) WHERE l.link_id=${link} AND l.unlinked_at IS NULL)`,e.values,[ctx.db.prepare('INSERT INTO giving_stripe_link_receipts VALUES(?,?,?,?,?,?)').bind(organizationId,principal.accountId,requestKey,chargeId,recordId,existing.link_id)])}
    catch(error){if(!await replay())throw error}
    return {recordId}
  }
  const snapshot=await collectStripeTransactions(ctx,principal,organizationId,config), candidate=snapshot.payments.find(item=>item.id===chargeId)
  if (!candidate || candidate.status!=='succeeded' || !candidate.paid || candidate.currency!=='USD' || candidate.refundConsistency!=='matched' || candidate.netAmount===null || candidate.netAmount<1) throw new Stage0Error('conflict')
  const q=new Bindings(), policy=givingOwnerPredicate(q,principal,organizationId,ctx.clock.now()), oid=q.add(organizationId), id=q.add(recordId), state=q.add(snapshot.connectionState), amount=q.add(candidate.netAmount)
  const guard=`(${policy}) AND EXISTS(SELECT 1 FROM giving_stripe_connections WHERE state_digest=${state} AND organization_id=${oid} AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements x WHERE x.state_digest=giving_stripe_connections.state_digest)) AND EXISTS(SELECT 1 FROM giving_records WHERE organization_id=${oid} AND id=${id} AND status='received' AND amount_cents=${amount})`
  const linkId=ctx.ids.next()
  try {
    await guardedBatch(ctx,guard,q.values,[ctx.db.prepare('INSERT INTO giving_stripe_links(link_id,organization_id,charge_id,record_id,connection_state,account_id,livemode,checked_through,net_amount_cents,actor_account_id,session_id,linked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind(linkId,organizationId,chargeId,recordId,snapshot.connectionState,snapshot.accountId,snapshot.livemode?1:0,snapshot.createdLt,candidate.netAmount,principal.accountId,principal.sessionId,ctx.clock.now()),ctx.db.prepare('INSERT INTO giving_stripe_link_receipts VALUES(?,?,?,?,?,?)').bind(organizationId,principal.accountId,requestKey,chargeId,recordId,linkId)])
  } catch (error) {
    // A saved receipt is safe to replay even if the match was later removed.
    // Never recreate a match from an old request after an explicit unlink.
    if(await replay())return {recordId}
    if(error instanceof Stage0Error || (error instanceof Error && (error.message.includes('UNIQUE constraint failed') || error.message.includes('stripe_link_invalid_match'))))throw new Stage0Error('conflict')
    throw error
  }
  return {recordId}
}

/** An unlink is an audited state transition, not deletion of gift or source. */
export async function unlinkStripePayment(ctx:RequestContext,principal:Principal,organizationId:string,chargeId:string,linkId:string):Promise<void> {
  if (![chargeId,linkId].every(value=>typeof value==='string' && value.length>0 && value.length<=192 && !/\p{Cc}/u.test(value))) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const b=new Bindings(), owner=givingOwnerPredicate(b,principal,organizationId,ctx.clock.now()), org=b.add(organizationId), payment=b.add(chargeId), link=b.add(linkId)
  const active="EXISTS(SELECT 1 FROM giving_stripe_connections c WHERE c.organization_id=giving_stripe_links.organization_id AND c.account_id=giving_stripe_links.account_id AND c.livemode=giving_stripe_links.livemode AND NOT EXISTS(SELECT 1 FROM giving_stripe_retirements x WHERE x.state_digest=c.state_digest))"
  await guardedBatch(ctx,`(${owner}) AND EXISTS(SELECT 1 FROM giving_stripe_links WHERE organization_id=${org} AND charge_id=${payment} AND link_id=${link} AND unlinked_at IS NULL AND ${active})`,b.values,[ctx.db.prepare(`UPDATE giving_stripe_links SET unlinked_at=?,unlinked_by=? WHERE organization_id=? AND charge_id=? AND link_id=? AND unlinked_at IS NULL AND ${active}`).bind(ctx.clock.now(),principal.accountId,organizationId,chargeId,linkId)])
}
