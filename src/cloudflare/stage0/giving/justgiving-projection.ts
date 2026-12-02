/** A narrow review projection of JustGiving's published donation report.
 * The report includes donor contact details and free text; keep them out of the
 * projection. Provider status is shown as supplied and is never interpreted as
 * a received gift. Reference duplicates are surfaced, not silently collapsed.
 *
 * The current SKY route and live response still need staging verification.
 */
export type JustGivingCandidate = Readonly<{
  reference: string | null
  date: string | null
  currency: string | null
  amount: number | null
  status: string | null
  frequency: string | null
  duplicateReference: boolean
}>

const field=(value:unknown,max:number):string|null=>{
  if(value===null || value===undefined || value==='')return null
  if(typeof value!=='string' || value.length>max || /\p{Cc}/u.test(value))throw new Error('Invalid JustGiving report')
  const result=value.trim()
  return result || null
}

/** This is a report snapshot, not an import, a total, or proof of settlement. */
export function projectJustGivingReport(value:unknown):JustGivingCandidate[] {
  if(!Array.isArray(value) || value.length>2_000)throw new Error('Invalid JustGiving report')
  const rows=value.map(item=>{
    if(!item || typeof item!=='object' || Array.isArray(item))throw new Error('Invalid JustGiving report')
    const row=item as Record<string,unknown>
    const reference=field(row.DonationRef,192),date=field(row.DonationDate,40),currency=field(row.DonationAuthCurrencyCode,3)
    const status=field(row.TransactionStatus,120),frequency=field(row.PaymentFrequency,120)
    if(date) {
      const match=/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(date)
      const day=match?.[1],dayTime=day?Date.parse(`${day}T00:00:00Z`):NaN
      if(!day || !Number.isFinite(dayTime) || new Date(dayTime).toISOString().slice(0,10)!==day || !Number.isFinite(Date.parse(date)))throw new Error('Invalid JustGiving report')
    }
    if(currency && !/^[A-Z]{3}$/.test(currency))throw new Error('Invalid JustGiving report')
    const raw=row.DonationAuthAmount
    if(raw!==null && raw!==undefined && (typeof raw!=='number' || !Number.isFinite(raw) || Math.abs(raw)>1_000_000_000))throw new Error('Invalid JustGiving report')
    return {reference,date,currency,amount:raw===undefined?null:raw as number|null,status,frequency}
  })
  const counts=new Map<string,number>()
  for(const row of rows)if(row.reference)counts.set(row.reference,(counts.get(row.reference)??0)+1)
  return rows.map(row=>({...row,duplicateReference:row.reference!==null && (counts.get(row.reference)??0)>1}))
}
