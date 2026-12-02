import { squareListPage, squareLocations, type SquareConfig, type SquarePayment, type SquareRefund } from './square'
import { projectSquareCandidates } from './square-projection'
import { squareTimestampNanos } from './square-time'

/** A bounded, read-only snapshot for review. The interval covers creation of
 * both payments and refunds; subsequent runs must overlap because Square's
 * listing endpoints are eventually consistent. Nothing here creates a gift. */
export async function reconcileSquareWindow(config:SquareConfig, accessToken:string, window:{beginTime:string;endTime:string;maxPages:number}, fetcher:typeof fetch = fetch) {
  const begin=squareTimestampNanos(window.beginTime), end=squareTimestampNanos(window.endTime)
  if (end <= begin || !Number.isSafeInteger(window.maxPages) || window.maxPages < 1 || window.maxPages > 1000) throw new Error('Invalid Square reconciliation window')
  const locations=await squareLocations(config,accessToken,fetcher)
  const payments:SquarePayment[]=[], refunds:SquareRefund[]=[]
  let pages=0
  for (const location of locations) {
    for (const kind of ['payments','refunds'] as const) {
      let cursor:string|undefined
      const seen=new Set<string>()
      do {
        if (++pages > window.maxPages) throw new Error('Square reconciliation page limit exceeded')
        const options={beginTime:window.beginTime,endTime:window.endTime,locationId:location.id,cursor}
        if (kind === 'payments') {
          const page=await squareListPage(config,accessToken,'payments',options,fetcher)
          payments.push(...page.items); cursor=page.cursor ?? undefined
        } else {
          const page=await squareListPage(config,accessToken,'refunds',options,fetcher)
          refunds.push(...page.items); cursor=page.cursor ?? undefined
        }
        if (cursor && seen.has(cursor)) throw new Error('Square reconciliation cursor repeated')
        if (cursor) seen.add(cursor)
      } while (cursor)
    }
  }
  return { ...projectSquareCandidates(payments,refunds,true), locations:locations.length, pages, window:{beginTime:window.beginTime,endTime:window.endTime}, eventualConsistency:true as const }
}
