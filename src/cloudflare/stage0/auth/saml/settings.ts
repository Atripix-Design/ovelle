import type { D1Database } from '@cloudflare/workers-types'
import { Stage0Error } from '../../errors'
import { validateSamlConnection, type SamlConnectionSettings } from './authorization'

/** Load only operator-configured profiles on first SSO use. A browser selects an existing ID;
 * it cannot choose endpoints, issuer, keys, secret names, or an organization.
 * Each lookup rechecks current D1 authority; transactions also guard their final
 * mutations against connection changes after this preflight. */
export function createSamlSettingsResolver(db: D1Database, bindings: Record<string, unknown>): (connectionId: string) => Promise<Readonly<SamlConnectionSettings>> {
  let configured: Map<string, Readonly<SamlConnectionSettings>> | undefined
  let invalid = false
  function load(): Map<string, Readonly<SamlConnectionSettings>> {
    if (invalid) throw new Stage0Error('configuration')
    if (configured) return configured
    const profiles = new Map<string, Readonly<SamlConnectionSettings>>()
    try {
      const source = bindings.AUTH_SAML_PROFILES
      if (source !== undefined) {
        if (typeof source !== 'string' || source.length > 262_144) throw new Error()
        const parsed: unknown = JSON.parse(source)
        if (!Array.isArray(parsed) || parsed.length > 16) throw new Error()
        for (const value of parsed) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
          const keys = Object.keys(value).sort().join(',')
          if (keys !== 'audience,connectionId,connectionVersion,entryPoint,issuer,nameIdFormat,organizationId,signingKeys'
            && keys !== 'audience,connectionId,connectionVersion,entryPoint,issuer,nameIdFormat,organizationId,signingKeys,spSigningKey') throw new Error()
          const profile = validateSamlConnection(value as SamlConnectionSettings)
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(profile.connectionId) || profiles.has(profile.connectionId)) throw new Error()
          profiles.set(profile.connectionId, profile)
        }
      }
      configured = profiles
      return profiles
    } catch { invalid = true; throw new Stage0Error('configuration') }
  }

  return async connectionId => {
    try {
      const profile = load().get(connectionId)
      if (!profile) throw new Error()
      const row = await db.prepare(`SELECT 1 AS ok FROM identity_connections
        WHERE id=? AND organization_id=? AND protocol='saml' AND provider='enterprise_saml'
          AND issuer=? AND version=? AND enabled=1`)
        .bind(profile.connectionId, profile.organizationId, profile.issuer, profile.connectionVersion).first<{ ok: number }>()
      if (row?.ok !== 1) throw new Error()
      return profile
    } catch { throw new Stage0Error('configuration') }
  }
}
