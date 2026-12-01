import type { RequestContext } from '../contracts'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { boundedJsonBody } from '../http/body'
import { readUniqueCookie } from '../http/cookies'
import { authResponse } from '../http/response'
import { browserSessionCookie } from './http'
import { consumePasswordOperationBudget } from './limits'
import { verifyPrelogin } from './prelogin'
import { equalSecret, secretMac, secretPattern } from './secrets'
import { verifyTurnstile } from './turnstile'
import { requireBrowserOrigin, strictFlowCookie } from './web'
import { finishPasswordLogin, startPasswordLogin } from './password/login'
import type { OpaqueSetup } from './password/proof'
import { beginPasswordReset, confirmPasswordResetEmail, finishPasswordReset, proveResetCredential, startResetCredential } from './password/reset'
import { beginPasswordSignup, confirmPasswordSignupEmail } from './password/signup'
import { finishPasswordSignup, proveSignupCredential, startSignupCredential, type SignupOpaqueServer } from './password/signup-credential'

type Flow = 'login' | 'signup' | 'reset'
type Operation = 'start' | 'confirm' | 'registration' | 'proof' | 'finish'
type Binding = { token: string; binding: string }
export interface PasswordHttpDependencies {
  budgetKey: Uint8Array; ticketKey: Uint8Array; setup: OpaqueSetup; server: SignupOpaqueServer
  trustedIp: string; turnstileSecret: string
  turnstileFetch?: (url: string, init: RequestInit) => Promise<Response>
}
const name = (ctx: RequestContext, flow: Flow) => `${ctx.config.environment === 'local' ? 'ovelle_local' : '__Host-ovelle'}_password_${flow}`
const csrf = (flow: Flow, binding: string) => secretMac(binding, ['ovelle:password-flow-csrf:v1', flow])
function cookie(ctx: RequestContext, flow: Flow, value: Binding | null): string {
  const content = value ? `${value.token}.${value.binding}` : ''
  return `${name(ctx, flow)}=${content}; Path=/; HttpOnly;${ctx.config.environment === 'local' ? '' : ' Secure;'} SameSite=Strict; Max-Age=${value ? flow === 'login' ? 300 : 900 : 0}`
}
function binding(ctx: RequestContext, request: Request, flow: Flow): Binding {
  const parts = readUniqueCookie(request, name(ctx, flow)).split('.')
  if (parts.length !== 2 || !parts.every(part => secretPattern.test(part))) throw new Stage0Error('unauthenticated')
  return { token: parts[0], binding: parts[1] }
}
async function parse<T extends string>(request: Request, fields: T[], allowDelivery = false, allowUsername = false): Promise<Record<T, string> & { delivery?: 'code'; username?:string }> {
  const value = exactObject(await boundedJsonBody(request, 8192), [...fields,...(allowDelivery?['delivery']:[]),...(allowUsername?['username']:[])])
  if (fields.some(field => typeof value[field] !== 'string') || (Object.hasOwn(value, 'delivery') && value.delivery !== 'code') || (Object.hasOwn(value,'username') && typeof value.username!=='string')) throw new Stage0Error('invalid_input')
  return value as Record<T, string> & { delivery?: 'code'; username?:string }
}

/** Internal adapter only. The public Worker must not route here until trusted
 * crypto, key lifecycle, migrations, enumeration/timing and browser tests are
 * reviewed. Selectors never enter response JSON, URLs or application logs. */
