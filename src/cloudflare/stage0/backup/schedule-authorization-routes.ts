import { authenticateRequest } from '../auth/http'
import type { RequestContext } from '../contracts'
import { exactObject } from '../domain/input'
import { recoveryCaptureId } from '../domain/recovery-capture-protocol.mjs'
import { Stage0Error } from '../errors'
import { boundedJsonBody } from '../http/body'
import { authResponse } from '../http/response'
import { authorizeBackupSchedule, readBackupScheduleAuthorization, revokeBackupSchedule } from './schedule-authorization'
import { backupAuthorizationRoute } from './schedule-authorization-runtime'

/** The owner's RSA public key is the only submitted key material. The backup
 * domain imports it as SPKI and validates the modulus and canonical pin. */
function recipientPublicKey(value: unknown): ArrayBuffer {
  if (typeof value !== 'string' || value.length > 2048) throw new Stage0Error('invalid_input')
  const pem = /^-----BEGIN PUBLIC KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.exec(value)
  if (!pem) throw new Stage0Error('invalid_input')
  const encoded = pem[1].replace(/[\r\n]/g, '')
  let bytes: string
  try { bytes = atob(encoded) } catch { throw new Stage0Error('invalid_input') }
  if (!bytes.length || btoa(bytes) !== encoded) throw new Stage0Error('invalid_input')
  return Uint8Array.from(bytes, byte => byte.charCodeAt(0)).buffer
}

function expectedAuthorizationId(value: unknown): string {
  if (typeof value !== 'string' || !recoveryCaptureId.test(value)) throw new Stage0Error('invalid_input')
  return value
}

export async function handleBackupAuthorizationRequest(ctx: RequestContext, request: Request, organizations: ReadonlySet<string>) {
  const url = new URL(request.url)
  const route = backupAuthorizationRoute(url.pathname)
  if (!route || !organizations.has(route.organizationId)) throw new Stage0Error('not_found')
  if (url.search || url.hash) throw new Stage0Error('invalid_input')
  const { organizationId, action } = route
  const method = action === 'status' ? 'GET' : 'POST'
  if (request.method !== method) return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: method })
  const principal = await authenticateRequest(ctx, request, 'browser')
  const owner = { ...ctx, principal }
  // Reject unauthorized callers before decoding PEM. The write service repeats
  // the live passkey and ownership check in the same D1 batch as its CAS.
  const authorization = await readBackupScheduleAuthorization(owner, organizationId)
  if (action === 'status') return authResponse(ctx, { authorization })
  const input = await boundedJsonBody(request, 4096)
  if (action === 'revoke') {
    const body = exactObject(input, ['expectedAuthorizationId'], true)
    await revokeBackupSchedule(owner, organizationId, expectedAuthorizationId(body.expectedAuthorizationId))
    return authResponse(ctx, null, 204)
  }
  const body = exactObject(input, action === 'rotate' ? ['recipientPublicKeyPem', 'expectedAuthorizationId'] : ['recipientPublicKeyPem'], true)
  const issued = await authorizeBackupSchedule(owner, {
    organizationId, recipientPublicKey: recipientPublicKey(body.recipientPublicKeyPem),
    expectedAuthorizationId: action === 'rotate' ? expectedAuthorizationId(body.expectedAuthorizationId) : null,
  })
  return authResponse(ctx, { authorization: issued }, action === 'enroll' ? 201 : 200)
}
