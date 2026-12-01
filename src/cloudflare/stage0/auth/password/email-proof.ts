import { secretDigest, secretMac, secretPattern, randomSecret } from '../secrets'
import { Stage0Error } from '../../errors'

type Flow = 'signup' | 'reset'
type Binding = { token: string; binding: string }
export const isPasswordCode = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{6}$/.test(value)

export function newPasswordEmailProof(delivery: 'link' | 'code' = 'link'): string {
  if (delivery === 'link') return randomSecret()
  const sample = new Uint32Array(1)
  // Rejection sampling keeps every six-digit value equally likely.
  do { crypto.getRandomValues(sample) } while (sample[0] >= 4_294_000_000)
  return String(sample[0] % 1_000_000).padStart(6, '0')
}

export async function passwordEmailProofDigest(flow: Flow, browser: Binding, contact: string, key: Uint8Array): Promise<string> {
  if (typeof contact === 'string' && secretPattern.test(contact)) return secretDigest(contact)
  if (!isPasswordCode(contact)) throw new Stage0Error('invalid_input')
  // The digest includes a server key and the originating browser binding.
  return secretDigest(await secretMac(key, ['ovelle:password-email-code:v1', flow, browser.token, browser.binding, contact]))
}
