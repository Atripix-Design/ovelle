import { squareTimestampNanos } from './square-time'

/** Read-only transaction transport. PayPal third-party access requires its
 * partner program; the trusted caller must establish and verify that authority. */
export type PayPalEnvironment='sandbox'|'production'
export type PayPalTransaction={id:string;eventCode:string;status:'D'|'P'|'S'|'V';initiatedAt:string;updatedAt:string;amount:string;currency:string;referenceId:string|null;referenceType:string|null}
export class PayPalProviderError extends Error {constructor(readonly kind:'configuration'|'unavailable'|'rejected'|'rate_limited'|'invalid_response',readonly retryAfterSeconds?:number){super(`PayPal ${kind}`)}}
const origin=(environment:PayPalEnvironment)=>environment==='sandbox'?'https://api-m.sandbox.paypal.com':'https://api-m.paypal.com'
const bounded=(value:unknown,max:number):value is string=>typeof value==='string' && value.length>0 && value.length<=max && !/\p{Cc}/u.test(value)
const validId=(value:unknown,max:number):value is string=>bounded(value,max) && /^[A-Za-z0-9_-]+$/.test(value)
function time(value:unknown):bigint {try{return squareTimestampNanos(value)}catch{throw new PayPalProviderError('invalid_response')}}
function object(value:unknown):Record<string,unknown>{if(!value || typeof value!=='object' || Array.isArray(value))throw new PayPalProviderError('invalid_response');return value as Record<string,unknown>}
async function responseJson(response:Response):Promise<Record<string,unknown>> {
  if(!response.ok){const retry=response.headers.get('retry-after'),seconds=retry && /^\d{1,5}$/.test(retry)?Number(retry):undefined;throw new PayPalProviderError(response.status===429?'rate_limited':[400,401,403].includes(response.status)?'rejected':'unavailable',seconds!==undefined && seconds<=86400?seconds:undefined)}
  if(!/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type')??'') || !response.body)throw new PayPalProviderError('invalid_response')
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2_000_000){await reader.cancel();throw new PayPalProviderError('invalid_response')}chunks.push(value)}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    return object(JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(bytes)))
  }catch(error){if(error instanceof PayPalProviderError)throw error;throw new PayPalProviderError('invalid_response')}finally{reader.releaseLock()}
}
function transaction(value:unknown):PayPalTransaction {
  const item=object(value),v=object(item.transaction_info),amount=object(v.transaction_amount)
  if(!validId(v.transaction_id,24) || !bounded(v.transaction_event_code,5) || !/^[A-Za-z0-9]{1,5}$/.test(v.transaction_event_code) || !['D','P','S','V'].includes(v.transaction_status as string) || !bounded(v.transaction_initiation_date,64) || !bounded(v.transaction_updated_date,64) || !bounded(amount.value,32) || !/^-?\d{1,20}(?:\.\d{1,9})?$/.test(amount.value) || typeof amount.currency_code!=='string' || !/^[A-Z]{3}$/.test(amount.currency_code) || (v.paypal_reference_id!=null && !validId(v.paypal_reference_id,24)) || (v.paypal_reference_id_type!=null && !['ODR','TXN','SUB','PAP'].includes(v.paypal_reference_id_type as string)))throw new PayPalProviderError('invalid_response')
  time(v.transaction_initiation_date);time(v.transaction_updated_date)
  return {id:v.transaction_id,eventCode:v.transaction_event_code,status:v.transaction_status as PayPalTransaction['status'],initiatedAt:v.transaction_initiation_date,updatedAt:v.transaction_updated_date,amount:amount.value,currency:amount.currency_code,referenceId:(v.paypal_reference_id as string|null|undefined)??null,referenceType:(v.paypal_reference_id_type as string|null|undefined)??null}
}

/** Read a bounded page. Never merge entries solely by transaction ID: PayPal
 * can return both balance-affecting and non-balance-affecting records with the
 * same ID. The account ID comes from trusted onboarding, never client input. */
export async function payPalTransactionsPage(environment:PayPalEnvironment,accessToken:string,expectedAccountId:string,options:{start:string;end:string;page:number;now:number},fetcher:typeof fetch=fetch):Promise<{transactions:PayPalTransaction[];page:number;totalPages:number;totalItems:number;lastRefreshed:string}> {
  if(!['sandbox','production'].includes(environment) || !bounded(accessToken,4096) || !validId(expectedAccountId,255) || !Number.isSafeInteger(options.page) || options.page<1 || options.page>10000 || !Number.isSafeInteger(options.now))throw new PayPalProviderError('configuration')
  let start:bigint,end:bigint
  try{start=time(options.start);end=time(options.end)}catch{throw new PayPalProviderError('configuration')}
  const now=BigInt(options.now)*1_000_000n
  if(end<=start || end-start>31n*86_400_000_000_000n || end>now || start<now-3n*366n*86_400_000_000_000n)throw new PayPalProviderError('configuration')
  const url=new URL('/v1/reporting/transactions',origin(environment));url.searchParams.set('start_date',options.start);url.searchParams.set('end_date',options.end);url.searchParams.set('page_size','100');url.searchParams.set('page',String(options.page));url.searchParams.set('fields','transaction_info');url.searchParams.set('balance_affecting_records_only','N')
  let response:Response
  try{response=await fetcher(url.href,{method:'GET',headers:{Authorization:`Bearer ${accessToken}`,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15_000)})}catch{throw new PayPalProviderError('unavailable')}
  const value=await responseJson(response)
  if(value.account_number!==expectedAccountId || !Number.isSafeInteger(value.page) || value.page!==options.page || !Number.isSafeInteger(value.total_pages) || (value.total_pages as number)<0 || !Number.isSafeInteger(value.total_items) || (value.total_items as number)<0 || !bounded(value.last_refreshed_datetime,64))throw new PayPalProviderError('invalid_response')
  time(value.last_refreshed_datetime)
  const items=value.transaction_details??[]
  if(!Array.isArray(items) || items.length>100 || ((value.total_items as number)>0 && ((value.total_pages as number)<options.page || items.length===0)) || ((value.total_items as number)===0 && items.length!==0))throw new PayPalProviderError('invalid_response')
  return {transactions:items.map(transaction),page:value.page as number,totalPages:value.total_pages as number,totalItems:value.total_items as number,lastRefreshed:value.last_refreshed_datetime}
}
