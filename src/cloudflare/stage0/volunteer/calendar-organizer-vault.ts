import { encodeBase64Url } from '../domain/base64url'
import { Stage0Error } from '../errors'

export type CalendarGrantVault = Readonly<{ keyVersion: string; keyMaterial: Uint8Array }>
type GrantToken = { accessToken: string; refreshToken: string }
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export function isCalendarGrantToken(value: unknown): value is GrantToken {
  if (!value || typeof value !== 'object' || !('accessToken' in value) || !('refreshToken' in value)) return false
  return [value.accessToken, value.refreshToken].every(token => typeof token === 'string' && token.length > 0
    && token.length <= 8192 && !/[^\x21-\x7e]/u.test(token))
}

async function key(vault: CalendarGrantVault) {
  if (!(vault.keyMaterial instanceof Uint8Array) || vault.keyMaterial.length !== 32
    || typeof vault.keyVersion !== 'string' || !vault.keyVersion || vault.keyVersion.length > 200) throw new Stage0Error('configuration')
  return crypto.subtle.importKey('raw', Uint8Array.from(vault.keyMaterial), 'AES-GCM', false, ['encrypt', 'decrypt'])
}

function associatedData(purpose: 'pending-grant' | 'organizer-credential', vault: CalendarGrantVault, selectors: readonly (string | number)[]) {
  return encoder.encode(JSON.stringify([`ovelle:calendar-${purpose}:v1`, vault.keyVersion, ...selectors]))
}

async function seal(plaintext: string, additionalData: Uint8Array, vault: CalendarGrantVault) {
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData },
    await key(vault),
    encoder.encode(plaintext),
  ))
  const envelope = new Uint8Array(nonce.length + ciphertext.length)
  envelope.set(nonce)
  envelope.set(ciphertext, nonce.length)
  return encodeBase64Url(envelope)
}

export function sealCalendarGrant(token: GrantToken, vault: CalendarGrantVault, selectors: readonly (string | number)[]) {
  return seal(JSON.stringify({ accessToken: token.accessToken, refreshToken: token.refreshToken }),
    associatedData('pending-grant', vault, selectors), vault)
}

export function sealCalendarOrganizerCredential(refreshToken: string, vault: CalendarGrantVault, selectors: readonly (string | number)[]) {
  return seal(JSON.stringify({ refreshToken }), associatedData('organizer-credential', vault, selectors), vault)
}

export async function openCalendarGrant(envelope: string, vault: CalendarGrantVault, selectors: readonly (string | number)[]) {
  const secret = await key(vault)
  try {
    if (!/^[A-Za-z0-9_-]{40,48000}$/.test(envelope)) throw new Error()
    const bytes = Uint8Array.from(atob(envelope.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
    if (encodeBase64Url(bytes) !== envelope) throw new Error()
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: associatedData('pending-grant', vault, selectors) }, secret, bytes.slice(12),
    )
    const decoded: unknown = JSON.parse(decoder.decode(plaintext))
    if (!isCalendarGrantToken(decoded)) throw new Error()
    return decoded
  } catch { throw new Stage0Error('unauthenticated') }
}
