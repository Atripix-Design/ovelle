import { encodeBase64Url } from '../domain/base64url'
import type { JustGivingToken } from './justgiving'

export type JustGivingVaultContext=Readonly<{organizationId:string;userId:string;environmentId:string;realm:'staging'|'production';keyVersion:string}>
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:false})
function aad(context:JustGivingVaultContext):Uint8Array {
  if(![context.organizationId,context.userId,context.environmentId,context.keyVersion].every(value=>typeof value==='string' && value.length>0 && value.length<=200 && !/\p{Cc}/u.test(value)) || !['staging','production'].includes(context.realm))throw new Error('Invalid JustGiving vault context')
  return encoder.encode(JSON.stringify(['ovelle-justgiving-token-v1',context.organizationId,context.userId,context.environmentId,context.realm,context.keyVersion]))
}
async function key(value:Uint8Array):Promise<CryptoKey>{if(!(value instanceof Uint8Array) || value.length!==32)throw new Error('Invalid JustGiving vault key');return crypto.subtle.importKey('raw',Uint8Array.from(value),'AES-GCM',false,['encrypt','decrypt'])}
function validToken(value:unknown,context:JustGivingVaultContext):value is JustGivingToken {
  if(!value || typeof value!=='object' || Array.isArray(value))return false
  const v=value as Record<string,unknown>
  return Object.keys(v).sort().join(',')==='accessToken,environmentId,expiresIn,refreshToken,userId' && v.userId===context.userId && v.environmentId===context.environmentId && Number.isSafeInteger(v.expiresIn) && (v.expiresIn as number)>=1 && (v.expiresIn as number)<=86400 && [v.accessToken,v.refreshToken].every(item=>typeof item==='string' && item.length>0 && item.length<=4096 && !/\p{Cc}/u.test(item))
}
export async function sealJustGivingToken(token:JustGivingToken,keyMaterial:Uint8Array,context:JustGivingVaultContext):Promise<string> {
  const additionalData=aad(context),secret=await key(keyMaterial);if(!validToken(token,context))throw new Error('Invalid JustGiving token')
  const nonce=crypto.getRandomValues(new Uint8Array(12)),ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData},secret,encoder.encode(JSON.stringify(token))))
  const envelope=new Uint8Array(nonce.length+ciphertext.length);envelope.set(nonce);envelope.set(ciphertext,nonce.length);return encodeBase64Url(envelope)
}
export async function openJustGivingToken(envelope:string,keyMaterial:Uint8Array,context:JustGivingVaultContext):Promise<JustGivingToken> {
  const additionalData=aad(context),secret=await key(keyMaterial)
  try {
    if(typeof envelope!=='string' || envelope.length<40 || envelope.length>24000 || !/^[A-Za-z0-9_-]+$/.test(envelope))throw new Error()
    const bytes=Uint8Array.from(atob(envelope.replaceAll('-','+').replaceAll('_','/')+'='.repeat((4-envelope.length%4)%4)),character=>character.charCodeAt(0))
    if(encodeBase64Url(bytes)!==envelope || bytes.length<29)throw new Error()
    const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData},secret,bytes.slice(12)),result:unknown=JSON.parse(decoder.decode(clear))
    if(!validToken(result,context))throw new Error();return result
  }catch{throw new Error('JustGiving token unavailable')}
}
