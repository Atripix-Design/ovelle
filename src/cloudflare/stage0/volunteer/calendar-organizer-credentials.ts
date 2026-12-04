import type { RequestContext } from '../contracts'
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { Bindings, guardedBatch } from '../db'
import { CalendarProviderError } from './calendar-invitation-provider'
import type { VerifiedCalendarOrganizer } from './calendar-organizer'
import type { CalendarOrganizerProviderSettings } from './calendar-organizer-runtime'
import { refreshCalendarOrganizerToken } from './calendar-organizer-token-provider'
import { openCalendarOrganizerCredential, sealCalendarOrganizerCredential, type CalendarGrantVault, type OrganizerCredentialBinding } from './calendar-organizer-vault'

const leaseDuration = 30_000
const accessWindow = 60_000
type ProviderConfig = Readonly<{ identityConnectionId?: string; clientId: string; clientSecret: string; version: number; vault: CalendarGrantVault; fetcher?: typeof fetch }>
type CredentialRow = OrganizerCredentialBinding & {
  ciphertext: string; refreshVersion: number; tenantId: string | null; organizerVersion: number; organizationVersion: number
}
type Authorization = { state: 'revoked' } | {
  state: 'authorized'; accessToken: string; recheck: () => Promise<void>
}

const authorizedSource = `FROM volunteer_calendar_organizer_credentials c
  JOIN volunteer_calendar_organizers o ON o.organization_id=c.organization_id AND o.account_id=c.account_id AND o.provider=c.provider
    AND o.connection_id=c.connection_id AND o.calendar_id=c.calendar_id AND o.epoch=c.organizer_epoch AND o.state IN ('active','draining')
  JOIN organizations g ON g.id=c.organization_id AND g.owner_account_id=c.account_id
  JOIN accounts a ON a.id=c.account_id AND a.disabled_at IS NULL
  JOIN organization_memberships m ON m.organization_id=g.id AND m.account_id=a.id AND m.state='active'
  JOIN stage0_trusted_identities i ON i.id=c.identity_id AND i.version=c.identity_version AND i.connection_version=c.identity_connection_version
    AND i.account_id=a.id AND i.provider=c.provider AND i.protocol='oidc' AND i.client_id=c.client_id`

const columns = `c.organization_id AS organizationId,c.account_id AS accountId,c.provider,c.connection_id AS connectionId,
  c.calendar_id AS calendarId,c.organizer_epoch AS epoch,c.client_id AS clientId,c.configuration_version AS configurationVersion,
  c.identity_id AS identityId,c.identity_version AS identityVersion,c.identity_connection_version AS identityConnectionVersion,
  c.ciphertext,c.refresh_version AS refreshVersion,i.tenant_id AS tenantId,o.version AS organizerVersion,g.version AS organizationVersion`

/** Trusted composition for the delivery worker. Authority comes from D1
 * ownership and the installed organizer epoch, independent of a browser session. */
