import { squareTimestampNanos } from './square-time'

/** Square transport for an organization-authorized, read-only connection.
 * Provider payments are candidates, not donations: classification and donor
 * matching require a separate explicit decision in Ovelle. Tokens stay server-side.
 */
export type SquareEnvironment = 'sandbox' | 'production'
export type SquareConfig = Readonly<{ environment: SquareEnvironment; clientId: string; clientSecret: string; redirectUri: string }>
export type SquareToken = { accessToken: string; refreshToken: string; merchantId: string; expiresAt: string }
export type SquarePayment = { id:string; status:'APPROVED'|'PENDING'|'COMPLETED'|'CANCELED'|'FAILED'; amount:number; baseAmount:number; tipAmount:number; reportedRefundedAmount:number|null; currency:string; createdAt:string; updatedAt:string; customerId:string|null }
export type SquareRefund = { id:string; paymentId:string|null; status:'PENDING'|'COMPLETED'|'REJECTED'|'FAILED'; amount:number; currency:string; createdAt:string; updatedAt:string }
export type SquarePage<T> = { items:T[]; cursor:string|null }

export class SquareProviderError extends Error {
  constructor(readonly kind:'configuration'|'unavailable'|'rejected'|'rate_limited'|'invalid_response', readonly retryAfterSeconds?:number) { super(`Square ${kind}`) }
}
const version = '2026-11-18'
const origin = (environment:SquareEnvironment) => environment === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com'
const bounded = (value:unknown, max:number):value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\p{Cc}]/u.test(value)
function validateConfig(config:SquareConfig) {
  if (!['sandbox','production'].includes(config.environment) || !bounded(config.clientId,191) || !bounded(config.clientSecret,1024)) throw new SquareProviderError('configuration')
  let redirect:URL
  try { redirect = new URL(config.redirectUri) } catch { throw new SquareProviderError('configuration') }
  if (redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.hash || redirect.search || redirect.pathname !== '/api/v1/giving/connections/square/callback' || redirect.hostname !== (config.environment === 'sandbox' ? 'dev.ovelle.org' : 'ovelle.org') || redirect.port) throw new SquareProviderError('configuration')
  if ((config.environment === 'sandbox') !== config.clientId.startsWith('sandbox-')) throw new SquareProviderError('configuration')
}

/** The caller owns state generation, one-time validation and redirect binding. */
export function squareAuthorizationUrl(config:SquareConfig, state:string):string {
  validateConfig(config)
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(state)) throw new SquareProviderError('configuration')
  const url = new URL('/oauth2/authorize',origin(config.environment))
  url.searchParams.set('client_id',config.clientId)
  url.searchParams.set('scope','MERCHANT_PROFILE_READ PAYMENTS_READ')
  // Sandbox uses its existing test dashboard session. Production prompts the seller to choose an account.
  url.searchParams.set('session',config.environment==='sandbox'?'true':'false')
  url.searchParams.set('state',state)
  url.searchParams.set('redirect_uri',config.redirectUri)
  return url.href
}

