import type {CommandContext,Principal,RequestContext} from '../contracts'
import {Stage0Error} from '../errors'
import {authenticateRequest} from '../auth/http'
import { authResponse } from '../http/response'
import { boundedJsonBody } from '../http/body'
import {segment,grants} from '../http/input'
import {exactObject} from '../domain/input'
import {changeMembershipGrants,getMembership,listMemberships,revokeMembership} from './memberships'
import {acceptOwnershipTransfer,getOwnershipTransfer,getOwnershipTransferStatus,requestOwnershipTransfer,revokeOwnershipTransfer} from './ownership'
import {changeStaffContinuity,listStaffContinuity} from './continuity'
import {getVolunteerGrants,replaceVolunteerGrants} from '../volunteer/grants'

type Route = {kind:'memberships';organizationId:string}
 | {kind:'continuity';organizationId:string}
 | {kind:'membership';organizationId:string;membershipId:string}
 | {kind:'grants';organizationId:string;membershipId:string}
 | {kind:'volunteer-grants';organizationId:string;membershipId:string}
 | {kind:'revoke';organizationId:string;membershipId:string}
 | {kind:'request';organizationId:string}
 | {kind:'transfer';organizationId:string;transferId:string}
 | {kind:'accept';organizationId:string;transferId:string}
 | {kind:'cancel';organizationId:string;transferId:string}
function route(path:string):Route|null {
 const member=/^\/api\/v1\/organizations\/([^/]+)\/memberships(?:\/([^/]+)(?:\/(grants|volunteer-grants|revoke))?)?$/.exec(path)
 if(member){
  const organizationId=segment(member[1])
  return member[2]?{kind:(member[3] as 'grants'|'volunteer-grants'|'revoke'|undefined)??'membership',organizationId,membershipId:segment(member[2])}:{kind:'memberships',organizationId}
 }
 const continuity=/^\/api\/v1\/organizations\/([^/]+)\/staff-continuity$/.exec(path)
 if(continuity)return {kind:'continuity',organizationId:segment(continuity[1])}
 const transfer=/^\/api\/v1\/organizations\/([^/]+)\/ownership-transfer(?:\/([^/]+)(?:\/(accept|revoke))?)?$/.exec(path)
 if(!transfer)return null
 const organizationId=segment(transfer[1])
 return transfer[2]?{kind:transfer[3]==='revoke'?'cancel':transfer[3]==='accept'?'accept':'transfer',organizationId,transferId:segment(transfer[2])}:{kind:'request',organizationId}
}
/** Internal adapter. The trusted server chooses transport; request JSON cannot
 * supply identity, assurance or tenancy. Public Worker composition stays gated
 * on recovery and rollout; importing this module never registers live routes.
 */
export async function handleStaffAccessRequest(ctx:RequestContext,request:Request,transport:Principal['transport']):Promise<Response>{
 try{
  const url=new URL(request.url),matched=route(url.pathname)
  if(!matched)return authResponse(ctx,{error:'not_found'},404)
  if(matched.kind==='continuity'){
   if(transport!=='desktop')return authResponse(ctx,{error:'not_found'},404)
   if(request.method!=='GET' && request.method!=='PATCH')return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'GET, PATCH'})
   const principal=await authenticateRequest(ctx,request,transport)
   if(request.method==='GET'){
    const params=[...url.searchParams]
    if(params.length>1 || (params.length===1 && params[0][0]!=='cursor'))throw new Stage0Error('invalid_input')
    return authResponse(ctx,await listStaffContinuity(ctx,principal,matched.organizationId,url.searchParams.get('cursor')??undefined))
   }
   if(url.search)throw new Stage0Error('invalid_input')
   const command:CommandContext={...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''}
   return authResponse(ctx,await changeStaffContinuity(command,matched.organizationId,await boundedJsonBody(request,4096)))
  }
  const read=['memberships','membership','transfer'].includes(matched.kind)
  const methods=matched.kind==='volunteer-grants'?['GET','PATCH']:matched.kind==='request'?['GET','POST']:[read?'GET':matched.kind==='grants'?'PATCH':'POST']
  if(!methods.includes(request.method))return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:methods.join(', ')})
  if(url.search)throw new Stage0Error('invalid_input')
  const principal=await authenticateRequest(ctx,request,transport)
  if(matched.kind==='volunteer-grants' && request.method==='GET')return authResponse(ctx,await getVolunteerGrants(ctx,principal,matched.organizationId,matched.membershipId))
  if(matched.kind==='volunteer-grants'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['expectedVersion','grants'],true)
   return authResponse(ctx,await replaceVolunteerGrants({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,membershipId:matched.membershipId}))
  }
  if(matched.kind==='memberships')return authResponse(ctx,{memberships:await listMemberships(ctx,principal,matched.organizationId)})
  if(matched.kind==='membership')return authResponse(ctx,await getMembership(ctx,principal,matched.organizationId,matched.membershipId))
  if(matched.kind==='transfer')return authResponse(ctx,await getOwnershipTransfer(ctx,principal,matched.organizationId,matched.transferId))
  if(matched.kind==='request' && request.method==='GET')return authResponse(ctx,await getOwnershipTransferStatus(ctx,principal,matched.organizationId))
  const fields=matched.kind==='grants'?['expectedVersion','grants','preset','volunteerGrants']:matched.kind==='request'?['targetMembershipId','expectedOwnerVersion','expectedTargetVersion']:['expectedVersion']
  const parsed=exactObject(await boundedJsonBody(request,16_384),fields,matched.kind!=='grants')
  const command:CommandContext={...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''}
  if(matched.kind==='grants')return authResponse(ctx,await changeMembershipGrants(command,{organizationId:matched.organizationId,membershipId:matched.membershipId,expectedVersion:parsed.expectedVersion as number,grants:grants(parsed.grants),...(Object.hasOwn(parsed,'preset')?{preset:parsed.preset as 'admin'|'coordinator'}:{}),...(Object.hasOwn(parsed,'volunteerGrants')?{volunteerGrants:parsed.volunteerGrants as never}:{})}))
  if(matched.kind==='revoke')return authResponse(ctx,await revokeMembership(command,{organizationId:matched.organizationId,membershipId:matched.membershipId,expectedVersion:parsed.expectedVersion as number}))
  if(matched.kind==='request')return authResponse(ctx,await requestOwnershipTransfer(command,{organizationId:matched.organizationId,targetMembershipId:parsed.targetMembershipId as string,expectedOwnerVersion:parsed.expectedOwnerVersion as number,expectedTargetVersion:parsed.expectedTargetVersion as number}),201)
  const input={organizationId:matched.organizationId,transferId:matched.transferId,expectedVersion:parsed.expectedVersion as number}
  return authResponse(ctx,await(matched.kind==='accept'?acceptOwnershipTransfer(command,input):revokeOwnershipTransfer(command,input)))
 }catch(error){return error instanceof Stage0Error?authResponse(ctx,{error:error.code},error.status):authResponse(ctx,{error:'unavailable'},503)}
}
