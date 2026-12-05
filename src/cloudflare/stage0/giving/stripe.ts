/** Read-only Stripe App OAuth transport. A charge is a payment candidate,
 * never automatically a donation or an Ovelle donor match. */
export type StripeConfig = Readonly<{clientId:string;developerKey:string;redirectUri:string;livemode:boolean}>
export type StripeToken = {accessToken:string;refreshToken:string;accountId:string;livemode:boolean}
export type StripeCharge = {id:string;status:'succeeded'|'pending'|'failed';paid:boolean;captured:number;refunded:number;currency:string;created:number;customerId:string|null}
export type StripeRefund = {id:string;chargeId:string|null;status:'pending'|'requires_action'|'succeeded'|'failed'|'canceled';amount:number;currency:string;created:number}
export type StripeDispute = {id:string;chargeId:string|null;status:'warning_needs_response'|'warning_under_review'|'warning_closed'|'needs_response'|'under_review'|'appeal_needs_response'|'appeal_under_review'|'won'|'lost'|'prevented';amount:number;currency:string;created:number}
export class StripeProviderError extends Error { constructor(readonly kind:'configuration'|'unavailable'|'rejected'|'rate_limited'|'invalid_response'){super(`Stripe ${kind}`)} }
const bounded=(v:unknown,max:number):v is string=>typeof v==='string' && v.length>0 && v.length<=max && !/\p{Cc}/u.test(v)
function configValid(config:StripeConfig) {
  const productionCallback = 'https://ovelle.org/api/v1/giving/connections/stripe/callback'
  const developmentCallback = 'https://dev.ovelle.org/api/v1/giving/connections/stripe/callback'
  if (!bounded(config.clientId,191) || !/^ca_[A-Za-z0-9]+$/.test(config.clientId) ||
      !bounded(config.developerKey,1024) || !/^(sk|rk)_test_[A-Za-z0-9]+$/.test(config.developerKey) ||
      config.livemode || ![productionCallback, developmentCallback].includes(config.redirectUri)) {
    throw new StripeProviderError('configuration')
  }
}
/** Use the registered app's provider-issued install link, not a generic login.
 * The test link is supplied by the app's Stripe external-testing dashboard. */
export function stripeAuthorizationUrl(config:StripeConfig,installLink:string,state:string):string {
  configValid(config)
  let url:URL
  try {url=new URL(installLink)} catch {throw new StripeProviderError('configuration')}
  const channelPath=/^\/oauth\/v2\/chnlink_[A-Za-z0-9]+\/authorize$/.test(url.pathname)
  if(url.origin!=='https://marketplace.stripe.com' || (url.pathname!=='/oauth/v2/authorize' && !channelPath) || url.username || url.password || url.hash || url.searchParams.getAll('client_id').length!==1 || url.searchParams.get('client_id')!==config.clientId || url.searchParams.has('state') || url.searchParams.getAll('redirect_uri').length>1 || (url.searchParams.has('redirect_uri') && url.searchParams.get('redirect_uri')!==config.redirectUri) || !/^[A-Za-z0-9_-]{43}$/.test(state))throw new StripeProviderError('configuration')
  for(const [name,value] of url.searchParams) if(!['client_id','redirect_uri'].includes(name) || !value)throw new StripeProviderError('configuration')
  url.searchParams.set('redirect_uri',config.redirectUri);url.searchParams.set('state',state)
  return url.href
}
export async function stripeRequest(fetcher:typeof fetch,url:string,init:RequestInit):Promise<Record<string,unknown>> {
  let response:Response
  try { response=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(15_000)}) } catch {throw new StripeProviderError('unavailable')}
  if (!response.ok) throw new StripeProviderError(response.status===429?'rate_limited':[400,401,403].includes(response.status)?'rejected':'unavailable')
  if (!/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type')??'') || !response.body) throw new StripeProviderError('invalid_response')
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2_000_000){await reader.cancel();throw new StripeProviderError('invalid_response')}chunks.push(value)}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(bytes))
    if(!value || typeof value!=='object' || Array.isArray(value))throw new Error()
    return value as Record<string,unknown>
  } catch(error){if(error instanceof StripeProviderError)throw error;throw new StripeProviderError('invalid_response')} finally {reader.releaseLock()}
}
function token(value:Record<string,unknown>,config:StripeConfig):StripeToken {
  if(!bounded(value.access_token,2048) || !bounded(value.refresh_token,2048) || !bounded(value.stripe_user_id,191) || !/^acct_[A-Za-z0-9]+$/.test(value.stripe_user_id) || value.token_type!=='bearer' || value.scope!=='stripe_apps' || value.livemode!==config.livemode)throw new StripeProviderError('invalid_response')
  return {accessToken:value.access_token,refreshToken:value.refresh_token,accountId:value.stripe_user_id,livemode:config.livemode}
}
async function tokenRequest(config:StripeConfig,fields:URLSearchParams,fetcher:typeof fetch):Promise<StripeToken> {
  configValid(config)
  const result=await stripeRequest(fetcher,'https://api.stripe.com/v1/oauth/token',{method:'POST',headers:{Authorization:`Basic ${btoa(config.developerKey+':')}`,'Content-Type':'application/x-www-form-urlencoded'},body:fields.toString()})
  return token(result,config)
}
/** Exchange only after one-use state is atomically claimed. */
export async function stripeExchangeCode(config:StripeConfig,code:string,fetcher:typeof fetch=fetch):Promise<StripeToken> {
  if(!bounded(code,2048))throw new StripeProviderError('configuration')
  return tokenRequest(config,new URLSearchParams({grant_type:'authorization_code',code}),fetcher)
}
/** Stripe rotates refresh tokens. Serialize refreshes and retain the encrypted
 * result before making any other call; a lost response has an unknown outcome. */
