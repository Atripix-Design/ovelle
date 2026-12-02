import type { Principal, RequestContext } from '../contracts'
import { authenticateRequest } from '../auth/http'
import { Stage0Error } from '../errors'
import { authResponse, applyPrivateResponseHeaders } from '../http/response'
import { segment } from '../http/input'
import { boundedJsonBody } from '../http/body'
import { exactObject } from '../domain/input'
import { beginJustGivingConnection, finishJustGivingConnection, retireJustGivingConnection, justGivingConnectionStatus, type JustGivingConnectionConfig } from './justgiving-connection'
import { previewJustGivingDonations } from './justgiving-preview'

function page(ctx:RequestContext,message:string,status:number):Response {
  const result=new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Ovelle JustGiving authorization</title><main><h1>JustGiving authorization</h1><p>${message}</p><p>You can close this tab and return to Ovelle.</p></main></html>`,{status,headers:{'Content-Type':'text/html; charset=utf-8'}})
  applyPrivateResponseHeaders(result.headers,ctx.requestId);return result
}
export async function handleJustGivingRequest(ctx:RequestContext,request:Request,transport:Principal['transport'],config:JustGivingConnectionConfig):Promise<Response> {
  const url=new URL(request.url),action=/^\/api\/v1\/organizations\/([^/]+)\/giving\/connections\/justgiving\/(status|preview|start|retire)$/.exec(url.pathname)
  try {
    if(action){
      const expected=action[2]==='start'||action[2]==='retire'?'POST':'GET'
      if(request.method!==expected)return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:expected})
      if(url.search)throw new Stage0Error('invalid_input')
      const body=expected==='POST'?exactObject(await boundedJsonBody(request,2048),action[2]==='retire'?['confirmedRemovedInBlackbaud','authorizationId']:[],true):null
      const principal=await authenticateRequest(ctx,request,transport),org=segment(action[1])
      if(action[2]==='preview')return authResponse(ctx,await previewJustGivingDonations(ctx,principal,org,config))
      if(action[2]==='retire') {if(body?.confirmedRemovedInBlackbaud!==true)throw new Stage0Error('invalid_input');await retireJustGivingConnection(ctx,principal,org,body.authorizationId as string);return authResponse(ctx,{retired:true})}
      return action[2]==='status'?authResponse(ctx,await justGivingConnectionStatus(ctx,principal,org)):authResponse(ctx,await beginJustGivingConnection(ctx,principal,org,config))
    }
    if(url.pathname!=='/api/v1/giving/connections/justgiving/callback' || transport!=='browser')throw new Stage0Error('not_found')
    if(request.method!=='GET')return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'GET'})
    // Blackbaud sends error_message on denied consent, rather than the more
    // common OAuth error_description. Never reflect provider text into HTML.
    const allowed=new Set(['state','code','error','error_description','error_message'])
    for(const [name,value] of url.searchParams)if(!allowed.has(name) || url.searchParams.getAll(name).length!==1 || !value || value.length>4096 || /\p{Cc}/u.test(value))throw new Stage0Error('invalid_input')
    const state=url.searchParams.get('state'),code=url.searchParams.get('code'),error=url.searchParams.get('error')
    if(!state || (error && code) || (!error && !code))throw new Stage0Error('invalid_input')
    if(error)return page(ctx,'Authorization was not completed. Return to Ovelle to check your connection status.',200)
    const result=await finishJustGivingConnection(ctx,state,code!,config)
    return result==='authorization_saved'?page(ctx,'Authorization was saved. Access to donation data has not yet been verified.',200):page(ctx,'Authorization needs review before this account can be used.',200)
  }catch(error){if(action)return error instanceof Stage0Error?authResponse(ctx,{error:error.code},error.status):authResponse(ctx,{error:'unavailable'},503);return page(ctx,'Authorization could not be completed. Return to Ovelle and try again.',400)}
}
