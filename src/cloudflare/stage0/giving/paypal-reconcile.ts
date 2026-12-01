import { payPalTransactionsPage, type PayPalEnvironment, type PayPalTransaction } from './paypal'

/** Review snapshot only: PayPal reporting IDs aren't unique, and its feed can
 * lag. Preserve all entries and flag ID collisions rather than deduplicating or
 * inferring a donation. Reject page sets that changed while being read. */
export async function reconcilePayPalWindow(environment:PayPalEnvironment,accessToken:string,expectedAccountId:string,window:{start:string;end:string;now:number;maxPages:number},fetcher:typeof fetch=fetch) {
  if(!Number.isSafeInteger(window.maxPages) || window.maxPages<1 || window.maxPages>1000)throw new Error('Invalid PayPal page limit')
  const records:PayPalTransaction[]=[]
  const first=await payPalTransactionsPage(environment,accessToken,expectedAccountId,{...window,page:1},fetcher)
  if(first.totalPages>window.maxPages)throw new Error('PayPal reconciliation page limit exceeded')
  records.push(...first.transactions)
  for(let page=2;page<=first.totalPages;page++) {
    const next=await payPalTransactionsPage(environment,accessToken,expectedAccountId,{...window,page},fetcher)
    if(next.totalPages!==first.totalPages || next.lastRefreshed!==first.lastRefreshed)throw new Error('PayPal snapshot changed during pagination')
    records.push(...next.transactions)
  }
  if(records.length!==first.totalItems)throw new Error('PayPal reconciliation incomplete')
  const counts=new Map<string,number>()
  for(const item of records)counts.set(item.id,(counts.get(item.id)??0)+1)
  return {transactions:records.map(item=>({...item,ambiguousId:(counts.get(item.id)??0)>1,donorMatch:'not_identified' as const})),lastRefreshed:first.lastRefreshed,pages:Math.max(1,first.totalPages),reportingMayLag:true as const}
}
