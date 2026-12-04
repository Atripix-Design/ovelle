import { readGroupSignupPolicy, updateGroupSignupPolicy } from '../volunteer/group-signup-policy'
import { queueRecognition, readRecognition } from '../volunteer/recognition'
import { assignmentAvailability } from '../volunteer/availability'
import { acknowledgeDocumentVersion, documentUploadBodyLimit, downloadDocumentVersion, listDocumentVersions, uploadDocumentVersion } from '../volunteer/documents'
import { listGroupBookings, mutateGroupBooking, type GroupBookingOperation } from '../volunteer/group-bookings'
import { createGivingRecord, endGivingSchedule, listGivingRecords } from '../giving/records'
import { getVolunteer, updateVolunteer, updateOccurrence } from '../volunteer/record-edits'
import type {CommandContext,Principal,RequestContext} from '../contracts'
import {Stage0Error} from '../errors'
import {authenticateRequest} from '../auth/http'
import { authResponse } from '../http/response'
import { boundedJsonBody } from '../http/body'
import {segment} from '../http/input'
import {exactObject} from '../domain/input'
import {createOrganization,updateOrganization,saveProgram,saveLocation} from './commands'
import {reviewHours,listHours,listServiceHistory,submitHours} from '../volunteer/hours'
import { askParticipationAssistant, type ParticipationAssistantProvider } from '../volunteer/participation-assistant'
import { readParticipationReport } from '../volunteer/participation-report'
import { explainParticipationReport, type ReportExplanationProvider } from '../volunteer/participation-explanation'
import {createVolunteer,listVolunteers} from '../volunteer/people'
import { commitVolunteerImport, previewVolunteerImport } from '../volunteer/import-volunteers'
import {listReadiness,decideReadiness,openReadiness} from '../volunteer/readiness'
import {readRoster} from '../volunteer/roster'
import {listSchedule,getOccurrence,createOccurrence,createRole,publishOccurrence} from '../volunteer/schedule'
import { createShiftSeries, rescheduleShiftSeries } from '../volunteer/shift-series'
import {listOnboardingEvents} from '../volunteer/onboarding-events'
import {createAssignment,cancelAssignment} from '../volunteer/assignment'
import {checkIn,checkOut,recordPresence} from '../volunteer/attendance'
import {registerWalkIn} from '../volunteer/walk-in'
import {createCriterion,recordCriterionEvidence,listCriterionEvidence} from '../volunteer/criteria'
import {requestCorrection,resolveCorrection,listCorrections} from '../volunteer/corrections'
import {joinWaitlist,offerWaitlist,confirmOffer,withdrawOffer,leaveWaitlist,listWaitlist} from '../volunteer/waitlist'
import {recordClarification,getHoursHistory} from '../volunteer/clarifications'
import {getOrganization,getProgram,getLocation,listPrograms,listLocations} from './organizations'
import {getOrganizationPolicies,listAccessAudit,listAccessibleOrganizations,type PageInput} from './reads'

type Route = {kind:'giving';organizationId:string} | {kind:'giving-end';organizationId:string;recordId:string} | {kind:'event-drafts';organizationId:string} | {kind:'create'} | {kind:'directory'} | {kind:'organization';organizationId:string}
 | {kind:'person-create';organizationId:string}
 | {kind:'person-record';organizationId:string;personId:string}
 | {kind:'person-search';organizationId:string}
 | {kind:'volunteer-documents';organizationId:string;personId:string;versionId?:string;acknowledge:boolean}
 | {kind:'volunteer-recognition';organizationId:string;personId:string}
 | {kind:'volunteer-import';organizationId:string;action:'preview'|'commit'}
 | {kind:'readiness';organizationId:string}
 | {kind:'readiness-decision';organizationId:string}
 | {kind:'criterion-evidence';organizationId:string}
 | {kind:'criterion-create';organizationId:string;occurrenceId:string;roleId:string}
 | {kind:'schedule';organizationId:string}
 | {kind:'series-create';organizationId:string}
 | {kind:'series-reschedule';organizationId:string;seriesId:string}
 | {kind:'occurrence';organizationId:string;occurrenceId:string}
 | {kind:'assignment-availability';organizationId:string;occurrenceId:string}
 | {kind:'roster';organizationId:string;occurrenceId:string}
 | {kind:'role-create';organizationId:string;occurrenceId:string}
 | {kind:'publish';organizationId:string;occurrenceId:string}
 | {kind:'hours-queue';organizationId:string}
 | {kind:'service-history';organizationId:string}
 | {kind:'group-bookings';organizationId:string;occurrenceId:string;bookingId:string|null;action:GroupBookingOperation}
 | {kind:'participation-report';organizationId:string}
 | {kind:'participation-explanation';organizationId:string}
 | {kind:'participation-assistant';organizationId:string}
 | {kind:'corrections';organizationId:string}
 | {kind:'correction-request';organizationId:string;assignmentId:string}
 | {kind:'correction-resolve';organizationId:string;correctionId:string}
 | {kind:'waitlist';organizationId:string;occurrenceId:string}
 | {kind:'waitlist-offer';organizationId:string;waitlistId:string}
 | {kind:'waitlist-leave';organizationId:string;waitlistId:string}
 | {kind:'offer-action';organizationId:string;offerId:string;action:'confirm'|'withdraw'}
 | {kind:'hours-submit';organizationId:string;assignmentId:string}
 | {kind:'hours-review';organizationId:string;submissionId:string}
 | {kind:'hours-history';organizationId:string;submissionId:string}
 | {kind:'hours-clarification';organizationId:string;submissionId:string}
 | {kind:'assignment';organizationId:string}
 | {kind:'walk-in';organizationId:string}
 | {kind:'assignment-cancel';organizationId:string;assignmentId:string}
 | {kind:'checkin';organizationId:string;assignmentId:string}
 | {kind:'checkout';organizationId:string;assignmentId:string}
 | {kind:'presence';organizationId:string;assignmentId:string}
 | {kind:'group-signup-policy';organizationId:string}
 | {kind:'policies';organizationId:string} | {kind:'audit';organizationId:string}
 | {kind:'programs'|'locations';organizationId:string;resourceId?:string}
