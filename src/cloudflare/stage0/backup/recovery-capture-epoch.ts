import type { D1Database } from '@cloudflare/workers-types'
import { Bindings } from '../db'
import { Stage0Error } from '../errors'
import { backupScheduleCapturePredicate, type BackupScheduleAuthorization } from './schedule-authorization'

export interface RecoveryCaptureEpoch extends BackupScheduleAuthorization {
  epoch: number
}

/** Use the primary database binding for the initial read, every page and the
 * final validation. A lagging replica can still report an invalidated epoch. */
export async function pinRecoveryCaptureEpoch(db: D1Database, grant: BackupScheduleAuthorization): Promise<RecoveryCaptureEpoch | null> {
  const b = new Bindings()
  const policy = backupScheduleCapturePredicate(b, grant, 'e.organization_id')
  const epoch = await db.prepare(`SELECT e.epoch FROM organization_recovery_epochs e
    WHERE e.organization_id=${b.add(grant.organizationId)} AND (${policy})`).bind(...b.values).first<number>('epoch')
  return epoch === null ? null : { ...grant, epoch }
}

/** Put this condition in the same SELECT as the captured rows. Only fixed
 * repository SQL may supply the outer row's organization expression. */
export function recoveryCaptureEpochPredicate(b: Bindings, pin: RecoveryCaptureEpoch, rowOrganizationSql: string): string {
  if (!Number.isSafeInteger(pin.epoch) || pin.epoch < 0) throw new Stage0Error('invalid_input')
  const policy = backupScheduleCapturePredicate(b, pin, rowOrganizationSql)
  return `(${policy}) AND EXISTS(SELECT 1 FROM organization_recovery_epochs capture_epoch
    WHERE capture_epoch.organization_id=${b.add(pin.organizationId)} AND capture_epoch.epoch=${b.add(pin.epoch)})`
}
