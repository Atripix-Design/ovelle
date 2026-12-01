import type { Principal, RequestContext } from '../contracts'
import { authenticateRequest } from '../auth/http'
import { Stage0Error } from '../errors'
import { authResponse, applyPrivateResponseHeaders } from '../http/response'
import { segment } from '../http/input'
import { boundedJsonBody } from '../http/body'
import { exactObject } from '../domain/input'
import { beginSquareConnection, finishSquareConnection, revokeSquareConnection, squareConnectionStatus, type SquareConnectionConfig } from './square-connection'
import { previewSquareTransactions } from './square-preview'
import { linkSquarePayment, unlinkSquarePayment } from './square-link'

/** Fixed text only: never reflect provider parameters, codes, or credentials. */
function callbackPage(ctx:RequestContext, message:string, status:number):Response {
  const response=new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Ovelle Square authorization</title><main><h1>Square authorization</h1><p>${message}</p><p>You can close this tab and return to Ovelle.</p></main></html>`,{status,headers:{'Content-Type':'text/html; charset=utf-8'}})
  applyPrivateResponseHeaders(response.headers,ctx.requestId)
  return response
}

/** This adapter is callable only from fixed server-owned routes with a trusted
 * configuration. Native callers never send credentials or callback URLs. */
export async function handleSquareRequest(ctx:RequestContext, request:Request, transport:Principal['transport'], config:SquareConnectionConfig):Promise<Response> {
  const url=new URL(request.url)
  const action=/^\/api\/v1\/organizations\/([^/]+)\/giving\/connections\/square\/(status|preview|start|revoke|link|unlink)$/.exec(url.pathname)
  try {
    if (action) {
      const expected=action[2]==='status'||action[2]==='preview'?'GET':'POST'
      if (request.method!==expected) return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:expected})
      if (url.search) throw new Stage0Error('invalid_input')
      if (action[2]==='status') return authResponse(ctx,await squareConnectionStatus(ctx,await authenticateRequest(ctx,request,transport),segment(action[1])))
      if (action[2]==='preview') return authResponse(ctx,await previewSquareTransactions(ctx,await authenticateRequest(ctx,request,transport),segment(action[1]),config))
      const fields=action[2]==='start'?[]:action[2]==='revoke'?['confirmFullAuthorizationRevocation','authorizationId']:action[2]==='link'?['paymentId','recordId']:['paymentId','linkId']
      const body=exactObject(await boundedJsonBody(request,2048),fields,true)
      const principal=await authenticateRequest(ctx,request,transport)
      if (action[2]==='start') return authResponse(ctx,await beginSquareConnection(ctx,principal,segment(action[1]),config))
      if (action[2]==='link') return authResponse(ctx,await linkSquarePayment(ctx,principal,segment(action[1]),body.paymentId as string,body.recordId as string,request.headers.get('Idempotency-Key') ?? '',config))
      if (action[2]==='unlink') {await unlinkSquarePayment(ctx,principal,segment(action[1]),body.paymentId as string,body.linkId as string);return authResponse(ctx,{unlinked:true})}
      if (body.confirmFullAuthorizationRevocation!==true) throw new Stage0Error('invalid_input')
      return authResponse(ctx,{outcome:await revokeSquareConnection(ctx,principal,segment(action[1]),body.authorizationId as string,config)})
    }
    if (url.pathname!=='/api/v1/giving/connections/square/callback' || transport!=='browser') throw new Stage0Error('not_found')
    if (request.method!=='GET') return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'GET'})
    const allowed=new Set(['state','code','response_type','error','error_description'])
    for (const [name,value] of url.searchParams) if (!allowed.has(name) || url.searchParams.getAll(name).length!==1 || !value || value.length>1024 || /\p{Cc}/u.test(value)) throw new Stage0Error('invalid_input')
    const state=url.searchParams.get('state'), code=url.searchParams.get('code'), error=url.searchParams.get('error')
    if (!state || (error && code) || (!error && (!code || url.searchParams.get('response_type')!=='code'))) throw new Stage0Error('invalid_input')
    if (error) return callbackPage(ctx,'Authorization was not completed. No Square account was connected.',200)
    const result=await finishSquareConnection(ctx,state,code!,config)
    return result==='connected'
      ? callbackPage(ctx,'Square authorization was saved. Importing transactions is not yet available.',200)
      : callbackPage(ctx,'Authorization needs review before this account can be used.',200)
  } catch (error) {
    if (action) return error instanceof Stage0Error ? authResponse(ctx,{error:error.code},error.status) : authResponse(ctx,{error:'unavailable'},503)
    return callbackPage(ctx,'Authorization could not be completed. Please return to Ovelle and try again.',400)
  }
}