export async function stripeRefreshToken(config:StripeConfig,refreshToken:string,accountId:string,fetcher:typeof fetch=fetch):Promise<StripeToken> {
  if(!bounded(refreshToken,2048) || !bounded(accountId,191))throw new StripeProviderError('configuration')
  const next=await tokenRequest(config,new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken}),fetcher)
  if(next.accountId!==accountId || next.refreshToken===refreshToken)throw new StripeProviderError('invalid_response')
  return next
}
function object(value:unknown):Record<string,unknown>{if(!value || typeof value!=='object' || Array.isArray(value))throw new StripeProviderError('invalid_response');return value as Record<string,unknown>}
function currency(value:unknown):value is string{return typeof value==='string' && /^[a-z]{3}$/.test(value)}
function money(value:unknown):value is number{return Number.isSafeInteger(value) && (value as number)>=0}
function timestamp(value:unknown):value is number{return Number.isSafeInteger(value) && (value as number)>0}
function id(value:unknown,prefix:string):value is string{return bounded(value,191) && value.startsWith(prefix) && /^[A-Za-z0-9_]+$/.test(value)}
function charge(value:unknown,livemode:boolean):StripeCharge {
  const v=object(value)
  if(v.object!=='charge' || v.livemode!==livemode || !id(v.id,'ch_') || !['succeeded','pending','failed'].includes(v.status as string) || typeof v.paid!=='boolean' || !money(v.amount_captured) || !money(v.amount_refunded) || v.amount_refunded>v.amount_captured || !currency(v.currency) || !timestamp(v.created) || (v.customer!==null && !id(v.customer,'cus_')))throw new StripeProviderError('invalid_response')
  return {id:v.id,status:v.status as StripeCharge['status'],paid:v.paid,captured:v.amount_captured,refunded:v.amount_refunded,currency:v.currency.toUpperCase(),created:v.created,customerId:v.customer as string|null}
}
function refund(value:unknown,livemode:boolean):StripeRefund {
  const v=object(value)
  if(v.object!=='refund' || v.livemode!==livemode || !id(v.id,'re_') || !['pending','requires_action','succeeded','failed','canceled'].includes(v.status as string) || !money(v.amount) || !currency(v.currency) || !timestamp(v.created) || (v.charge!==null && !id(v.charge,'ch_')))throw new StripeProviderError('invalid_response')
  return {id:v.id,chargeId:v.charge as string|null,status:v.status as StripeRefund['status'],amount:v.amount,currency:v.currency.toUpperCase(),created:v.created}
}
function dispute(value:unknown,livemode:boolean):StripeDispute {
  const v=object(value)
  if(v.object!=='dispute' || v.livemode!==livemode || !id(v.id,'du_') || !['warning_needs_response','warning_under_review','warning_closed','needs_response','under_review','appeal_needs_response','appeal_under_review','won','lost','prevented'].includes(v.status as string) || !money(v.amount) || !currency(v.currency) || !timestamp(v.created) || (v.charge!==null && !id(v.charge,'ch_')))throw new StripeProviderError('invalid_response')
  return {id:v.id,chargeId:v.charge as string|null,status:v.status as StripeDispute['status'],amount:v.amount,currency:v.currency.toUpperCase(),created:v.created}
}
/** A bounded page; callers must follow all cursors and separately handle later
 * changes, refunds and disputes before reporting data as reconciled. */
export async function stripeListPage<T extends 'charges'|'refunds'|'disputes'>(config:StripeConfig,accessToken:string,kind:T,options:{createdGte:number;createdLt:number;startingAfter?:string},fetcher:typeof fetch=fetch):Promise<{items:(T extends 'charges'?StripeCharge:T extends 'refunds'?StripeRefund:StripeDispute)[];next:string|null}> {
  configValid(config)
  if(!bounded(accessToken,2048) || !['charges','refunds','disputes'].includes(kind) || !timestamp(options.createdGte) || !timestamp(options.createdLt) || options.createdLt<=options.createdGte || (options.startingAfter!==undefined && !id(options.startingAfter,kind==='charges'?'ch_':kind==='refunds'?'re_':'du_')))throw new StripeProviderError('configuration')
  const url=new URL(`/v1/${kind}`,'https://api.stripe.com');url.searchParams.set('limit','100');url.searchParams.set('created[gte]',String(options.createdGte));url.searchParams.set('created[lt]',String(options.createdLt));if(options.startingAfter)url.searchParams.set('starting_after',options.startingAfter)
  const result=await stripeRequest(fetcher,url.href,{method:'GET',headers:{Authorization:`Bearer ${accessToken}`,'Stripe-Version':'2026-11-18.endive',Accept:'application/json'}})
  if(result.object!=='list' || result.url!==`/v1/${kind}` || typeof result.has_more!=='boolean' || !Array.isArray(result.data) || result.data.length>100 || (result.has_more && !result.data.length))throw new StripeProviderError('invalid_response')
  const items=result.data.map(item=>kind==='charges'?charge(item,config.livemode):kind==='refunds'?refund(item,config.livemode):dispute(item,config.livemode)) as (T extends 'charges'?StripeCharge:T extends 'refunds'?StripeRefund:StripeDispute)[]
  return {items,next:result.has_more?items[items.length-1].id:null}
}
