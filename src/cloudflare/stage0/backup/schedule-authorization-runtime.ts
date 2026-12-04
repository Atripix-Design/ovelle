import type { D1Database } from '@cloudflare/workers-types'
import { recoveryCaptureId } from '../domain/recovery-capture-protocol.mjs'

const route = /^\/api\/v1\/organizations\/([A-Za-z0-9_-]{1,128})\/backup-authorization\/(status|enroll|rotate|revoke)$/

export function backupAuthorizationRoute(path: string) {
  const match = route.exec(path)
  return match ? { organizationId: match[1], action: match[2] } : null
}

/** This opt-in controls the browser management surface only. It creates no
 * capture-worker, provider binding, writer credential or scheduled job. */
export function backupAuthorizationOrganizations(bindings: Record<string, unknown>): ReadonlySet<string> | undefined {
  const configured = bindings.OVELLE_BACKUP_OWNER_ORGANIZATIONS
  if (bindings.OVELLE_BACKUP_OWNER_ENABLED !== 'true' || typeof configured !== 'string' || configured.length > 4096) return undefined
  const ids = configured.split(',').map(id => id.trim())
  const organizations = new Set(ids)
  if (organizations.size !== ids.length || !ids.every(id => recoveryCaptureId.test(id))) return undefined
  return organizations
}

export async function backupAuthorizationSchemaReady(db: D1Database): Promise<boolean> {
  try {
    const ready = await db.prepare(`SELECT
      (SELECT count(*) FROM d1_migrations WHERE name IN ('0060_backup_schedule_authorizations.sql','0061_recovery_capture_epoch.sql'))=2
      AND (SELECT count(*) FROM sqlite_schema WHERE type||':'||name IN (
        'table:backup_schedule_authorizations','table:organization_recovery_epochs','index:backup_schedule_active_organization',
        'trigger:backup_schedule_authorization_immutable','trigger:backup_schedule_authorization_no_delete',
        'trigger:backup_schedule_owner_changed','trigger:recovery_epoch_new_organization','trigger:recovery_epoch_monotonic'
      ))=8 AS ready`).first<number>('ready')
    return ready === 1
  } catch { return false }
}
