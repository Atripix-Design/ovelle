import { encodeBase64Url } from '../domain/base64url'
import type { SquareEnvironment, SquareToken } from './square'
import { squareTimestampNanos } from './square-time'

export type SquareVaultContext = Readonly<{ organizationId:string; merchantId:string; environment:SquareEnvironment; keyVersion:string }>
const text = new TextEncoder(), decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:false})
function contextData(context:SquareVaultContext):Uint8Array {
  if (![context.organizationId,context.merchantId,context.keyVersion].every(value=>typeof value === 'string' && value.length > 0 && value.length <= 200 && !/\p{Cc}/u.test(value)) || !['sandbox','production'].includes(context.environment)) throw new Error('Invalid Square vault context')
  return text.encode(JSON.stringify(['ovelle-square-token-v1',context.organizationId,context.merchantId,context.environment,context.keyVersion]))
}
async function key(value:Uint8Array):Promise<CryptoKey> {
  if (!(value instanceof Uint8Array) || value.length !== 32) throw new Error('Invalid Square vault key')
  return crypto.subtle.importKey('raw',Uint8Array.from(value),'AES-GCM',false,['encrypt','decrypt'])
}
function validToken(value:unknown, context:SquareVaultContext):value is SquareToken {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v=value as Record<string,unknown>
  try { squareTimestampNanos(v.expiresAt) } catch { return false }
  return Object.keys(v).sort().join(',') === 'accessToken,expiresAt,merchantId,refreshToken' &&
    v.merchantId === context.merchantId && [v.accessToken,v.refreshToken].every(item=>typeof item === 'string' && item.length > 0 && item.length <= 1024 && !/\p{Cc}/u.test(item)) &&
    typeof v.expiresAt === 'string'
}
/** Bind ciphertext to organization, provider account, environment and key
 * version so a copied database row cannot be replayed under a different owner. */
export async function sealSquareToken(token:SquareToken, keyMaterial:Uint8Array, context:SquareVaultContext):Promise<string> {
  const aad=contextData(context), secret=await key(keyMaterial)
  if (!validToken(token,context)) throw new Error('Invalid Square token')
  const nonce=crypto.getRandomValues(new Uint8Array(12))
  const encrypted=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad},secret,text.encode(JSON.stringify(token))))
  const envelope=new Uint8Array(nonce.length+encrypted.length); envelope.set(nonce); envelope.set(encrypted,nonce.length)
  return encodeBase64Url(envelope)
}
/** Never return corrupted, substituted or noncanonical token material. */
export async function openSquareToken(envelope:string, keyMaterial:Uint8Array, context:SquareVaultContext):Promise<SquareToken> {
  const aad=contextData(context), secret=await key(keyMaterial)
  try {
    if (typeof envelope !== 'string' || envelope.length < 40 || envelope.length > 6000 || !/^[A-Za-z0-9_-]+$/.test(envelope)) throw new Error()
    const bytes=Uint8Array.from(atob(envelope.replaceAll('-','+').replaceAll('_','/')+'='.repeat((4-envelope.length%4)%4)), c=>c.charCodeAt(0))
    if (encodeBase64Url(bytes) !== envelope || bytes.length < 29) throw new Error()
    const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:aad},secret,bytes.slice(12))
    const token:unknown=JSON.parse(decoder.decode(clear))
    if (!validToken(token,context)) throw new Error()
    return token
  } catch { throw new Error('Square token unavailable') }
}