function route(path:string):Route|null{
 const groupPolicy=/^\/api\/v1\/organizations\/([^/]+)\/group-signup-policy$/.exec(path)
 if(groupPolicy)return {kind:'group-signup-policy',organizationId:segment(groupPolicy[1])}
 const documents=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-documents\/([^/]+)(?:\/([^/]+)(\/(?:acknowledge))?)?$/.exec(path)
 if(documents)return {kind:'volunteer-documents',organizationId:segment(documents[1]),personId:segment(documents[2]),
  versionId:documents[3]?segment(documents[3]):undefined,acknowledge:!!documents[4]}
 const recognition=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-recognition\/([^/]+)$/.exec(path)
 if(recognition)return {kind:'volunteer-recognition',organizationId:segment(recognition[1]),personId:segment(recognition[2])}
 const volunteerImport=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-imports\/(preview|commit)$/.exec(path)
 if(volunteerImport)return {kind:'volunteer-import',organizationId:segment(volunteerImport[1]),action:volunteerImport[2] as 'preview'|'commit'}
 if(path==='/api/v1/organizations')return {kind:'create'}
 const giving=/^\/api\/v1\/organizations\/([^/]+)\/giving$/.exec(path)
 if(giving)return {kind:'giving',organizationId:segment(giving[1])}
 const givingEnd=/^\/api\/v1\/organizations\/([^/]+)\/giving\/([^/]+)\/end$/.exec(path)
 if(givingEnd)return {kind:'giving-end',organizationId:segment(givingEnd[1]),recordId:segment(givingEnd[2])}
 const eventDrafts=/^\/api\/v1\/organizations\/([^/]+)\/event-drafts$/.exec(path)
 if(eventDrafts)return {kind:'event-drafts',organizationId:segment(eventDrafts[1])}
 if(path==='/api/v1/me/organizations')return {kind:'directory'}
 const search=/^\/api\/v1\/organizations\/([^/]+)\/volunteers\/search$/.exec(path)
 if(search)return {kind:'person-search',organizationId:segment(search[1])}
 const personRecord=/^\/api\/v1\/organizations\/([^/]+)\/volunteers\/([^/]+)$/.exec(path)
 if(personRecord)return {kind:'person-record',organizationId:segment(personRecord[1]),personId:segment(personRecord[2])}
 const person=/^\/api\/v1\/organizations\/([^/]+)\/volunteers$/.exec(path)
 if(person)return {kind:'person-create',organizationId:segment(person[1])}
 const readinessDecision=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-readiness\/decision$/.exec(path)
 if(readinessDecision)return {kind:'readiness-decision',organizationId:segment(readinessDecision[1])}
 const evidence=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-readiness\/evidence$/.exec(path)
 if(evidence)return {kind:'criterion-evidence',organizationId:segment(evidence[1])}
 const readiness=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-readiness$/.exec(path)
 if(readiness)return {kind:'readiness',organizationId:segment(readiness[1])}
 const queue=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-hours$/.exec(path)
 if(queue)return {kind:'hours-queue',organizationId:segment(queue[1])}
 const corrections=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-corrections$/.exec(path)
 if(corrections)return {kind:'corrections',organizationId:segment(corrections[1])}
 const correctionResolve=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-corrections\/([^/]+)\/resolve$/.exec(path)
 if(correctionResolve)return {kind:'correction-resolve',organizationId:segment(correctionResolve[1]),correctionId:segment(correctionResolve[2])}
 const group=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-groups\/([^/]+)(?:\/([^/]+)\/(assign|admit|release|release-decision|increase-decision|move-decision|leader|signup-link|revoke-signup-link))?$/.exec(path)
 if(group)return {kind:'group-bookings',organizationId:segment(group[1]),occurrenceId:segment(group[2]),bookingId:group[3]?segment(group[3]):null,action:group[4] as GroupBookingOperation || 'reserve'}
 const report=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-participation-report(?:\/(explain|assistant))?$/.exec(path)
 if(report)return {kind:report[2]==='assistant'?'participation-assistant':report[2]?'participation-explanation':'participation-report',organizationId:segment(report[1])}
 const history=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-service-history$/.exec(path)
 if(history)return {kind:'service-history',organizationId:segment(history[1])}
 const hours=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-hours\/([^/]+)\/review$/.exec(path)
 if(hours)return {kind:'hours-review',organizationId:segment(hours[1]),submissionId:segment(hours[2])}
 const hoursDetail=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-hours\/([^/]+)\/(history|clarification)$/.exec(path)
 if(hoursDetail)return {kind:hoursDetail[3]==='history'?'hours-history':'hours-clarification',organizationId:segment(hoursDetail[1]),submissionId:segment(hoursDetail[2])}
 const availability=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-occurrences\/([^/]+)\/availability$/.exec(path)
 if(availability)return {kind:'assignment-availability',organizationId:segment(availability[1]),occurrenceId:segment(availability[2])}
 const publish=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-occurrences\/([^/]+)\/publish$/.exec(path)
 if(publish)return {kind:'publish',organizationId:segment(publish[1]),occurrenceId:segment(publish[2])}
 const waitlist=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-occurrences\/([^/]+)\/waitlist$/.exec(path)
 if(waitlist)return {kind:'waitlist',organizationId:segment(waitlist[1]),occurrenceId:segment(waitlist[2])}
 const offer=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-waitlist\/([^/]+)\/offers$/.exec(path)
 if(offer)return {kind:'waitlist-offer',organizationId:segment(offer[1]),waitlistId:segment(offer[2])}
 const leave=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-waitlist\/([^/]+)\/withdraw$/.exec(path)
 if(leave)return {kind:'waitlist-leave',organizationId:segment(leave[1]),waitlistId:segment(leave[2])}
 const offerAction=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-offers\/([^/]+)\/(confirm|withdraw)$/.exec(path)
 if(offerAction)return {kind:'offer-action',organizationId:segment(offerAction[1]),offerId:segment(offerAction[2]),action:offerAction[3] as 'confirm'|'withdraw'}
 const criterion=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-occurrences\/([^/]+)\/roles\/([^/]+)\/criteria$/.exec(path)
 if(criterion)return {kind:'criterion-create',organizationId:segment(criterion[1]),occurrenceId:segment(criterion[2]),roleId:segment(criterion[3])}
 const role=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-occurrences\/([^/]+)\/roles$/.exec(path)
 if(role)return {kind:'role-create',organizationId:segment(role[1]),occurrenceId:segment(role[2])}
 const roster=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-occurrences\/([^/]+)\/roster$/.exec(path)
 if(roster)return {kind:'roster',organizationId:segment(roster[1]),occurrenceId:segment(roster[2])}
 const occurrence=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-occurrences\/([^/]+)$/.exec(path)
 if(occurrence)return {kind:'occurrence',organizationId:segment(occurrence[1]),occurrenceId:segment(occurrence[2])}
 const schedule=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-schedule$/.exec(path)
 if(schedule)return {kind:'schedule',organizationId:segment(schedule[1])}
 const series=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-series(?:\/([^/]+)\/reschedule)?$/.exec(path)
 if(series)return series[2]?{kind:'series-reschedule',organizationId:segment(series[1]),seriesId:segment(series[2])}
   :{kind:'series-create',organizationId:segment(series[1])}
 const submission=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-assignments\/([^/]+)\/hours$/.exec(path)
 if(submission)return {kind:'hours-submit',organizationId:segment(submission[1]),assignmentId:segment(submission[2])}
 const correctionRequest=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-assignments\/([^/]+)\/corrections$/.exec(path)
 if(correctionRequest)return {kind:'correction-request',organizationId:segment(correctionRequest[1]),assignmentId:segment(correctionRequest[2])}
 const checkin=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-assignments\/([^/]+)\/check-(in|out)$/.exec(path)
 if(checkin)return {kind:checkin[3]==='in'?'checkin':'checkout',organizationId:segment(checkin[1]),assignmentId:segment(checkin[2])}
 const presence=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-assignments\/([^/]+)\/presence$/.exec(path)
 if(presence)return {kind:'presence',organizationId:segment(presence[1]),assignmentId:segment(presence[2])}
 const walkIn=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-walk-ins$/.exec(path)
 if(walkIn)return {kind:'walk-in',organizationId:segment(walkIn[1])}
 const assignment=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-assignments$/.exec(path)
 if(assignment)return {kind:'assignment',organizationId:segment(assignment[1])}
 const cancel=/^\/api\/v1\/organizations\/([^/]+)\/volunteer-assignments\/([^/]+)\/cancel$/.exec(path)
 if(cancel)return {kind:'assignment-cancel',organizationId:segment(cancel[1]),assignmentId:segment(cancel[2])}
 const match=/^\/api\/v1\/organizations\/([^/]+)(?:\/(programs|locations|policies|audit)(?:\/([^/]+))?)?$/.exec(path)
 if(!match)return null
 const organizationId=segment(match[1])
 if(!match[2])return {kind:'organization',organizationId}
 if(match[2]==='policies'||match[2]==='audit')return match[3]?null:{kind:match[2],organizationId}
 return {kind:match[2] as 'programs'|'locations',organizationId,...(match[3]?{resourceId:segment(match[3])}:{})}
}
function query(url:URL,allowed:string[]):Record<string,string>{
 const values:Record<string,string>={}
 for(const [key,value] of url.searchParams){
  if(!allowed.includes(key)||Object.hasOwn(values,key)||!value||value.length>2048||/\p{Cc}/u.test(value))throw new Stage0Error('invalid_input')
  values[key]=value
 }
 return values
}
function page(values:Record<string,string>):PageInput{
 if(values.limit!==undefined&&(!/^[1-9]\d{0,2}$/.test(values.limit)||Number(values.limit)>100))throw new Stage0Error('invalid_input')
 return {...(values.limit!==undefined?{limit:Number(values.limit)}:{}),...(values.cursor!==undefined?{cursor:values.cursor}:{})}
}
/** Internal composition only. The trusted server chooses transport. All writes
 * reuse guarded domain commands; a client-selected organization or read filter
 * cannot supply a role or broaden a mutation's required scope.
 */