export function calendarOrganizerTokenResolver(ctx: Pick<RequestContext, 'db' | 'config' | 'clock' | 'ids'>,
  providers: Partial<Record<VerifiedCalendarOrganizer['provider'], ProviderConfig>>) {
  return async (organizer: VerifiedCalendarOrganizer): Promise<Authorization> => {
    const config = providers[organizer.provider]
    if (!config) throw new CalendarProviderError('retryable')
    const { db } = ctx
    const now = ctx.clock.now()
    const lease = crypto.randomUUID()
    let acquiredLease = false
    const authority = (b: Bindings) => `c.connection_id=${b.add(organizer.connectionId)} AND c.organization_id=${b.add(organizer.organizationId)}
      AND c.account_id=${b.add(organizer.accountId)} AND c.provider=${b.add(organizer.provider)} AND c.calendar_id=${b.add(organizer.calendarId)}
      AND c.client_id=${b.add(config.clientId)} AND c.configuration_version=${b.add(config.version)}
      AND c.key_version=${b.add(config.vault.keyVersion)} AND c.retired_at IS NULL AND c.revoked_at IS NULL
      ${config.identityConnectionId === undefined ? '' : `AND i.connection_id=${b.add(config.identityConnectionId)}
        AND i.connection_version=c.configuration_version`}`
    const holdingLease = (b: Bindings) => `c.refresh_lease_id=${b.add(lease)} AND c.refresh_lease_until>${b.add(ctx.clock.now())}`
    const matchesRow = (b: Bindings, row: CredentialRow) => `c.refresh_version=${b.add(row.refreshVersion)}
      AND c.organizer_epoch=${b.add(row.epoch)} AND g.version=${b.add(row.organizationVersion)} AND c.ciphertext=${b.add(row.ciphertext)}`
    const snapshot = (witness?: CredentialRow) => {
      const b = new Bindings()
      const predicate = `${authority(b)} AND ${holdingLease(b)} ${witness ? `AND ${matchesRow(b, witness)}` : ''}`
      return db.prepare(`SELECT ${columns} ${authorizedSource} WHERE ${predicate}`).bind(...b.values).first<CredentialRow>()
    }
    try {
      const b = new Bindings()
      const acquired = await db.prepare(`UPDATE volunteer_calendar_organizer_credentials AS x
        SET refresh_lease_id=${b.add(lease)},refresh_lease_until=${b.add(now + leaseDuration)}
        WHERE x.connection_id=${b.add(organizer.connectionId)} AND (x.refresh_lease_until IS NULL OR x.refresh_lease_until<=${b.add(now)})
          AND EXISTS(SELECT 1 ${authorizedSource} WHERE c.connection_id=x.connection_id AND ${authority(b)})
        RETURNING connection_id`).bind(...b.values).first()
      if (!acquired) {
        const revoked = await db.prepare(`SELECT 1 FROM volunteer_calendar_organizer_credentials
          WHERE connection_id=? AND organization_id=? AND account_id=? AND provider=? AND calendar_id=? AND revoked_at IS NOT NULL`)
          .bind(organizer.connectionId, organizer.organizationId, organizer.accountId, organizer.provider, organizer.calendarId).first()
        if (revoked) return { state: 'revoked' }
        throw new CalendarProviderError('retryable')
      }
      acquiredLease = true
      const row = await snapshot()
      if (!row) throw new CalendarProviderError('retryable')
      const credential = await openCalendarOrganizerCredential(row.ciphertext, config.vault, ctx.config, row, row.refreshVersion)
      if (!(await snapshot(row))) throw new CalendarProviderError('retryable')
      let access = credential.access
      if (!access || access.expiresAt <= ctx.clock.now() + accessWindow) {
        const requestedAt = ctx.clock.now()
        const outcome = await refreshCalendarOrganizerToken({ provider: row.provider, tenantId: row.tenantId,
          clientId: row.clientId, clientSecret: config.clientSecret, fetcher: config.fetcher }, credential.refreshToken)
        const commit = (writes: D1PreparedStatement[]) => {
          const gate = new Bindings()
          const condition = `EXISTS(SELECT 1 ${authorizedSource} WHERE ${authority(gate)} AND ${holdingLease(gate)} AND ${matchesRow(gate, row)})`
          return guardedBatch(ctx, condition, gate.values, writes)
        }
        if (outcome.state === 'revoked') {
          const revokedAt = ctx.clock.now()
          await commit([
            db.prepare(`UPDATE volunteer_calendar_organizer_credentials
              SET revoked_at=?,ciphertext=NULL,refresh_lease_id=NULL,refresh_lease_until=NULL WHERE connection_id=?`)
              .bind(revokedAt, row.connectionId),
            db.prepare(`UPDATE volunteer_calendar_organizers SET state='authorization_lost',version=version+1
              WHERE organization_id=? AND connection_id=? AND epoch=?`).bind(row.organizationId, row.connectionId, row.epoch),
          ])
          return { state: 'revoked' }
        }
        access = { token: outcome.accessToken, expiresAt: requestedAt + outcome.expiresIn * 1000 }
        const ciphertext = await sealCalendarOrganizerCredential({ refreshToken: outcome.refreshToken, access },
          config.vault, ctx.config, row, row.refreshVersion + 1)
        // Preserve a rotated successor even if the same still-authorized owner
        // starts draining. Delivery must recheck the old organizer version.
        await commit([
          db.prepare(`UPDATE volunteer_calendar_organizer_credentials SET ciphertext=?,refresh_version=refresh_version+1 WHERE connection_id=?`)
            .bind(ciphertext, row.connectionId),
        ])
      }
      const expiresAt = access.expiresAt
      const recheck = async () => {
        const check = new Bindings()
        const version = await db.prepare(`SELECT o.version ${authorizedSource} WHERE ${authority(check)}
          AND c.organizer_epoch=${check.add(row.epoch)} AND g.version=${check.add(row.organizationVersion)}`)
          .bind(...check.values).first<number>('version')
        if (version === null || expiresAt <= ctx.clock.now()) throw new CalendarProviderError('authorization')
        if (version !== row.organizerVersion) throw new CalendarProviderError('retryable')
      }
      if (expiresAt <= ctx.clock.now() + accessWindow) throw new CalendarProviderError('retryable')
      await recheck()
      return { state: 'authorized', accessToken: access.token, recheck }
    } catch (error) {
      if (error instanceof CalendarProviderError) throw error
      throw new CalendarProviderError('retryable')
    } finally {
      // A failed release can only delay another attempt until the lease expires.
      if (acquiredLease) await db.prepare(`UPDATE volunteer_calendar_organizer_credentials SET refresh_lease_id=NULL,refresh_lease_until=NULL
        WHERE connection_id=? AND refresh_lease_id=?`).bind(organizer.connectionId, lease).run().catch(() => undefined)
    }
  }
}

export async function calendarOrganizerDispatchCandidates(db: D1Database, organizations: ReadonlySet<string>,
  profiles: readonly CalendarOrganizerProviderSettings[], cursor: string, limit: number) {
  const b = new Bindings()
  const allowedOrganizations = b.add(JSON.stringify([...organizations]))
  const providers = profiles.map(profile => `(c.provider=${b.add(profile.provider)} AND c.client_id=${b.add(profile.clientId)}
    AND c.configuration_version=${b.add(profile.version)} AND c.key_version=${b.add(profile.vault.keyVersion)}
    AND i.connection_id=${b.add(profile.identityConnectionId)} AND i.connection_version=c.configuration_version)`)
  const { results } = await db.prepare(`SELECT c.organization_id AS organizationId,c.provider ${authorizedSource}
    WHERE c.organization_id IN (SELECT value FROM json_each(${allowedOrganizations}))
      AND c.retired_at IS NULL AND c.revoked_at IS NULL AND (${providers.join(' OR ') || '0'})
    ORDER BY c.organization_id<=${b.add(cursor)},c.organization_id LIMIT ${b.add(limit)}`).bind(...b.values)
    .all<{ organizationId: string; provider: VerifiedCalendarOrganizer['provider'] }>()
  return results
}
