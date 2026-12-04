import { encodeBase64Url } from '../domain/base64url'
import { Stage0Error } from '../errors'
import type { Stage0Config } from '../config'
import type { VerifiedCalendarOrganizer } from './calendar-organizer'

export type CalendarGrantVault = Readonly<{ keyVersion: string; keyMaterial: Uint8Array }>
type GrantToken = { accessToken: string; refreshToken: string }
export type OrganizerCredential = { refreshToken: string; access?: { token: string; expiresAt: number } }
type CredentialIdentity = { identityId: string; identityVersion: number; identityConnectionVersion: number }
export type OrganizerCredentialBinding = VerifiedCalendarOrganizer & CredentialIdentity & { clientId: string; configurationVersion: number; epoch: number }
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export function isCalendarGrantToken(value: unknown): value is GrantToken {
  if (!value || typeof value !== 'object' || !('accessToken' in value) || !('refreshToken' in value)) return false
  return [value.accessToken, value.refreshToken].every(isCalendarToken)
}
export const isCalendarToken = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[^\x21-\x7e]/u.test(value)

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

function credentialSelectors(config: Pick<Stage0Config, 'environment' | 'origin'>, row: OrganizerCredentialBinding, version: number) {
  return [config.environment, config.origin, row.organizationId, row.accountId, row.provider, row.clientId, row.configurationVersion,
    row.calendarId, row.connectionId, row.epoch, row.identityId, row.identityVersion, row.identityConnectionVersion, version]
}

export function sealCalendarOrganizerCredential(credential: OrganizerCredential, vault: CalendarGrantVault,
  config: Pick<Stage0Config, 'environment' | 'origin'>, row: OrganizerCredentialBinding, version: number) {
  return seal(JSON.stringify(credential), associatedData('organizer-credential', vault, credentialSelectors(config, row, version)), vault)
}

export async function openCalendarOrganizerCredential(envelope: string, vault: CalendarGrantVault,
  config: Pick<Stage0Config, 'environment' | 'origin'>, row: OrganizerCredentialBinding, version: number): Promise<OrganizerCredential> {
  const value = await open(envelope, vault, associatedData('organizer-credential', vault, credentialSelectors(config, row, version)))
  if (!value || typeof value !== 'object' || !('refreshToken' in value) || !isCalendarToken(value.refreshToken)) throw new Stage0Error('unauthenticated')
  if (!('access' in value)) return { refreshToken: value.refreshToken }
  const access = value.access
  if (!access || typeof access !== 'object' || !('token' in access) || !isCalendarToken(access.token)
    || !('expiresAt' in access) || typeof access.expiresAt !== 'number' || !Number.isSafeInteger(access.expiresAt)) throw new Stage0Error('unauthenticated')
  return { refreshToken: value.refreshToken, access: { token: access.token, expiresAt: access.expiresAt } }
}

export async function openCalendarGrant(envelope: string, vault: CalendarGrantVault, selectors: readonly (string | number)[]) {
  const value = await open(envelope, vault, associatedData('pending-grant', vault, selectors))
  if (!isCalendarGrantToken(value)) throw new Stage0Error('unauthenticated')
  return value
}

async function open(envelope: string, vault: CalendarGrantVault, additionalData: Uint8Array): Promise<unknown> {
  const secret = await key(vault)
  try {
    if (!/^[A-Za-z0-9_-]{40,48000}$/.test(envelope)) throw new Error()
    const bytes = Uint8Array.from(atob(envelope.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
    if (encodeBase64Url(bytes) !== envelope) throw new Error()
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData }, secret, bytes.slice(12),
    )
    return JSON.parse(decoder.decode(plaintext))
  } catch { throw new Stage0Error('unauthenticated') }
}
