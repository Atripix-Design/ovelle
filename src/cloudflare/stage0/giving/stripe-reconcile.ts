import { stripeListPage, type StripeCharge, type StripeConfig, type StripeDispute, type StripeRefund } from './stripe'
import { projectStripeCandidates } from './stripe-projection'

/** Review-only snapshot. Stripe lists by creation time, not change time, so
 * later changes require a new read and cannot be treated as an incremental sync. */
export async function reconcileStripeWindow(config:StripeConfig,accessToken:string,window:{createdGte:number;createdLt:number;maxPages:number},fetcher:typeof fetch=fetch) {
  if(!Number.isSafeInteger(window.createdGte) || !Number.isSafeInteger(window.createdLt) || window.createdGte<1 || window.createdLt<=window.createdGte || !Number.isSafeInteger(window.maxPages) || window.maxPages<1 || window.maxPages>1000)throw new Error('Invalid Stripe reconciliation window')
  const charges:StripeCharge[]=[],refunds:StripeRefund[]=[],disputes:StripeDispute[]=[];let pages=0
  for(const kind of ['charges','refunds','disputes'] as const){
    let cursor:string|undefined;const seen=new Set<string>()
    do {
      if(++pages>window.maxPages)throw new Error('Stripe reconciliation page limit exceeded')
      const options={createdGte:window.createdGte,createdLt:window.createdLt,startingAfter:cursor}
      if(kind==='charges'){const page=await stripeListPage(config,accessToken,'charges',options,fetcher);charges.push(...page.items);cursor=page.next??undefined}
      else if(kind==='refunds'){const page=await stripeListPage(config,accessToken,'refunds',options,fetcher);refunds.push(...page.items);cursor=page.next??undefined}
      else {const page=await stripeListPage(config,accessToken,'disputes',options,fetcher);disputes.push(...page.items);cursor=page.next??undefined}
      if(cursor && seen.has(cursor))throw new Error('Stripe reconciliation cursor repeated')
      if(cursor)seen.add(cursor)
    }while(cursor)
  }
  return {...projectStripeCandidates(charges,refunds,disputes,true),pages,window:{createdGte:window.createdGte,createdLt:window.createdLt}}
}
