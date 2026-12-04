import type { D1Database } from '@cloudflare/workers-types'
import { equalSecret, secretPattern } from './stage0/auth/secrets'
import { pinRecoveryCaptureEpoch, type RecoveryCaptureEpoch } from './stage0/backup/recovery-capture-epoch'
import { readRecoveryCapturePage, requireCurrentRecoveryCapture, type RecoveryCaptureCursor } from './stage0/backup/recovery-capture-pages'
import { encodeBase64Url } from './stage0/domain/base64url'
import { exactObject } from './stage0/domain/input'
import {
  recoveryCaptureDigest, recoveryCaptureId, recoveryCaptureMetadataBytes, recoveryCaptureOrigin,
  recoveryCapturePageRequestBytes, recoveryCaptureRoutes, recoveryCaptureServiceToken,
} from './stage0/domain/recovery-capture-protocol.mjs'
import { Stage0Error } from './stage0/errors'
import { boundedJsonBody } from './stage0/http/body'
import { authResponse } from './stage0/http/response'

interface BackupCaptureEnv {
  DB?: D1Database
  OVELLE_BACKUP_CAPTURE_ORIGIN?: string
  OVELLE_BACKUP_CAPTURE_TOKEN_SHA256?: string
  OVELLE_BACKUP_CAPTURE_ORGANIZATION?: string
  OVELLE_BACKUP_CAPTURE_OWNER?: string
  OVELLE_BACKUP_CAPTURE_RECIPIENT_SPKI_SHA256?: string
  OVELLE_BACKUP_CAPTURE_GRANT?: string
}

const scopeFields = ['organizationId', 'ownerAccountId', 'recipientKeySha256']
const pinFields = [...scopeFields, 'id', 'epoch']

function settings(env: BackupCaptureEnv) {
  const {
    DB: db, OVELLE_BACKUP_CAPTURE_TOKEN_SHA256: digest, OVELLE_BACKUP_CAPTURE_ORGANIZATION: organizationId,
    OVELLE_BACKUP_CAPTURE_OWNER: ownerAccountId, OVELLE_BACKUP_CAPTURE_RECIPIENT_SPKI_SHA256: recipientKeySha256,
    OVELLE_BACKUP_CAPTURE_GRANT: id,
  } = env
  if (!db || !digest || !secretPattern.test(digest) || !organizationId || !recoveryCaptureId.test(organizationId) ||
      !ownerAccountId || !recoveryCaptureId.test(ownerAccountId) || !id || !recoveryCaptureId.test(id) ||
      !recipientKeySha256 || !recoveryCaptureDigest.test(recipientKeySha256)) {
    throw new Stage0Error('configuration')
  }
  return { db, digest, grant: { id, organizationId, ownerAccountId, recipientKeySha256 } }
}

async function authenticate(request: Request, expectedDigest: string): Promise<void> {
  const header = request.headers.get('Authorization')
  const token = header?.startsWith('Bearer ') ? header.slice(7) : ''
  if (request.headers.has('Cookie') || request.headers.has('Origin') || !recoveryCaptureServiceToken.test(token)) {
    throw new Stage0Error('unauthenticated')
  }
  const digest = encodeBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))))
  if (!equalSecret(digest, expectedDigest)) throw new Stage0Error('unauthenticated')
}

function requireScope(value: Record<string, unknown>, expected: Omit<RecoveryCaptureEpoch, 'epoch'>): void {
  if (scopeFields.some(field => value[field] !== expected[field as keyof typeof expected])) throw new Stage0Error('forbidden')
}

function scopedPin(value: unknown, expected: Omit<RecoveryCaptureEpoch, 'epoch'>): RecoveryCaptureEpoch {
  const pin = exactObject(value, pinFields, true)
  requireScope(pin, expected)
  if (pin.id !== expected.id) throw new Stage0Error('forbidden')
  const epoch = pin.epoch
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) throw new Stage0Error('invalid_input')
  return { ...expected, epoch }
}

function pageCursor(value: unknown, table: string, pin: RecoveryCaptureEpoch): RecoveryCaptureCursor | null {
  if (value === null) return null
  const cursor = exactObject(value, ['table', 'grant', 'key'], true)
  const grant = scopedPin(cursor.grant, pin)
  if (cursor.table !== table || grant.epoch !== pin.epoch || !Array.isArray(cursor.key) || cursor.key.length < 1 ||
      cursor.key.length > 4 || cursor.key.some(key => typeof key !== 'string')) throw new Stage0Error('invalid_input')
  return { table, grant, key: cursor.key }
}

/** Standalone service Worker. Its route and environment bindings are deliberately
 * independent of the public site, browser sessions and the Node upload credentials. */
export default {
  async fetch(request: Request, env: BackupCaptureEnv): Promise<Response> {
    const ctx = { requestId: crypto.randomUUID() }
    const url = new URL(request.url)
    const operation = Object.entries(recoveryCaptureRoutes).find(([, path]) => path === url.pathname)?.[0]
    if (request.method !== 'POST' || !operation || url.search ||
        url.origin !== recoveryCaptureOrigin(env.OVELLE_BACKUP_CAPTURE_ORIGIN)) {
      return authResponse(ctx, { error: 'not_found' }, 404)
    }
    try {
      const { db, digest, grant } = settings(env)
      await authenticate(request, digest)
      const limit = operation === 'page' ? recoveryCapturePageRequestBytes : recoveryCaptureMetadataBytes
      const length = request.headers.get('Content-Length')
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) throw new Stage0Error('invalid_input')
      const input = await boundedJsonBody(request, limit)
      if (operation === 'open') {
        requireScope(exactObject(input, scopeFields, true), grant)
        const pin = await pinRecoveryCaptureEpoch(db, grant)
        if (!pin || pin.ownerAccountId !== grant.ownerAccountId) throw new Stage0Error('conflict')
        return authResponse(ctx, pin)
      }
      if (operation === 'final') {
        const { pin } = exactObject(input, ['pin'], true)
        await requireCurrentRecoveryCapture(db, scopedPin(pin, grant))
        return authResponse(ctx, null, 204)
      }
      const page = exactObject(input, ['pin', 'table', 'cursor'], true)
      if (typeof page.table !== 'string' || page.table.length > 64) throw new Stage0Error('invalid_input')
      const pin = scopedPin(page.pin, grant)
      const cursor = pageCursor(page.cursor, page.table, pin)
      return authResponse(ctx, await readRecoveryCapturePage(db, pin, page.table, cursor))
    } catch (error) {
      return error instanceof Stage0Error ? authResponse(ctx, { error: error.code }, error.status) :
        authResponse(ctx, { error: 'configuration' }, 503)
    }
  },
}
