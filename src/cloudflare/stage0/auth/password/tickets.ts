import { encodeBase64Url } from '../../domain/base64url'
import { Stage0Error } from '../../errors'

type Purpose = 'registration' | 'login' | 'signup' | 'reset'
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
async function importKey(value: Uint8Array): Promise<CryptoKey> {
  if (!(value instanceof Uint8Array) || value.byteLength !== 32) throw new Stage0Error('configuration')
  return crypto.subtle.importKey('raw', Uint8Array.from(value), 'AES-GCM', false, ['encrypt', 'decrypt'])
}
const aad = (purpose: Purpose) => encoder.encode(`ovelle:opaque-${purpose}-proof:v1`)
/** A random 96-bit nonce and separate purpose-specific AAD protect ephemeral
 * server state. Key lifetime, shared storage and rotation are deployment gates. */
export async function sealPasswordTicket(value: object, keyMaterial: Uint8Array, purpose: Purpose): Promise<string> {
  const nonce = crypto.getRandomValues(new Uint8Array(12)), key = await importKey(keyMaterial)
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad(purpose) }, key, encoder.encode(JSON.stringify(value))))
  const ticket = new Uint8Array(nonce.length + sealed.length); ticket.set(nonce); ticket.set(sealed, nonce.length)
  return encodeBase64Url(ticket)
}
export async function openPasswordTicket(ticket: string, keyMaterial: Uint8Array, purpose: Purpose): Promise<unknown> {
  if (typeof ticket !== 'string' || ticket.length < 40 || ticket.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(ticket)) throw new Stage0Error('unauthenticated')
  const key = await importKey(keyMaterial)
  try {
    const bytes = Uint8Array.from(atob(ticket.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - ticket.length % 4) % 4)), c => c.charCodeAt(0))
    if (encodeBase64Url(bytes) !== ticket) throw new Error()
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad(purpose) }, key, bytes.slice(12))
    return JSON.parse(decoder.decode(clear)) as unknown
  } catch { throw new Stage0Error('unauthenticated') }
}