export async function handleOrganizationRequest(ctx:RequestContext,request:Request,transport:Principal['transport'],reportExplanation?:ReportExplanationProvider, participationAssistant?:ParticipationAssistantProvider, recognitionAvailable=false):Promise<Response>{
 try{
  const url=new URL(request.url),matched=route(url.pathname)
  if(!matched || ((matched.kind==='participation-report' || matched.kind==='participation-explanation' || matched.kind==='participation-assistant') && transport!=='desktop'))return authResponse(ctx,{error:'not_found'},404)
  if (matched.kind === 'group-signup-policy') {
   if (transport !== 'desktop') return authResponse(ctx,{error:'not_found'},404)
   if (!['GET','PATCH'].includes(request.method)) return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'GET, PATCH'})
   query(url, [])
   const principal = await authenticateRequest(ctx, request, transport)
   if (request.method === 'GET') return authResponse(ctx, await readGroupSignupPolicy(ctx, principal, matched.organizationId))
   const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
   return authResponse(ctx, await updateGroupSignupPolicy(command, matched.organizationId, await boundedJsonBody(request, 2048)))
  }
  if (matched.kind === 'series-create' || matched.kind === 'series-reschedule') {
   if (transport !== 'desktop') return authResponse(ctx,{error:'not_found'},404)
   if (request.method !== 'POST') return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'POST'})
   query(url, [])
   const principal = await authenticateRequest(ctx, request, transport)
   const command = { ...ctx, principal, idempotencyKey: request.headers.get('Idempotency-Key') ?? '' }
   const scope = ['programId', 'locationId', 'startsAt', 'endsAt']
   const input = exactObject(await boundedJsonBody(request, 4096), matched.kind === 'series-create'
     ? [...scope, 'title', 'capacity', 'count']
     : [...scope, 'occurrenceId', 'expectedStartsAt', 'expectedEndsAt'], true)
   const values = { ...input, organizationId: matched.organizationId }
   return matched.kind === 'series-create'
     ? authResponse(ctx, await createShiftSeries(command, values), 201)
     : authResponse(ctx, await rescheduleShiftSeries(command, { ...values, seriesId: matched.seriesId }))
  }
  if(matched.kind==='assignment-availability'){
   if(transport!=='desktop')return authResponse(ctx,{error:'not_found'},404)
   if(request.method!=='GET')return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'GET'})
   const selectors=query(url,['programId','locationId','personId'])
   const principal=await authenticateRequest(ctx,request,transport)
   return authResponse(ctx,await assignmentAvailability(ctx,principal,matched.organizationId,matched.occurrenceId,selectors))
  }
  if(matched.kind==='group-bookings'){
   if(transport!=='desktop')return authResponse(ctx,{error:'not_found'},404)
   const methods=matched.bookingId?['POST']:['GET','POST']
   if(!methods.includes(request.method))return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:methods.join(', ')})
   const principal=await authenticateRequest(ctx,request,transport)
   if(request.method==='GET')return authResponse(ctx,await listGroupBookings(ctx,principal,matched.organizationId,matched.occurrenceId,query(url,['programId','locationId'])))
   query(url,[])
   const command={...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''}
   return authResponse(ctx,await mutateGroupBooking(command,matched.organizationId,matched.occurrenceId,matched.action,matched.bookingId,await boundedJsonBody(request,4096)),['reserve','assign','admit','signup-link'].includes(matched.action)?201:200)
  }
  if(matched.kind==='volunteer-recognition'){
   if(transport!=='desktop')return authResponse(ctx,{error:'not_found'},404)
   if(request.method!=='GET'&&request.method!=='POST')return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'GET, POST'})
   const principal=await authenticateRequest(ctx,request,transport)
   const {organizationId,personId}=matched
   const fields=['programId','locationId']
   if(request.method==='GET'){
    const {programId,locationId}=query(url,fields)
    return authResponse(ctx,await readRecognition(ctx,principal,{organizationId,personId,programId,locationId},recognitionAvailable))
   }
   query(url,[])
   const {programId,locationId,hours}=exactObject(await boundedJsonBody(request,2048),[...fields,'hours'],true)
   const command={...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''}
   return authResponse(ctx,await queueRecognition(command,{organizationId,personId,
    programId:programId as string,locationId:locationId as string},hours,recognitionAvailable))
  }
  if(matched.kind==='volunteer-documents'){
   if(transport!=='desktop')return authResponse(ctx,{error:'not_found'},404)
   const {organizationId,personId,versionId,acknowledge}=matched
   const methods=versionId?[acknowledge?'POST':'GET']:['GET','POST']
   if(!methods.includes(request.method))return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:methods.join(', ')})
   const principal=await authenticateRequest(ctx,request,transport)
   const fields=['programId','locationId']
   if(request.method==='GET'){
    const {programId,locationId}=query(url,fields)
    const scope={organizationId,personId,programId,locationId}
    return authResponse(ctx,versionId?await downloadDocumentVersion(ctx,principal,scope,versionId):await listDocumentVersions(ctx,principal,scope))
   }
   query(url,[])
   const input=exactObject(await boundedJsonBody(request,acknowledge?2048:documentUploadBodyLimit),
    acknowledge?fields:[...fields,'title','data','replaces'],true)
   const scope={organizationId,personId,programId:input.programId as string,locationId:input.locationId as string}
   const command={...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''}
   return versionId?authResponse(ctx,await acknowledgeDocumentVersion(command,scope,versionId)):
    authResponse(ctx,await uploadDocumentVersion(command,scope,input),201)
  }
  if(matched.kind==='volunteer-import'){
   if(transport!=='desktop')return authResponse(ctx,{error:'not_found'},404)
   if(request.method!=='POST')return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'POST'})
   query(url,[])
   const principal=await authenticateRequest(ctx,request,transport)
   const fields=['programId','locationId','csv']
   const preview=matched.action==='preview'
   const parsed=exactObject(await boundedJsonBody(request,16_384),preview?fields:[...fields,'previewDigest'],true)
   const command={...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''}
   const response=await (preview?previewVolunteerImport:commitVolunteerImport)(command,{...parsed,organizationId:matched.organizationId})
   return authResponse(ctx,response,preview?200:201)
  }
  if(matched.kind==='participation-explanation' || matched.kind==='participation-assistant'){
   if(request.method!=='POST')return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:'POST'})
   query(url,[])
   const principal=await authenticateRequest(ctx,request,transport)
   const fields = ['programId', 'locationId', 'from', 'until']
   const assistant = matched.kind === 'participation-assistant'
   const { programId, locationId, from, until, question } = exactObject(await boundedJsonBody(request, 2048),
    assistant ? [...fields, 'question'] : fields, true)
   if(typeof programId!=='string' || typeof locationId!=='string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(until))throw new Stage0Error('invalid_input')
   const input = { programId, locationId, from: String(from), until: String(until) }
   return authResponse(ctx, assistant
    ? await askParticipationAssistant(ctx, principal, matched.organizationId, input, question, request.headers.get('Idempotency-Key') ?? '', participationAssistant)
    : await explainParticipationReport(ctx, principal, matched.organizationId, input, reportExplanation))
  }
  const methods=matched.kind==='giving'||matched.kind==='schedule'||matched.kind==='readiness'||matched.kind==='person-create'||matched.kind==='criterion-evidence'||matched.kind==='waitlist'?['GET','POST']:matched.kind==='create'||(matched.kind==='giving-end'||matched.kind==='person-search'||matched.kind==='assignment'||matched.kind==='walk-in'||matched.kind==='assignment-cancel'||matched.kind==='checkin'||matched.kind==='checkout'||matched.kind==='presence'||matched.kind==='hours-review'||matched.kind==='hours-clarification'||matched.kind==='hours-submit'||matched.kind==='correction-request'||matched.kind==='correction-resolve'||matched.kind==='readiness-decision'||matched.kind==='criterion-create'||matched.kind==='role-create'||matched.kind==='publish'||matched.kind==='waitlist-offer'||matched.kind==='waitlist-leave'||matched.kind==='offer-action')?['POST']:(matched.kind==='organization'||matched.kind==='person-record'||matched.kind==='occurrence')?['GET','PATCH']:
   matched.kind==='programs'||matched.kind==='locations'?matched.resourceId?['GET','PATCH']:['GET','POST']:['GET']
  if(!methods.includes(request.method))return authResponse(ctx,{error:'method_not_allowed'},405,{Allow:methods.join(', ')})
  const read=request.method==='GET'
  const selectors=query(url,!read?[]:matched.kind==='participation-report'?['programId','locationId','from','until','filter']:matched.kind==='criterion-evidence'?['programId','locationId','occurrenceId','roleId','personId']:matched.kind==='service-history'?['programId','locationId','personId','cursor']:matched.kind==='hours-history'||matched.kind==='roster'||matched.kind==='waitlist'||matched.kind==='corrections'||matched.kind==='hours-queue'||matched.kind==='readiness'||matched.kind==='person-create'?['programId','locationId','cursor']:matched.kind==='occurrence'||matched.kind==='event-drafts'||matched.kind==='person-record'?['programId','locationId']:matched.kind==='schedule'?['programId','locationId','from','until','cursor']:matched.kind==='directory'||matched.kind==='audit'?['limit','cursor']:matched.kind==='programs'?['locationId']:matched.kind==='locations'?['programId']:[])
  const principal=await authenticateRequest(ctx,request,transport)
  if(matched.kind==='giving-end'){
   exactObject(await boundedJsonBody(request,2048),[],true)
   return authResponse(ctx,await endGivingSchedule({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},matched.organizationId,matched.recordId))
  }
  if(matched.kind==='giving'){
   if(read)return authResponse(ctx,await listGivingRecords(ctx,principal,matched.organizationId))
   const parsed=exactObject(await boundedJsonBody(request,16_384),['supporter','fund','amountCents','date','status','intervalCount','intervalUnit'],true)
   return authResponse(ctx,await createGivingRecord({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId}),201)
  }
  if(matched.kind==='event-drafts')return authResponse(ctx,await listOnboardingEvents(ctx,principal,matched.organizationId,selectors.programId,selectors.locationId))
  if(matched.kind==='hours-history')return authResponse(ctx,await getHoursHistory(ctx,principal,matched.organizationId,matched.submissionId,selectors))
  if(matched.kind==='hours-clarification'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','expectedDecisionId','response'],true)
   return authResponse(ctx,await recordClarification({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,submissionId:matched.submissionId}),201)
  }
  if(matched.kind==='person-search'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','search','cursor'])
   if(typeof parsed.search!=='string' || (parsed.cursor!==undefined && typeof parsed.cursor!=='string'))throw new Stage0Error('invalid_input')
   return authResponse(ctx,await listVolunteers(ctx,principal,matched.organizationId,parsed.programId as string,parsed.locationId as string,parsed.cursor as string|undefined,parsed.search))
  }
  if(matched.kind==='waitlist'&&read)return authResponse(ctx,await listWaitlist(ctx,principal,matched.organizationId,matched.occurrenceId,selectors.programId,selectors.locationId,selectors.cursor))
  if(matched.kind==='waitlist'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','roleId','personId'],true)
   return authResponse(ctx,await joinWaitlist({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,occurrenceId:matched.occurrenceId}),201)
  }
  if(matched.kind==='waitlist-offer'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','expiresAt'],true)
   return authResponse(ctx,await offerWaitlist({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,waitlistId:matched.waitlistId}),201)
  }
  if(matched.kind==='waitlist-leave'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','reason'],true)
   return authResponse(ctx,await leaveWaitlist({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,waitlistId:matched.waitlistId}))
  }
  if(matched.kind==='offer-action'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),matched.action==='confirm'?['programId','locationId','confirmationNote']:['programId','locationId','reason'],true)
   return authResponse(ctx,await (matched.action==='confirm'?confirmOffer:withdrawOffer)({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,offerId:matched.offerId}))
  }
  if(matched.kind==='corrections')return authResponse(ctx,await listCorrections(ctx,principal,matched.organizationId,selectors.programId,selectors.locationId,selectors.cursor))
  if(matched.kind==='correction-request'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','reason'],true)
   return authResponse(ctx,await requestCorrection({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,assignmentId:matched.assignmentId}),201)
  }
  if(matched.kind==='correction-resolve'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','expectedDecisionId','checkedInAt','checkedOutAt','approvedMinutes','reason'],true)
   return authResponse(ctx,await resolveCorrection({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,correctionId:matched.correctionId}))
  }
  if(matched.kind==='criterion-evidence'&&read)return authResponse(ctx,await listCriterionEvidence(ctx,principal,matched.organizationId,selectors))
  if(matched.kind==='criterion-evidence'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['occurrenceId','roleId','criterionId','personId','programId','locationId','state','validFrom','validUntil','note','expectedEvidenceId'],true)
   return authResponse(ctx,await recordCriterionEvidence({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId}),201)
  }
  if(matched.kind==='criterion-create'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','name'],true)
   return authResponse(ctx,await createCriterion({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,occurrenceId:matched.occurrenceId,roleId:matched.roleId}),201)
  }
  if(matched.kind==='readiness'&&read)return authResponse(ctx,await listReadiness(ctx,principal,matched.organizationId,selectors.programId,selectors.locationId,selectors.cursor))
  if(matched.kind==='readiness'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['occurrenceId','roleId','personId','programId','locationId'],true)
   return authResponse(ctx,await openReadiness({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId} as Parameters<typeof openReadiness>[1]),201)
  }
  if(matched.kind==='hours-queue')return authResponse(ctx,await listHours(ctx,principal,matched.organizationId,selectors.programId,selectors.locationId,selectors.cursor))
  if(matched.kind==='participation-report')return authResponse(ctx,await readParticipationReport(ctx,principal,matched.organizationId,selectors))
  if(matched.kind==='service-history')return authResponse(ctx,await listServiceHistory(ctx,principal,matched.organizationId,selectors))
  if(matched.kind==='roster')return authResponse(ctx,await readRoster(ctx,principal,matched.organizationId,matched.occurrenceId,selectors))
  if(matched.kind==='person-record'){
   if(read)return authResponse(ctx,await getVolunteer(ctx,principal,matched.organizationId,matched.personId,selectors))
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','displayName','expectedName'],true)
   return authResponse(ctx,await updateVolunteer({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,personId:matched.personId}))
  }
  if(matched.kind==='occurrence'&&!read){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','title','startsAt','endsAt','capacity','expectedTitle','expectedStartsAt','expectedEndsAt','expectedCapacity'],true)
   return authResponse(ctx,await updateOccurrence({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,occurrenceId:matched.occurrenceId}))
  }
  if(matched.kind==='occurrence')return authResponse(ctx,await getOccurrence(ctx,principal,matched.organizationId,matched.occurrenceId,selectors))
  if(matched.kind==='schedule'&&read)return authResponse(ctx,await listSchedule(ctx,principal,matched.organizationId,selectors))
  if(matched.kind==='schedule'){
   const required=['programId','locationId','title','startsAt','endsAt','capacity']
   const parsed=exactObject(await boundedJsonBody(request,16_384),[...required,'onboardingEventId'])
   if(required.some(key=>!Object.hasOwn(parsed,key)))throw new Stage0Error('invalid_input')
   return authResponse(ctx,await createOccurrence({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId}),201)
  }
  if(matched.kind==='directory')return authResponse(ctx,await listAccessibleOrganizations(ctx,principal,page(selectors)))
  if(matched.kind==='policies')return authResponse(ctx,await getOrganizationPolicies(ctx,principal,matched.organizationId))
  if(matched.kind==='audit')return authResponse(ctx,await listAccessAudit(ctx,principal,matched.organizationId,page(selectors)))
  if(matched.kind==='organization'&&read)return authResponse(ctx,await getOrganization(ctx,principal,matched.organizationId))
  if((matched.kind==='programs'||matched.kind==='locations')&&read){
   const org=matched.organizationId,id=matched.resourceId
   if(matched.kind==='programs')return authResponse(ctx,id?await getProgram(ctx,principal,org,id,{locationId:selectors.locationId}):{programs:await listPrograms(ctx,principal,org,{locationId:selectors.locationId})})
   return authResponse(ctx,id?await getLocation(ctx,principal,org,id,{programId:selectors.programId}):{locations:await listLocations(ctx,principal,org,{programId:selectors.programId})})
  }
  if(matched.kind==='person-create'&&read)return authResponse(ctx,await listVolunteers(ctx,principal,matched.organizationId,selectors.programId,selectors.locationId,selectors.cursor))
  if(matched.kind==='person-create'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','displayName'],true)
   return authResponse(ctx,await createVolunteer({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId}),201)
  }
  if(matched.kind==='publish'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId'],true)
   return authResponse(ctx,await publishOccurrence({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,occurrenceId:matched.occurrenceId}))
  }
  if(matched.kind==='role-create'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','name','capacity'],true)
   return authResponse(ctx,await createRole({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,occurrenceId:matched.occurrenceId}),201)
  }
  if(matched.kind==='readiness-decision'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['occurrenceId','roleId','personId','programId','locationId','state','evidenceNote','expectedDecisionId'])
   return authResponse(ctx,await decideReadiness({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId} as Parameters<typeof decideReadiness>[1]))
  }
  if(matched.kind==='hours-submit'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','startAt','endAt','breakMinutes'],true)
   return authResponse(ctx,await submitHours({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,assignmentId:matched.assignmentId}),201)
  }
  if(matched.kind==='hours-review'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','decision','approvedMinutes','reason','expectedDecisionId'])
   return authResponse(ctx,await reviewHours({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,submissionId:matched.submissionId}))
  }
  if(matched.kind==='checkin'||matched.kind==='checkout'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId'],true)
   return authResponse(ctx,await (matched.kind==='checkin'?checkIn:checkOut)({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,assignmentId:matched.assignmentId}))
  }
  if(matched.kind==='presence'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','state','expectedEventId','reason','confirmation'],true)
   return authResponse(ctx,await recordPresence({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,assignmentId:matched.assignmentId}))
  }
  if(matched.kind==='assignment'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['occurrenceId','personId','roleId','programId','locationId'],true)
   return authResponse(ctx,await createAssignment({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId}),201)
  }
  if(matched.kind==='walk-in'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['occurrenceId','personId','roleId','programId','locationId'],true)
   return authResponse(ctx,await registerWalkIn({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId}),201)
  }
  if(matched.kind==='assignment-cancel'){
   const parsed=exactObject(await boundedJsonBody(request,16_384),['programId','locationId','reason'],true)
   return authResponse(ctx,await cancelAssignment({...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''},{...parsed,organizationId:matched.organizationId,assignmentId:matched.assignmentId}))
  }
  const createRequired=['name','contactEmail','timeZone','firstProgram']
  const createEvent=['firstEventAddress','firstEventDescription','firstEventBanner']
  const fields=matched.kind==='create'?[...createRequired,'firstLocation','officeAddress',...createEvent]:matched.kind==='organization'?['name','contactEmail','timeZone','expectedVersion']:request.method==='POST'?['name']:['name','expectedVersion','archived']
  const parsed=exactObject(await boundedJsonBody(request,matched.kind==='create'?1_500_000:16_384),fields,matched.kind==='create'?false:request.method==='POST'||matched.kind==='organization')
  if(matched.kind==='create' && createRequired.some(key=>!Object.hasOwn(parsed,key)))throw new Stage0Error('invalid_input')
  const command:CommandContext={...ctx,principal,idempotencyKey:request.headers.get('Idempotency-Key')??''}
  const settings={name:parsed.name as string,contactEmail:parsed.contactEmail as string,timeZone:parsed.timeZone as string}
  if(matched.kind==='create')return authResponse(ctx,await createOrganization(command,{...settings,firstProgram:parsed.firstProgram as string|null,firstLocation:parsed.firstLocation as string|undefined,officeAddress:parsed.officeAddress as string|undefined,...Object.fromEntries(createEvent.filter(key=>Object.hasOwn(parsed,key)).map(key=>[key,parsed[key]]))}),201)
  if(matched.kind==='organization')return authResponse(ctx,await updateOrganization(command,{...settings,organizationId:matched.organizationId,expectedVersion:parsed.expectedVersion as number}))
  const input={organizationId:matched.organizationId,name:parsed.name as string,...(matched.resourceId?{id:matched.resourceId,expectedVersion:parsed.expectedVersion as number,archived:parsed.archived as boolean|undefined}:{})}
  return authResponse(ctx,await(matched.kind==='programs'?saveProgram(command,input):saveLocation(command,input)),matched.resourceId?200:201)
 }catch(error){return error instanceof Stage0Error?authResponse(ctx,{error:error.code},error.status):authResponse(ctx,{error:'unavailable'},503)}
}