async function jsonResponse(response:Response):Promise<Record<string,unknown>> {
  if (!response.ok) {
    const retry=response.headers.get('retry-after'), seconds=retry && /^\d{1,5}$/.test(retry) ? Number(retry) : undefined
    throw new SquareProviderError(response.status === 429 ? 'rate_limited' : response.status === 400 || response.status === 401 || response.status === 403 ? 'rejected' : 'unavailable', seconds !== undefined && seconds <= 86400 ? seconds : undefined)
  }
  if (!/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') ?? '')) throw new SquareProviderError('invalid_response')
  const reader = response.body?.getReader()
  if (!reader) throw new SquareProviderError('invalid_response')
  const chunks:Uint8Array[] = []; let size = 0
  try {
    while (true) {
      const {done,value} = await reader.read(); if (done) break
      size += value.byteLength
      if (size > 2_000_000) { await reader.cancel(); throw new SquareProviderError('invalid_response') }
      chunks.push(value)
    }
    const bytes = new Uint8Array(size); let offset = 0
    for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.byteLength }
    const parsed:unknown = JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(bytes))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    return parsed as Record<string,unknown>
  } catch (error) { if (error instanceof SquareProviderError) throw error; throw new SquareProviderError('invalid_response') }
  finally { reader.releaseLock() }
}
async function call(fetcher:typeof fetch, url:string, init:RequestInit):Promise<Record<string,unknown>> {
  let response:Response
  try { response = await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(15_000)}) }
  catch { throw new SquareProviderError('unavailable') }
  return jsonResponse(response)
}
function tokenResponse(value:Record<string,unknown>):SquareToken {
  if (!bounded(value.access_token,1024) || !bounded(value.refresh_token,1024) || !bounded(value.merchant_id,191) || !validTime(value.expires_at) || value.token_type !== 'bearer') throw new SquareProviderError('invalid_response')
  return { accessToken:value.access_token,refreshToken:value.refresh_token,merchantId:value.merchant_id,expiresAt:value.expires_at as string }
}
/** Call only after the stored, single-use state is verified and claimed. */
export async function squareExchangeCode(config:SquareConfig, code:string, fetcher:typeof fetch = fetch):Promise<SquareToken> {
  validateConfig(config)
  if (!bounded(code,1024)) throw new SquareProviderError('rejected')
  const result = await call(fetcher,`${origin(config.environment)}/oauth2/token`,{method:'POST',headers:{'Content-Type':'application/json','Square-Version':version},body:JSON.stringify({client_id:config.clientId,client_secret:config.clientSecret,code,grant_type:'authorization_code',redirect_uri:config.redirectUri})})
  return tokenResponse(result)
}

/** The caller must serialize refreshes and persist the new encrypted token
 * before using it. An ambiguous transport failure requires reconciliation. */
export async function squareRefreshToken(config:SquareConfig, refreshToken:string, merchantId:string, fetcher:typeof fetch = fetch):Promise<SquareToken> {
  validateConfig(config)
  if (!bounded(refreshToken,1024) || !bounded(merchantId,191)) throw new SquareProviderError('configuration')
  const result = await call(fetcher,`${origin(config.environment)}/oauth2/token`,{method:'POST',headers:{'Content-Type':'application/json','Square-Version':version},body:JSON.stringify({client_id:config.clientId,client_secret:config.clientSecret,refresh_token:refreshToken,grant_type:'refresh_token',redirect_uri:config.redirectUri})})
  const token=tokenResponse(result)
  if (token.merchantId !== merchantId) throw new SquareProviderError('invalid_response')
  return token
}

/** Confirm the issued token belongs to the expected app and merchant and has
 * the permissions required by the read-only import before linking it. */
export async function squareTokenStatus(config:SquareConfig, token:SquareToken, fetcher:typeof fetch = fetch):Promise<{scopes:string[]}> {
  validateConfig(config)
  if (!bounded(token.accessToken,1024) || !bounded(token.merchantId,191)) throw new SquareProviderError('configuration')
  const result=await call(fetcher,`${origin(config.environment)}/oauth2/token/status`,{method:'POST',headers:{Authorization:`Bearer ${token.accessToken}`,'Content-Type':'application/json','Square-Version':version}})
  if ((result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length)) || result.client_id !== config.clientId || result.merchant_id !== token.merchantId || !Array.isArray(result.scopes) || result.scopes.length>100 || result.scopes.some(scope=>!bounded(scope,100)) || new Set(result.scopes).size!==result.scopes.length || !result.scopes.includes('PAYMENTS_READ') || !result.scopes.includes('MERCHANT_PROFILE_READ') || !validTime(result.expires_at) || squareTimestampNanos(result.expires_at)!==squareTimestampNanos(token.expiresAt)) throw new SquareProviderError('invalid_response')
  return {scopes:result.scopes as string[]}
}

