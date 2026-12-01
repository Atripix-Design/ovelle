import type { D1Database } from '@cloudflare/workers-types'
import { Stage0Error } from '../../errors'
import { validateSamlConnection, type SamlConnectionSettings } from './authorization'
import { normalizedEmail } from '../contact'

/** Operator-reviewed exact domain mappings route discovery only; they never
 * verify an address, create a membership, or replace SAML assertion checks. */
export function createSamlEmailResolver(bindings: Record<string, unknown>, getSettings: (id: string) => Promise<SamlConnectionSettings>) {
  return async (input: string): Promise<SamlConnectionSettings> => {
    const email = normalizedEmail(input), domain = email.slice(email.lastIndexOf('@') + 1)
    try {
      const source = bindings.AUTH_SAML_EMAIL_DOMAINS
      if (typeof source !== 'string' || source.length > 16384) throw new Error()
      const entries: unknown = JSON.parse(source)
      if (!Array.isArray(entries) || entries.length > 100) throw new Error()
      const domains = new Map<string, string>()
      for (const item of entries) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join(',') !== 'connectionId,domain') throw new Error()
        const { domain: key, connectionId } = item as Record<string, unknown>
        if (typeof key !== 'string' || key.length > 253 || key !== key.toLowerCase()
          || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(key)
          || typeof connectionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(connectionId) || domains.has(key)) throw new Error()
        domains.set(key, connectionId)
      }
      const selected = domains.get(domain)
      if (!selected) throw new Error()
      return await getSettings(selected)
    } catch { throw new Stage0Error('configuration') }
  }
}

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
          const required = ['audience', 'connectionId', 'connectionVersion', 'entryPoint', 'issuer', 'nameIdFormat', 'organizationId', 'signingKeys']
          const allowed = new Set([...required, 'spSigningKey', 'signatureRequirement'])
          if (required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !allowed.has(key))) throw new Error()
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
