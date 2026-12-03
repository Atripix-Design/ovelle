import { authenticateRequest } from '../auth/http'
import type { RequestContext } from '../contracts'
import { Stage0Error } from '../errors'
import { boundedJsonBody } from '../http/body'
import { segment } from '../http/input'
import { authResponse } from '../http/response'
import { beginDonorCheckout, donorHistory, donorSubscriptionAction, getDonationFund } from './donor-checkout'
import type { DonorRuntime } from './donor-config'
import { handleDonorStripeEvent } from './donor-events'

export async function handleDonorRequest(ctx: RequestContext, request: Request, runtime: DonorRuntime | undefined): Promise<Response> {
  const path = new URL(request.url).pathname
  const fund = /^\/api\/v1\/giving\/funds\/([^/]+)(\/checkout)?$/.exec(path)
  const subscription = /^\/api\/v1\/giving\/subscriptions\/([^/]+)\/(cancel|manage)$/.exec(path)
  const event = path === '/api/v1/giving/stripe/events'
  const history = path === '/api/v1/giving/history'
  const method = history || (fund && !fund[2]) ? 'GET' : 'POST'
  if (request.method !== method) return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: method })
  if (fund && !fund[2]) {
    const result = await getDonationFund(ctx, runtime, segment(fund[1]))
    return authResponse(ctx, { fund: result.fund.name, organization: result.organization.name, contactEmail: result.organization.contactEmail })
  }
  if (event) {
    if (!runtime) throw new Stage0Error('not_found')
    await handleDonorStripeEvent(ctx, runtime, request)
    return authResponse(ctx, { received: true })
  }
  const principal = await authenticateRequest(ctx, request, 'browser')
  const authorized = { ...ctx, principal }
  if (history) return authResponse(ctx, await donorHistory(authorized))
  if (!runtime) throw new Stage0Error('not_found')
  if (fund) return authResponse(ctx, await beginDonorCheckout(authorized, runtime, segment(fund[1]),
    request.headers.get('Idempotency-Key') ?? '', await boundedJsonBody(request, 2048)), 201)
  if (subscription) return authResponse(ctx, await donorSubscriptionAction(authorized, runtime, segment(subscription[1]),
    subscription[2] === 'cancel' ? 'cancel' : 'manage'))
  throw new Stage0Error('not_found')
}