/** Revoking an authorization affects every token for this app and merchant.
 * Call only after an owner explicitly requests that full provider action, and
 * record an unknown outcome if the response is lost. */
export async function squareRevokeAuthorization(config:SquareConfig, accessToken:string, fetcher:typeof fetch = fetch):Promise<void> {
  validateConfig(config)
  if (!bounded(accessToken,1024)) throw new SquareProviderError('configuration')
  const result=await call(fetcher,`${origin(config.environment)}/oauth2/revoke`,{method:'POST',headers:{Authorization:`Client ${config.clientSecret}`,'Content-Type':'application/json','Square-Version':version},body:JSON.stringify({client_id:config.clientId,access_token:accessToken,revoke_only_access_token:false})})
  if (result.success!==true || (result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))) throw new SquareProviderError('invalid_response')
}

/** Merchant-scoped revocation also works when an access-token refresh had an
 * unknown outcome. It terminates every authorization token for this app and
 * merchant, so only an explicit owner action may invoke it. */
export async function squareRevokeMerchantAuthorization(config:SquareConfig, merchantId:string, fetcher:typeof fetch = fetch):Promise<void> {
  validateConfig(config)
  if (!bounded(merchantId,191)) throw new SquareProviderError('configuration')
  const result=await call(fetcher,`${origin(config.environment)}/oauth2/revoke`,{method:'POST',headers:{Authorization:`Client ${config.clientSecret}`,'Content-Type':'application/json','Square-Version':version},body:JSON.stringify({client_id:config.clientId,merchant_id:merchantId,revoke_only_access_token:false})})
  if (result.success!==true || (result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))) throw new SquareProviderError('invalid_response')
}

const validTime = (value:unknown):value is string => { try { squareTimestampNanos(value); return true } catch { return false } }
function object(value:unknown):Record<string,unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SquareProviderError('invalid_response'); return value as Record<string,unknown> }
function money(value:unknown):{ amount:number; currency:string } {
  const v=object(value)
  if (!Number.isSafeInteger(v.amount) || (v.amount as number) < 0 || typeof v.currency !== 'string' || !/^[A-Z]{3}$/.test(v.currency)) throw new SquareProviderError('invalid_response')
  return {amount:v.amount as number,currency:v.currency}
}
function payment(value:unknown):SquarePayment {
  const v=object(value), total=money(v.total_money), base=money(v.amount_money)
  const tip=v.tip_money == null ? {amount:0,currency:total.currency} : money(v.tip_money)
  const reported=v.refunded_money == null ? null : money(v.refunded_money)
  if (!bounded(v.id,192) || !['APPROVED','PENDING','COMPLETED','CANCELED','FAILED'].includes(v.status as string) || !validTime(v.created_at) || !validTime(v.updated_at) || (v.customer_id != null && !bounded(v.customer_id,192)) || base.currency !== total.currency || tip.currency !== total.currency || base.amount + tip.amount !== total.amount || (reported && (reported.currency !== total.currency || reported.amount > total.amount))) throw new SquareProviderError('invalid_response')
  return { id:v.id,status:v.status as SquarePayment['status'],amount:total.amount,baseAmount:base.amount,tipAmount:tip.amount,reportedRefundedAmount:reported?.amount ?? null,currency:total.currency,createdAt:v.created_at,updatedAt:v.updated_at,customerId:(v.customer_id as string | null | undefined) ?? null }
}
function refund(value:unknown):SquareRefund {
  const v=object(value), amount=money(v.amount_money)
  if (!bounded(v.id,255) || !['PENDING','COMPLETED','REJECTED','FAILED'].includes(v.status as string) || !validTime(v.created_at) || !validTime(v.updated_at) || (v.payment_id != null && !bounded(v.payment_id,192))) throw new SquareProviderError('invalid_response')
  return { id:v.id,paymentId:(v.payment_id as string | null | undefined) ?? null,status:v.status as SquareRefund['status'],...amount,createdAt:v.created_at,updatedAt:v.updated_at }
}
/** One bounded page at a time; persist the provider cursor and reconcile all
 * pages. A returned page is not proof the eventually consistent feed is fresh. */
