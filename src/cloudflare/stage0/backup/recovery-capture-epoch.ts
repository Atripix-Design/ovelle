import type { D1Database } from '@cloudflare/workers-types'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { backupScheduleCapturePredicate, type BackupScheduleAuthorization } from './schedule-authorization'

export interface RecoveryCaptureEpoch extends BackupScheduleAuthorization {
  ownerAccountId: string
  epoch: number
}

/** Use the primary database binding for the initial read, every page and the
 * final validation. A lagging replica can still report an invalidated epoch. */
export async function pinRecoveryCaptureEpoch(db: D1Database, grant: BackupScheduleAuthorization): Promise<RecoveryCaptureEpoch | null> {
  const b = new Bindings()
  const policy = backupScheduleCapturePredicate(b, grant, 'e.organization_id')
  const row = await db.prepare(`SELECT e.epoch,o.owner_account_id AS ownerAccountId FROM organization_recovery_epochs e
    JOIN organizations o ON o.id=e.organization_id
    WHERE e.organization_id=${b.add(grant.organizationId)} AND (${policy})`).bind(...b.values)
    .first<{ epoch: number; ownerAccountId: string }>()
  return row === null ? null : { ...grant, ...row }
}

/** Put this condition in the same SELECT as the captured rows. Only fixed
 * repository SQL may supply the outer row's organization expression. */
export function recoveryCaptureEpochPredicate(b: Bindings, pin: RecoveryCaptureEpoch, rowOrganizationSql: string): string {
  if (!Number.isSafeInteger(pin.epoch) || pin.epoch < 0) throw new Stage0Error('invalid_input')
  const policy = backupScheduleCapturePredicate(b, pin, rowOrganizationSql)
  return `(${policy}) AND EXISTS(SELECT 1 FROM organization_recovery_epochs capture_epoch
    JOIN organizations capture_org ON capture_org.id=capture_epoch.organization_id
    WHERE capture_epoch.organization_id=${b.add(pin.organizationId)} AND capture_epoch.epoch=${b.add(pin.epoch)}
      AND capture_org.owner_account_id=${b.add(pin.ownerAccountId)})`
}
