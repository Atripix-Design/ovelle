import type { Principal, RequestContext } from '../contracts'
import { authenticateRequest } from '../auth/http'
import { Stage0Error } from '../errors'
import { authResponse, applyPrivateResponseHeaders } from '../http/response'
import { segment } from '../http/input'
import { boundedJsonBody } from '../http/body'
import { exactObject } from '../domain/input'
import { beginStripeConnection, finishStripeConnection, retireStripeConnection, stripeConnectionStatus, type StripeConnectionConfig } from './stripe-connection'
import { previewStripeTransactions } from './stripe-preview'
import { linkStripePayment, unlinkStripePayment } from './stripe-link'

function page(ctx:RequestContext,message:string,status:number):Response {
  const result=new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Ovelle Stripe authorization</title><main><h1>Stripe authorization</h1><p>${message}</p><p>You can close this tab and return to Ovelle.</p></main></html>`,{status,headers:{'Content-Type':'text/html; charset=utf-8'}})
  applyPrivateResponseHeaders(result.headers,ctx.requestId);return result
}
export async function handleStripeRequest(ctx:RequestContext,request:Request,transport:Principal['transport'],config:StripeConnectionConfig):Promise<Response> {
  const url=new URL(request.url), action=/^\/api\/v1\/organizations\/([^/]+)\/giving\/connections\/stripe\/(status|preview|start|retire|link|unlink)$/.exec(url.pathname)
  try {
    if(action){
      const expected=action[2]==='status'||action[2]==='preview'?'GET':'POST'
      if(request.method!==expected)return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:expected})
      if(url.search)throw new Stage0Error('invalid_input')
      const fields=action[2]==='retire'?['confirmedRemovedInStripe','authorizationId']:action[2]==='link'?['chargeId','recordId']:action[2]==='unlink'?['chargeId','linkId']:[]
      const body=expected==='POST'?exactObject(await boundedJsonBody(request,2048),fields,true):null
      const principal=await authenticateRequest(ctx,request,transport),org=segment(action[1])
      if(action[2]==='status')return authResponse(ctx,await stripeConnectionStatus(ctx,principal,org))
      if(action[2]==='preview')return authResponse(ctx,await previewStripeTransactions(ctx,principal,org,config))
      if(action[2]==='link')return authResponse(ctx,await linkStripePayment(ctx,principal,org,body!.chargeId as string,body!.recordId as string,request.headers.get('Idempotency-Key') ?? '',config))
      if(action[2]==='unlink'){await unlinkStripePayment(ctx,principal,org,body!.chargeId as string,body!.linkId as string);return authResponse(ctx,{unlinked:true})}
      if(action[2]==='retire') {if(body?.confirmedRemovedInStripe!==true)throw new Stage0Error('invalid_input');await retireStripeConnection(ctx,principal,org,body.authorizationId as string);return authResponse(ctx,{retired:true})}
      return authResponse(ctx,await beginStripeConnection(ctx,principal,org,config))
    }
    if(url.pathname!=='/api/v1/giving/connections/stripe/callback' || transport!=='browser')throw new Stage0Error('not_found')
    if(request.method!=='GET')return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'GET'})
    const allowed=new Set(['state','code','error','error_description'])
    for(const [name,value] of url.searchParams)if(!allowed.has(name) || url.searchParams.getAll(name).length!==1 || !value || value.length>2048 || /\p{Cc}/u.test(value))throw new Stage0Error('invalid_input')
    const state=url.searchParams.get('state'),code=url.searchParams.get('code'),error=url.searchParams.get('error')
    if(!state || (error && code) || (!error && !code))throw new Stage0Error('invalid_input')
    if(error)return page(ctx,'Authorization was not completed. No Stripe account was connected.',200)
    const result=await finishStripeConnection(ctx,state,code!,config)
    return result==='authorization_saved'?page(ctx,'Stripe authorization was saved. Importing donations is not yet available.',200):page(ctx,'Authorization needs review before this account can be used.',200)
  } catch(error) {
    if(action)return error instanceof Stage0Error?authResponse(ctx,{error:error.code},error.status):authResponse(ctx,{error:'unavailable'},503)
    return page(ctx,'Authorization could not be completed. Return to Ovelle and try again.',400)
  }
}
