import type { StripeCharge, StripeDispute, StripeRefund } from './stripe'

/** Stripe list responses do not provide a universal updated-at ordering. Never
 * select an arbitrary version when duplicate snapshots disagree. */
function distinct<T extends {id:string}>(values:readonly T[]):T[] {
  const byId=new Map<string,T>()
  for(const value of values){
    const old=byId.get(value.id)
    if(old && JSON.stringify(Object.entries(old).sort(([a],[b])=>a.localeCompare(b)))!==JSON.stringify(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))))throw new Error('Conflicting Stripe snapshot')
    if(!old)byId.set(value.id,value)
  }
  return [...byId.values()]
}

/** Produces review candidates only. A refund or dispute outside the covered
 * range or a subsequent update can change the result; callers must show the
 * checked time and never silently import or infer an Ovelle donor. */
export function projectStripeCandidates(charges:readonly StripeCharge[],refunds:readonly StripeRefund[],disputes:readonly StripeDispute[],coverageComplete:boolean) {
  const uniqueCharges=distinct(charges),uniqueRefunds=distinct(refunds),uniqueDisputes=distinct(disputes),ids=new Set(uniqueCharges.map(item=>item.id))
  const unlinkedRefunds=uniqueRefunds.filter(item=>!item.chargeId || !ids.has(item.chargeId))
  const unlinkedDisputes=uniqueDisputes.filter(item=>!item.chargeId || !ids.has(item.chargeId))
  const candidates=uniqueCharges.map(charge=>{
    const related=uniqueRefunds.filter(item=>item.chargeId===charge.id),dispute=uniqueDisputes.filter(item=>item.chargeId===charge.id)
    if(related.some(item=>item.currency!==charge.currency) || dispute.some(item=>item.currency!==charge.currency))throw new Error('Stripe currency mismatch')
    const completed=related.filter(item=>item.status==='succeeded').reduce((sum,item)=>sum+item.amount,0)
    if(!Number.isSafeInteger(completed) || completed>charge.captured)throw new Error('Stripe refund total invalid')
    const refundConsistency=!coverageComplete?'incomplete':completed===charge.refunded?'matched':'mismatch'
    const hasUnsettledRefund=related.some(item=>item.status==='pending' || item.status==='requires_action')
    const eligible=coverageComplete && charge.status==='succeeded' && charge.paid && refundConsistency==='matched' && !hasUnsettledRefund && dispute.length===0
    return {charge,netAmount:eligible?charge.captured-completed:null,refundConsistency,disputeCount:dispute.length,hasUnsettledRefund,donorMatch:charge.customerId?'needs_review' as const:'not_identified' as const}
  })
  return {candidates,unlinkedRefunds,unlinkedDisputes}
}
