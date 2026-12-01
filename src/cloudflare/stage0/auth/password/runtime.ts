import { encodeBase64Url } from '../../domain/base64url'
import { validOpaqueValue, validateOpaqueSetup } from './proof'
import type { SignupOpaqueServer } from './signup-credential'

/** Development composition only. Invalid or missing configuration disables the
 * capability; it never changes existing social or SSO routes. Setup is durable
 * credential authority and must have a tested, protected backup before enabling.
 */
export async function developmentPasswordRuntime(env: Record<string, unknown>): Promise<{ setup: { id: string; secret: string }; ticketKey: Uint8Array; server: SignupOpaqueServer } | undefined> {
  if (env.APP_ENV !== 'development' || env.AUTH_PASSWORD_ENABLED !== 'true') return undefined
  try {
    if (typeof env.AUTH_OPAQUE_SETUP_ID !== 'string' || !validOpaqueValue(env.AUTH_OPAQUE_SETUP, 171)
      || typeof env.AUTH_OPAQUE_TICKET_KEY !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(env.AUTH_OPAQUE_TICKET_KEY)
      || env.AUTH_OPAQUE_TICKET_KEY === env.AUTH_ADMISSION_KEY) return undefined
    const setup = { id: env.AUTH_OPAQUE_SETUP_ID, secret: env.AUTH_OPAQUE_SETUP }
    validateOpaqueSetup(setup)
    const ticketKey = Uint8Array.from(atob(env.AUTH_OPAQUE_TICKET_KEY.replaceAll('-', '+').replaceAll('_', '/') + '='), char => char.charCodeAt(0))
    if (ticketKey.length !== 32 || encodeBase64Url(ticketKey) !== env.AUTH_OPAQUE_TICKET_KEY) return undefined
    const { ready, server } = await import('./vendor/opaque.mjs')
    await ready
    if (!validOpaqueValue(server.getPublicKey(setup.secret), 43)) return undefined
    return { setup, ticketKey, server }
  } catch { return undefined }
}
