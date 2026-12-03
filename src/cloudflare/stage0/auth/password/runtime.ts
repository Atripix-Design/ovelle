import { encodeBase64Url } from '../../domain/base64url'
import { validOpaqueValue, validateOpaqueSetup } from './proof'
import type { SignupOpaqueServer } from './signup-credential'

export type PasswordRuntime = { environment: 'development' | 'production'; setup: { id: string; secret: string }; ticketKey: Uint8Array; server: SignupOpaqueServer }

/** Called only by a fixed hosted entry point. OPAQUE setup is durable credential
 * authority and requires a tested, protected backup before production use. */
async function passwordRuntime(env: Record<string, unknown>, environment: PasswordRuntime['environment']): Promise<PasswordRuntime | undefined> {
  if (env.APP_ENV !== environment || env.AUTH_PASSWORD_ENABLED !== 'true') return undefined
  try {
    if (typeof env.AUTH_OPAQUE_SETUP_ID !== 'string' || !validOpaqueValue(env.AUTH_OPAQUE_SETUP, 171)
      || typeof env.AUTH_OPAQUE_TICKET_KEY !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(env.AUTH_OPAQUE_TICKET_KEY)
      || env.AUTH_OPAQUE_TICKET_KEY === env.AUTH_ADMISSION_KEY
      || (environment === 'production' && ['GIVING_SQUARE_VAULT_KEY', 'GIVING_STRIPE_VAULT_KEY', 'GIVING_JUSTGIVING_VAULT_KEY'].some(name => env[name] === env.AUTH_OPAQUE_TICKET_KEY))) return undefined
    const setup = { id: env.AUTH_OPAQUE_SETUP_ID, secret: env.AUTH_OPAQUE_SETUP }
    validateOpaqueSetup(setup)
    const ticketKey = Uint8Array.from(atob(env.AUTH_OPAQUE_TICKET_KEY.replaceAll('-', '+').replaceAll('_', '/') + '='), char => char.charCodeAt(0))
    if (ticketKey.length !== 32 || encodeBase64Url(ticketKey) !== env.AUTH_OPAQUE_TICKET_KEY) return undefined
    const { ready, server } = await import('./vendor/opaque.mjs')
    await ready
    if (!validOpaqueValue(server.getPublicKey(setup.secret), 43)) return undefined
    return { environment, setup, ticketKey, server }
  } catch { return undefined }
}

export const developmentPasswordRuntime = (env: Record<string, unknown>) => passwordRuntime(env, 'development')
export const productionPasswordRuntime = (env: Record<string, unknown>) => passwordRuntime(env, 'production')