export async function handlePasswordRequest(ctx: RequestContext, request: Request, deps: PasswordHttpDependencies): Promise<Response> {
  const path = new URL(request.url).pathname
  const match = /^\/api\/v1\/auth\/password\/(login|signup|reset)\/(start|status|confirm|registration|proof|finish)$/.exec(path)
  if (!match) return authResponse(ctx, { error: 'not_found' }, 404)
  const flow = match[1] as Flow, operation = match[2] as Operation | 'status'
  if ((flow === 'login' && !['start', 'status', 'finish'].includes(operation)) || (flow !== 'login' && !['start', 'status', 'confirm', 'registration', 'proof', 'finish'].includes(operation))) return authResponse(ctx, { error: 'not_found' }, 404)
  const expected = operation === 'status' ? 'GET' : 'POST'
  if (request.method !== expected) return authResponse(ctx, { error: 'method_not_allowed' }, 405, { Allow: expected })
  try {
    requireBrowserOrigin(ctx, request, operation !== 'status')
    if (operation === 'start') {
      await verifyPrelogin(ctx, request, deps.budgetKey)
      const fields = flow === 'login' ? ['email', 'request', 'turnstileToken'] : flow === 'signup' ? ['email', 'displayName', 'turnstileToken'] : ['email', 'turnstileToken']
      const body = await parse(request, fields, flow !== 'login')
      await consumePasswordOperationBudget(ctx, flow, 'start', deps.trustedIp, deps.budgetKey)
      await verifyTurnstile(ctx, deps.turnstileSecret, body.turnstileToken, deps.trustedIp, `password_${flow}`, deps.turnstileFetch)
      if (flow === 'login') {
        const started = await startPasswordLogin(ctx, { email: body.email, request: body.request, ip: deps.trustedIp }, deps.setup, deps.ticketKey, deps.budgetKey, deps.server)
        const headers = new Headers({ 'Set-Cookie': cookie(ctx, flow, started) })
        headers.append('Set-Cookie', strictFlowCookie(ctx.config, 'prelogin', '', 0))
        return authResponse(ctx, { response: started.response, ticket: started.ticket, csrfToken: await csrf(flow, started.binding) }, 200, headers)
      }
      const started = flow === 'signup'
        ? await beginPasswordSignup(ctx, { email: body.email, displayName: body.displayName, ip: deps.trustedIp, delivery: body.delivery }, deps.budgetKey)
        : await beginPasswordReset(ctx, { email: body.email, ip: deps.trustedIp, delivery: body.delivery }, deps.budgetKey)
      const headers = new Headers({ 'Set-Cookie': cookie(ctx, flow, started) })
      headers.append('Set-Cookie', strictFlowCookie(ctx.config, 'prelogin', '', 0))
      return authResponse(ctx, { accepted: true, csrfToken: await csrf(flow, started.binding) }, 202, headers)
    }
    const current = binding(ctx, request, flow)
    if (operation === 'status') return authResponse(ctx, { csrfToken: await csrf(flow, current.binding) })
    if (!equalSecret(request.headers.get('X-CSRF-Token') ?? '', await csrf(flow, current.binding))) throw new Stage0Error('forbidden')
    await consumePasswordOperationBudget(ctx, flow, operation, deps.trustedIp, deps.budgetKey)
    if (operation === 'confirm') {
      const body = await parse(request, ['contact'])
      if (flow === 'signup') await confirmPasswordSignupEmail(ctx, { ...current, contact: body.contact, ip: deps.trustedIp }, deps.budgetKey)
      else await confirmPasswordResetEmail(ctx, { ...current, contact: body.contact, ip: deps.trustedIp }, deps.budgetKey)
      return authResponse(ctx, null, 204)
    }
    if (operation === 'registration') {
      const body = await parse(request, ['request'])
      const result = flow === 'signup' ? await startSignupCredential(ctx, { ...current, request: body.request }, deps.setup, deps.server)
        : await startResetCredential(ctx, { ...current, request: body.request }, deps.setup, deps.server)
      return authResponse(ctx, result)
    }
    if (operation === 'proof') {
      const body = await parse(request, ['record', 'request'])
      const result = flow === 'signup' ? await proveSignupCredential(ctx, { ...current, record: body.record, request: body.request }, deps.setup, deps.ticketKey, deps.server)
        : await proveResetCredential(ctx, { ...current, record: body.record, request: body.request }, deps.setup, deps.ticketKey, deps.server)
      return authResponse(ctx, result)
    }
    const body = await parse(request, flow === 'login' ? ['ticket', 'request'] : ['record', 'ticket', 'request'],false,flow==='signup')
    if (flow === 'reset') {
      await finishPasswordReset(ctx, { ...current, record: body.record, ticket: body.ticket, request: body.request }, deps.setup, deps.ticketKey, deps.server)
      return authResponse(ctx, null, 204, { 'Set-Cookie': cookie(ctx, flow, null) })
    }
    const session = flow === 'login'
      ? await finishPasswordLogin(ctx, { ...current, ticket: body.ticket, request: body.request, ip: deps.trustedIp }, deps.setup, deps.ticketKey, deps.budgetKey, deps.server)
      : await finishPasswordSignup(ctx, { ...current, record: body.record, ticket: body.ticket, request: body.request, ...(body.username===undefined?{}:{username:body.username}) }, deps.setup, deps.ticketKey, deps.server)
    const headers = new Headers({ 'Set-Cookie': await browserSessionCookie(ctx, session) })
    headers.append('Set-Cookie', cookie(ctx, flow, null))
    return authResponse(ctx, { csrfToken: session.csrfToken }, 200, headers)
  } catch (error) {
    // Avoid reflecting whether a submitted account, email proof or credential
    // exists. Admission and configuration failures still retain their status.
    if (error instanceof Stage0Error) {
      const code = error.code === 'conflict' ? 'unauthenticated' : error.code
      return authResponse(ctx, { error: code }, new Stage0Error(code).status)
    }
    return authResponse(ctx, { error: 'unavailable' }, 503)
  }
}