export async function squareListPage<T extends 'payments'|'refunds'>(config:SquareConfig, accessToken:string, kind:T, options:{beginTime:string;endTime:string;locationId:string;updatedBeginTime?:string;updatedEndTime?:string;cursor?:string}, fetcher:typeof fetch = fetch):Promise<SquarePage<T extends 'payments' ? SquarePayment : SquareRefund>> {
  validateConfig(config)
  if (!bounded(accessToken,1024) || !bounded(options.locationId,192) || !['payments','refunds'].includes(kind) || !validTime(options.beginTime) || !validTime(options.endTime) || squareTimestampNanos(options.endTime) <= squareTimestampNanos(options.beginTime) || (options.cursor !== undefined && !bounded(options.cursor,2048))) throw new SquareProviderError('configuration')
  if ((options.updatedBeginTime === undefined) !== (options.updatedEndTime === undefined) || (options.updatedBeginTime !== undefined && (!validTime(options.updatedBeginTime) || !validTime(options.updatedEndTime) || squareTimestampNanos(options.updatedEndTime) <= squareTimestampNanos(options.updatedBeginTime)))) throw new SquareProviderError('configuration')
  const url = new URL(`/v2/${kind}`,origin(config.environment))
  url.searchParams.set('begin_time',options.beginTime); url.searchParams.set('end_time',options.endTime); url.searchParams.set('limit','100'); url.searchParams.set('location_id',options.locationId)
  if (options.updatedBeginTime && options.updatedEndTime) { url.searchParams.set('updated_at_begin_time',options.updatedBeginTime); url.searchParams.set('updated_at_end_time',options.updatedEndTime) }
  if (options.cursor) url.searchParams.set('cursor',options.cursor)
  const result = await call(fetcher,url.href,{method:'GET',headers:{Authorization:`Bearer ${accessToken}`,'Square-Version':version,Accept:'application/json'}})
  if (result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length)) throw new SquareProviderError('invalid_response')
  const items = result[kind] ?? []
  if (!Array.isArray(items) || items.length > 100 || (result.cursor != null && result.cursor !== '' && !bounded(result.cursor,2048))) throw new SquareProviderError('invalid_response')
  return { items:items.map(item => kind === 'payments' ? payment(item) : refund(item)) as (T extends 'payments' ? SquarePayment : SquareRefund)[], cursor:(result.cursor as string | undefined) || null }
}

/** Includes inactive locations so historical activity is not silently skipped. */
export async function squareLocations(config:SquareConfig, accessToken:string, fetcher:typeof fetch = fetch):Promise<{id:string;name:string;status:'ACTIVE'|'INACTIVE'}[]> {
  validateConfig(config)
  if (!bounded(accessToken,1024)) throw new SquareProviderError('configuration')
  const result = await call(fetcher,`${origin(config.environment)}/v2/locations`,{method:'GET',headers:{Authorization:`Bearer ${accessToken}`,'Square-Version':version,Accept:'application/json'}})
  if ((result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length)) || !Array.isArray(result.locations) || result.locations.length > 10000) throw new SquareProviderError('invalid_response')
  const seen = new Set<string>()
  return result.locations.map(item=>{
    const v=object(item)
    if (!bounded(v.id,192) || !bounded(v.name,200) || !['ACTIVE','INACTIVE'].includes(v.status as string) || seen.has(v.id)) throw new SquareProviderError('invalid_response')
    seen.add(v.id)
    return {id:v.id,name:v.name,status:v.status as 'ACTIVE'|'INACTIVE'}
  })
}
