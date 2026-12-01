/** JustGiving Data uses Blackbaud's confidential OAuth flow. Marketplace app
 * connection and individual user consent are separate provider prerequisites. */
import { projectJustGivingReport } from './justgiving-projection'

export type JustGivingConfig=Readonly<{clientId:string;clientSecret:string;subscriptionKey:string;redirectUri:string;realm:'staging'|'production';host:'development'|'production'}>
export type JustGivingToken={accessToken:string;refreshToken:string;userId:string;environmentId:string;expiresIn:number}
export class JustGivingProviderError extends Error {constructor(readonly kind:'configuration'|'unavailable'|'rejected'|'rate_limited'|'invalid_response',readonly retryAfterSeconds?:number){super(`JustGiving ${kind}`)}}
const bounded=(value:unknown,max:number):value is string=>typeof value==='string' && value.length>0 && value.length<=max && !/\p{Cc}/u.test(value)
function validate(config:JustGivingConfig) {
  if(!bounded(config.clientId,191) || !/^[A-Za-z0-9-]+$/.test(config.clientId) || !bounded(config.clientSecret,1024) || !/^[\x21-\x7e]+$/.test(config.clientSecret) || config.clientSecret.includes(':') || !bounded(config.subscriptionKey,1024) || !['staging','production'].includes(config.realm) || !['development','production'].includes(config.host) || config.redirectUri!==(config.host==='development'?'https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback':'https://ovelle.org/api/v1/giving/connections/justgiving/callback') || (config.host==='production' && config.realm!=='production'))throw new JustGivingProviderError('configuration')
}
export function justGivingAuthorizationUrl(config:JustGivingConfig,state:string):string {
  validate(config)
  if(!/^[A-Za-z0-9_-]{43}$/.test(state))throw new JustGivingProviderError('configuration')
  const url=new URL('https://app.blackbaud.com/oauth/authorize')
  url.searchParams.set('client_id',config.clientId);url.searchParams.set('redirect_uri',config.redirectUri);url.searchParams.set('response_type','code');url.searchParams.set('state',state)
  return url.href
}
async function call(fetcher:typeof fetch,url:string,init:RequestInit):Promise<Record<string,unknown>> {
  let response:Response
  try {response=await fetcher(url,{...init,redirect:'error',signal:AbortSignal.timeout(15_000)})}catch{throw new JustGivingProviderError('unavailable')}
  if(!response.ok){const value=response.headers.get('retry-after'),seconds=value && /^\d{1,5}$/.test(value)?Number(value):undefined;throw new JustGivingProviderError(response.status===429 || (response.status===403 && value!==null)?'rate_limited':[400,401,403].includes(response.status)?'rejected':'unavailable',seconds!==undefined && seconds<=86400?seconds:undefined)}
  if(!/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type')??'') || !response.body)throw new JustGivingProviderError('invalid_response')
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0
  try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2_000_000){await reader.cancel();throw new JustGivingProviderError('invalid_response')}chunks.push(value)}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(bytes));if(!value || typeof value!=='object' || Array.isArray(value))throw new Error();return value as Record<string,unknown>
  }catch(error){if(error instanceof JustGivingProviderError)throw error;throw new JustGivingProviderError('invalid_response')}finally{reader.releaseLock()}
}
function token(value:Record<string,unknown>):JustGivingToken {
  if(!bounded(value.access_token,4096) || !bounded(value.refresh_token,4096) || !bounded(value.user_id,200) || !bounded(value.environment_id,200) || typeof value.token_type!=='string' || value.token_type.toLowerCase()!=='bearer' || !Number.isSafeInteger(value.expires_in) || (value.expires_in as number)<1 || (value.expires_in as number)>86400)throw new JustGivingProviderError('invalid_response')
  return {accessToken:value.access_token,refreshToken:value.refresh_token,userId:value.user_id,environmentId:value.environment_id,expiresIn:value.expires_in as number}
}
async function tokenRequest(config:JustGivingConfig,fields:URLSearchParams,fetcher:typeof fetch):Promise<JustGivingToken> {
  validate(config)
  const result=await call(fetcher,'https://oauth2.sky.blackbaud.com/token',{method:'POST',headers:{Authorization:`Basic ${btoa(config.clientId+':'+config.clientSecret)}`,'Content-Type':'application/x-www-form-urlencoded'},body:fields.toString()})
  return token(result)
}
/** The caller must atomically claim and verify the one-use state first. */
export async function justGivingExchangeCode(config:JustGivingConfig,code:string,fetcher:typeof fetch=fetch):Promise<JustGivingToken> {
  if(!bounded(code,4096))throw new JustGivingProviderError('configuration')
  return tokenRequest(config,new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:config.redirectUri}),fetcher)
}
/** Refresh is single-use per user and environment. Persist the new encrypted
 * result before any other call; an ambiguous outcome must never be retried. */
export async function justGivingRefreshToken(config:JustGivingConfig,refreshToken:string,userId:string,environmentId:string,fetcher:typeof fetch=fetch):Promise<JustGivingToken> {
  if(!bounded(refreshToken,4096) || !bounded(userId,200) || !bounded(environmentId,200))throw new JustGivingProviderError('configuration')
  const next=await tokenRequest(config,new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken}),fetcher)
  if(next.userId!==userId || next.environmentId!==environmentId || next.refreshToken===refreshToken)throw new JustGivingProviderError('invalid_response')
  return next
}

/** A bounded report read, with no pagination assumed and no raw donor data
 * returned. An oversized or unexpected response fails rather than looking
 * complete. Blackbaud labels this operation PREVIEW and staging must be tested. */
export async function justGivingDonationReport(config:JustGivingConfig,accessToken:string,window:{start:number;end:number;now:number},fetcher:typeof fetch=fetch) {
  validate(config)
  if(!bounded(accessToken,4096) || ![window.start,window.end,window.now].every(Number.isSafeInteger) || window.start<0 || window.now>8_640_000_000_000_000 || window.end<=window.start || window.end>window.now || window.end-window.start>89*86_400_000)throw new JustGivingProviderError('configuration')
  const start=new Date(window.start).toISOString(),end=new Date(window.end).toISOString()
  const url=`https://api.sky.blackbaud.com/jg/data/v1/charity/donations/${encodeURIComponent(start)}/${encodeURIComponent(end)}`
  let response:Response
  try {response=await fetcher(url,{method:'GET',headers:{Authorization:`Bearer ${accessToken}`,'Bb-Api-Subscription-Key':config.subscriptionKey,'JustGiving-Realm':config.realm==='staging'?'Staging':'Production',Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15_000)})}catch{throw new JustGivingProviderError('unavailable')}
  if(!response.ok){const value=response.headers.get('retry-after'),seconds=value && /^\d{1,5}$/.test(value)?Number(value):undefined;throw new JustGivingProviderError(response.status===429 || (response.status===403 && value!==null)?'rate_limited':[400,401,403].includes(response.status)?'rejected':'unavailable',seconds!==undefined && seconds<=86400?seconds:undefined)}
  if(!/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type')??'') || !response.body)throw new JustGivingProviderError('invalid_response')
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2_000_000){await reader.cancel();throw new Error('too large')}chunks.push(value)}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    return projectJustGivingReport(JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(bytes)))
  }catch{throw new JustGivingProviderError('invalid_response')}finally{reader.releaseLock()}
}
