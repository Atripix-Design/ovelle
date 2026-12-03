import { authenticateRequest } from '../auth/http'
import type { Principal, RequestContext } from '../contracts'
import { exactObject } from '../domain/input'
import { boundedJsonBody } from '../http/body'
import { segment } from '../http/input'
import { authResponse } from '../http/response'
import { acceptPortalInvite, createPortalInvite, listPortalPlacements, previewPortalInvite, submitPortalHours } from './portal'

export async function handleVolunteerPortal(ctx: RequestContext, request: Request, transport: Principal['transport']) {
  const path = new URL(request.url).pathname
  const native = /^\/api\/v1\/organizations\/([^/]+)\/volunteer-invitations$/.exec(path)
  const hours = /^\/api\/v1\/volunteer\/placements\/([^/]+)\/hours$/.exec(path)
  const invite = /^\/api\/v1\/volunteer\/invitation\/(preview|accept)$/.exec(path)
  const list = path === '/api/v1/volunteer/placements'
  if (transport === 'desktop' ? !native : !list && !hours && !invite) return authResponse(ctx, { error: 'not_found' }, 404)
  const method = list ? 'GET' : 'POST'
  if (request.method !== method) return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: method })
  const principal = await authenticateRequest(ctx, request, transport)
  if (transport === 'browser' && principal.assurance === 'enrollment') return authResponse(ctx, { error: 'forbidden' }, 403)
  const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
  if (list) return authResponse(ctx, { placements: await listPortalPlacements(command) })
  const body = await boundedJsonBody(request, 4096)
  if (native) return authResponse(ctx, await createPortalInvite(command, segment(native[1]), body), 201)
  if (hours) return authResponse(ctx, await submitPortalHours(command, segment(hours[1]), body), 201)
  const { token } = exactObject(body, ['token'], true)
  return authResponse(ctx, await (invite?.[1] === 'accept' ? acceptPortalInvite : previewPortalInvite)(command, token))
}
