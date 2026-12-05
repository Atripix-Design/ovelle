import type { AccountProfile } from '../contracts/workflow.js'
import type { ApprovalOpener } from './handoff.js'
type Spec = {path:string; method:'GET'|'POST'|'PATCH'; query?:string[]; optionalQuery?:string[]; body?:string[]; optionalBody?:string[]; maxBodyBytes?:number}
const scoped=['programId','locationId']
const identity=[...scoped,'occurrenceId','roleId','personId']
const specs:Record<string,Spec>={
  accountProfile:{path:'/me',method:'GET'},
  giving:{path:'/organizations/:organizationId/giving',method:'GET'},
  createGiving:{path:'/organizations/:organizationId/giving',method:'POST',body:['supporter','fund','amountCents','date','status','intervalCount','intervalUnit']},
  endGivingSchedule:{path:'/organizations/:organizationId/giving/:recordId/end',method:'POST'},
  squareStatus:{path:'/organizations/:organizationId/giving/connections/square/status',method:'GET'},
  squarePreview:{path:'/organizations/:organizationId/giving/connections/square/preview',method:'GET'},
  squareLink:{path:'/organizations/:organizationId/giving/connections/square/link',method:'POST',body:['paymentId','recordId']},
  squareUnlink:{path:'/organizations/:organizationId/giving/connections/square/unlink',method:'POST',body:['paymentId','linkId']},
  squareStart:{path:'/organizations/:organizationId/giving/connections/square/start',method:'POST'},
  squareRevoke:{path:'/organizations/:organizationId/giving/connections/square/revoke',method:'POST',body:['confirmFullAuthorizationRevocation','authorizationId']},
  stripeStatus:{path:'/organizations/:organizationId/giving/connections/stripe/status',method:'GET'},
  stripePreview:{path:'/organizations/:organizationId/giving/connections/stripe/preview',method:'GET'},
  stripeStart:{path:'/organizations/:organizationId/giving/connections/stripe/start',method:'POST'},
  stripeRetire:{path:'/organizations/:organizationId/giving/connections/stripe/retire',method:'POST',body:['confirmedRemovedInStripe','authorizationId']},
  stripeLink:{path:'/organizations/:organizationId/giving/connections/stripe/link',method:'POST',body:['chargeId','recordId']},
  stripeUnlink:{path:'/organizations/:organizationId/giving/connections/stripe/unlink',method:'POST',body:['chargeId','linkId']},
  justGivingStatus:{path:'/organizations/:organizationId/giving/connections/justgiving/status',method:'GET'},
  justGivingPreview:{path:'/organizations/:organizationId/giving/connections/justgiving/preview',method:'GET'},
  justGivingStart:{path:'/organizations/:organizationId/giving/connections/justgiving/start',method:'POST'},
  justGivingRetire:{path:'/organizations/:organizationId/giving/connections/justgiving/retire',method:'POST',body:['confirmedRemovedInBlackbaud','authorizationId']},
  groupSignupPolicy:{path:'/organizations/:organizationId/group-signup-policy',method:'GET'},
  updateGroupSignupPolicy:{path:'/organizations/:organizationId/group-signup-policy',method:'PATCH',body:['cutoffMinutes','expectedVersion']},
  organization:{path:'/organizations/:organizationId',method:'GET'},
  updateOrganization:{path:'/organizations/:organizationId',method:'PATCH',body:['name','contactEmail','timeZone','expectedVersion']},
  updateProgram:{path:'/organizations/:organizationId/programs/:programId',method:'PATCH',body:['name','expectedVersion']},
  updateLocation:{path:'/organizations/:organizationId/locations/:locationId',method:'PATCH',body:['name','expectedVersion']},
  volunteer:{path:'/organizations/:organizationId/volunteers/:personId',method:'GET',query:scoped},
  volunteerSupportQueue:{path:'/organizations/:organizationId/volunteer-support',method:'GET',query:scoped,optionalQuery:['personId']},
  volunteerSupportDetail:{path:'/organizations/:organizationId/volunteer-support/:requestId',method:'GET',query:scoped},
  recordVolunteerSupport:{path:'/organizations/:organizationId/volunteer-support',method:'POST',body:[...scoped,'personId','source','concern']},
  updateVolunteerSupport:{path:'/organizations/:organizationId/volunteer-support/:requestId',method:'POST',body:[...scoped,'expectedVersion','state','assigneeId','dueAt','nextAction','message','internalNote'],maxBodyBytes:10000},
  volunteerRecognition:{path:'/organizations/:organizationId/volunteer-recognition/:personId',method:'GET',query:scoped},
  queueVolunteerRecognition:{path:'/organizations/:organizationId/volunteer-recognition/:personId',method:'POST',body:[...scoped,'hours']},
  volunteerDocuments:{path:'/organizations/:organizationId/volunteer-documents/:personId',method:'GET',query:scoped},
  downloadVolunteerDocument:{path:'/organizations/:organizationId/volunteer-documents/:personId/:versionId',method:'GET',query:scoped},
  uploadVolunteerDocument:{path:'/organizations/:organizationId/volunteer-documents/:personId',method:'POST',body:[...scoped,'title','data','replaces'],maxBodyBytes:352_000},
  acknowledgeVolunteerDocument:{path:'/organizations/:organizationId/volunteer-documents/:personId/:versionId/acknowledge',method:'POST',body:scoped},
  updateVolunteer:{path:'/organizations/:organizationId/volunteers/:personId',method:'PATCH',body:[...scoped,'displayName','expectedName']},
  updateOccurrence:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId',method:'PATCH',body:[...scoped,'title','startsAt','endsAt','capacity','expectedTitle','expectedStartsAt','expectedEndsAt','expectedCapacity']},
  createShiftSeries:{path:'/organizations/:organizationId/volunteer-series',method:'POST',body:[...scoped,'title','startsAt','endsAt','capacity','count']},
  rescheduleShiftSeries:{path:'/organizations/:organizationId/volunteer-series/:seriesId/reschedule',method:'POST',body:[...scoped,'occurrenceId','startsAt','endsAt','expectedStartsAt','expectedEndsAt']},
  organizations:{path:'/me/organizations',method:'GET',optionalQuery:['limit','cursor']},
  createOrganization:{path:'/organizations',method:'POST',body:['name','contactEmail','timeZone','firstProgram','officeAddress'],optionalBody:['firstEventAddress','firstEventDescription','firstEventBanner']},
  eventDrafts:{path:'/organizations/:organizationId/event-drafts',method:'GET',query:scoped},
  programs:{path:'/organizations/:organizationId/programs',method:'GET',optionalQuery:['locationId']},
  createProgram:{path:'/organizations/:organizationId/programs',method:'POST',body:['name']},
  locations:{path:'/organizations/:organizationId/locations',method:'GET',optionalQuery:['programId']},
  accommodationAccess:{path:'/organizations/:organizationId/accommodations/access',method:'GET'},
  accommodationQueue:{path:'/organizations/:organizationId/accommodations',method:'GET'},
  accommodationVolunteers:{path:'/organizations/:organizationId/accommodations/volunteers',method:'GET'},
  setAccommodationReviewer:{path:'/organizations/:organizationId/accommodations/reviewer',method:'POST',body:['membershipId','expectedVersion']},
  requestAccommodation:{path:'/organizations/:organizationId/accommodations/request',method:'POST',body:['adjustment','volunteerAccountId'],maxBodyBytes:8192},
  respondToAccommodation:{path:'/organizations/:organizationId/accommodations/:accommodationId/respond',method:'POST',body:['decision','plan','expectedVersion'],maxBodyBytes:8192},
  incidentAccess:{path:'/organizations/:organizationId/incidents/access',method:'GET'},
  setIncidentReviewer:{path:'/organizations/:organizationId/incidents/reviewer',method:'POST',body:['membershipId','expectedVersion']},
  incidentList:{path:'/organizations/:organizationId/incidents',method:'GET'},
  incidentDetails:{path:'/organizations/:organizationId/incidents/:incidentId',method:'GET'},
  reviewIncident:{path:'/organizations/:organizationId/incidents/:incidentId/review',method:'POST',body:['assessment'],maxBodyBytes:8000},
  submitIncident:{path:'/organizations/:organizationId/incidents/report',method:'POST',body:['facts','occurredAt'],maxBodyBytes:16000},
  staffMembers:{path:'/organizations/:organizationId/memberships',method:'GET'},
  staffMember:{path:'/organizations/:organizationId/memberships/:membershipId',method:'GET'},
  staffInvitations:{path:'/organizations/:organizationId/invitations',method:'GET'},
  staffInvitation:{path:'/organizations/:organizationId/invitations/:invitationId',method:'GET'},
  createStaffInvitation:{path:'/organizations/:organizationId/invitations',method:'POST',body:['email','preset','grants'],optionalBody:['volunteerGrants']},
  resendStaffInvitation:{path:'/organizations/:organizationId/invitations/:invitationId/resend',method:'POST',body:['expectedVersion']},
  revokeStaffInvitation:{path:'/organizations/:organizationId/invitations/:invitationId/revoke',method:'POST',body:['expectedVersion']},
  replaceStaffGrants:{path:'/organizations/:organizationId/memberships/:membershipId/grants',method:'PATCH',body:['expectedVersion','grants'],optionalBody:['preset','volunteerGrants']},
  revokeStaffMembership:{path:'/organizations/:organizationId/memberships/:membershipId/revoke',method:'POST',body:['expectedVersion']},
  staffContinuity:{path:'/organizations/:organizationId/staff-continuity',method:'GET',optionalQuery:['cursor']},
  changeStaffContinuity:{path:'/organizations/:organizationId/staff-continuity',method:'PATCH',body:['kind','workId','expectedEventId','recipientId','durationDays']},
  ownershipTransfer:{path:'/organizations/:organizationId/ownership-transfer',method:'GET'},
  requestOwnershipTransfer:{path:'/organizations/:organizationId/ownership-transfer',method:'POST',body:['targetMembershipId','expectedOwnerVersion','expectedTargetVersion']},
  acceptOwnershipTransfer:{path:'/organizations/:organizationId/ownership-transfer/:transferId/accept',method:'POST',body:['expectedVersion']},
  cancelOwnershipTransfer:{path:'/organizations/:organizationId/ownership-transfer/:transferId/revoke',method:'POST',body:['expectedVersion']},
  createLocation:{path:'/organizations/:organizationId/locations',method:'POST',body:['name']},
  calendarSettingsAvailability:{path:'/organizations/:organizationId/calendar-settings',method:'GET'},
  openCalendarSettings:{path:'/organizations/:organizationId/calendar-settings',method:'GET'},
  schedule:{path:'/organizations/:organizationId/volunteer-schedule',method:'GET',query:[...scoped,'from','until'],optionalQuery:['cursor']},
  occurrence:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId',method:'GET',query:scoped},
  readiness:{path:'/organizations/:organizationId/volunteer-readiness',method:'GET',query:scoped,optionalQuery:['cursor']},
  criterionEvidence:{path:'/organizations/:organizationId/volunteer-readiness/evidence',method:'GET',query:identity},
  assignmentAvailability:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId/availability',method:'GET',query:[...scoped,'personId']},
  roster:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId/roster',method:'GET',query:scoped,optionalQuery:['cursor']},
  waitlist:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId/waitlist',method:'GET',query:scoped,optionalQuery:['cursor']},
  hours:{path:'/organizations/:organizationId/volunteer-hours',method:'GET',query:scoped,optionalQuery:['cursor']},
  hoursHistory:{path:'/organizations/:organizationId/volunteer-hours/:submissionId/history',method:'GET',query:scoped,optionalQuery:['cursor']},
  corrections:{path:'/organizations/:organizationId/volunteer-corrections',method:'GET',query:scoped,optionalQuery:['cursor']},
  participationAssistant:{path:'/organizations/:organizationId/volunteer-participation-report/assistant',method:'POST',body:[...scoped,'from','until','question'],maxBodyBytes:2048},
  participationExplanation:{path:'/organizations/:organizationId/volunteer-participation-report/explain',method:'POST',body:[...scoped,'from','until']},
  participationReport:{path:'/organizations/:organizationId/volunteer-participation-report',method:'GET',query:[...scoped,'from','until','filter']},
  previewVolunteerImport:{path:'/organizations/:organizationId/volunteer-imports/preview',method:'POST',body:[...scoped,'csv']},
  commitVolunteerImport:{path:'/organizations/:organizationId/volunteer-imports/commit',method:'POST',body:[...scoped,'csv','previewDigest']},
  serviceHistory:{path:'/organizations/:organizationId/volunteer-service-history',method:'GET',query:scoped,optionalQuery:['personId','cursor']},
  volunteers:{path:'/organizations/:organizationId/volunteers',method:'GET',query:scoped,optionalQuery:['cursor']},
  searchVolunteers:{path:'/organizations/:organizationId/volunteers/search',method:'POST',body:[...scoped,'search'],optionalBody:['cursor']},
  volunteerGrants:{path:'/organizations/:organizationId/memberships/:membershipId/volunteer-grants',method:'GET'},
  replaceVolunteerGrants:{path:'/organizations/:organizationId/memberships/:membershipId/volunteer-grants',method:'PATCH',body:['expectedVersion','grants']},
  createOccurrence:{path:'/organizations/:organizationId/volunteer-schedule',method:'POST',body:[...scoped,'title','startsAt','endsAt','capacity'],optionalBody:['onboardingEventId']},
  createRole:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId/roles',method:'POST',body:[...scoped,'name','capacity']},
  createCriterion:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId/roles/:roleId/criteria',method:'POST',body:[...scoped,'name']},
  publishOccurrence:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId/publish',method:'POST',body:scoped},
  createVolunteer:{path:'/organizations/:organizationId/volunteers',method:'POST',body:[...scoped,'displayName']},
  openReadiness:{path:'/organizations/:organizationId/volunteer-readiness',method:'POST',body:identity},
  decideReadiness:{path:'/organizations/:organizationId/volunteer-readiness/decision',method:'POST',body:[...identity,'state','evidenceNote'],optionalBody:['expectedDecisionId']},
  recordEvidence:{path:'/organizations/:organizationId/volunteer-readiness/evidence',method:'POST',body:[...identity,'criterionId','state','validFrom','validUntil','note','expectedEvidenceId']},
  recruitmentOverview:{path:'/organizations/:organizationId/volunteer-recruitment/:occurrenceId/overview',method:'POST',body:scoped},
  setRecruitmentListing:{path:'/organizations/:organizationId/volunteer-recruitment/:occurrenceId/listing',method:'POST',body:[...scoped,'listed']},
  decideRecruitmentIntake:{path:'/organizations/:organizationId/volunteer-recruitment/:occurrenceId/decision',method:'POST',body:[...scoped,'applicantId','expectedDecisionId','outcome','message']},
  saveRecruitmentForm:{path:'/organizations/:organizationId/volunteer-recruitment/:occurrenceId/form',method:'POST',body:[...scoped,'version','fields'],maxBodyBytes:6144},
  createVolunteerInvitation:{path:'/organizations/:organizationId/volunteer-invitations',method:'POST',body:[...identity,'email'],optionalBody:['offerId']},
  groupBookings:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId',method:'GET',query:scoped},
  reserveGroupBooking:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId',method:'POST',body:[...scoped,'roleId','name','places']},
  assignGroupPlace:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/assign',method:'POST',body:[...scoped,'personId']},
  admitGroupApplicant:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/admit',method:'POST',body:[...scoped,'personId','applicantId']},
  createGroupSignupLink:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/signup-link',method:'POST',body:[...scoped,'token']},
  revokeGroupSignupLink:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/revoke-signup-link',method:'POST',body:[...scoped,'linkId']},
  releaseGroupPlaces:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/release',method:'POST',body:scoped},
  decideGroupRelease:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/release-decision',method:'POST',body:[...scoped,'changeId','decision']},
  decideGroupIncrease:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/increase-decision',method:'POST',body:[...scoped,'changeId','decision']},
  decideGroupMove:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/move-decision',method:'POST',body:[...scoped,'changeId','decision','targetOccurrenceId','targetRoleId']},
  changeGroupLeader:{path:'/organizations/:organizationId/volunteer-groups/:occurrenceId/:bookingId/leader',method:'POST',body:[...scoped,'email']},
  assign:{path:'/organizations/:organizationId/volunteer-assignments',method:'POST',body:identity},
  registerWalkIn:{path:'/organizations/:organizationId/volunteer-walk-ins',method:'POST',body:identity},
  joinWaitlist:{path:'/organizations/:organizationId/volunteer-occurrences/:occurrenceId/waitlist',method:'POST',body:[...scoped,'roleId','personId']},
  offerWaitlist:{path:'/organizations/:organizationId/volunteer-waitlist/:waitlistId/offers',method:'POST',body:[...scoped,'expiresAt']},
  leaveWaitlist:{path:'/organizations/:organizationId/volunteer-waitlist/:waitlistId/withdraw',method:'POST',body:[...scoped,'reason']},
  confirmOffer:{path:'/organizations/:organizationId/volunteer-offers/:offerId/confirm',method:'POST',body:[...scoped,'confirmationNote']},
  withdrawOffer:{path:'/organizations/:organizationId/volunteer-offers/:offerId/withdraw',method:'POST',body:[...scoped,'reason']},
  cancelAssignment:{path:'/organizations/:organizationId/volunteer-assignments/:assignmentId/cancel',method:'POST',body:[...scoped,'reason']},
  checkIn:{path:'/organizations/:organizationId/volunteer-assignments/:assignmentId/check-in',method:'POST',body:scoped},
  checkOut:{path:'/organizations/:organizationId/volunteer-assignments/:assignmentId/check-out',method:'POST',body:scoped},
  recordPresence:{path:'/organizations/:organizationId/volunteer-assignments/:assignmentId/presence',method:'POST',body:[...scoped,'state','expectedEventId','reason','confirmation']},
  submitHours:{path:'/organizations/:organizationId/volunteer-assignments/:assignmentId/hours',method:'POST',body:[...scoped,'startAt','endAt','breakMinutes']},
  reviewHours:{path:'/organizations/:organizationId/volunteer-hours/:submissionId/review',method:'POST',body:[...scoped,'decision','approvedMinutes','reason'],optionalBody:['expectedDecisionId']},
  recordClarification:{path:'/organizations/:organizationId/volunteer-hours/:submissionId/clarification',method:'POST',body:[...scoped,'expectedDecisionId','response']},
  requestCorrection:{path:'/organizations/:organizationId/volunteer-assignments/:assignmentId/corrections',method:'POST',body:[...scoped,'reason']},
  resolveCorrection:{path:'/organizations/:organizationId/volunteer-corrections/:correctionId/resolve',method:'POST',body:[...scoped,'expectedDecisionId','checkedInAt','checkedOutAt','approvedMinutes','reason']},
}
const unavailable=()=>new Error('Workflow service unavailable')
const invalid=()=>new Error('Invalid workflow request')
const validId=(v:unknown):v is string=>typeof v==='string' && v.length>0 && v.length<=256 && v!=='.' && v!=='..' && !/[\/\\\p{Cc}]/u.test(v)
function validStaffGrants(value:unknown):boolean {
  return Array.isArray(value) && value.length<=32 && value.every(entry=>{
    if(!entry || typeof entry!=='object' || Array.isArray(entry) || Object.keys(entry).sort().join(',')!=='action,scope' || !validId(entry.action))return false
    const scope=entry.scope
    if(!scope || typeof scope!=='object' || Array.isArray(scope))return false
    const keys=Object.keys(scope).sort().join(',')
    if(scope.kind==='organization')return keys==='kind'
    if(scope.kind!=='program_location' || !['kind,programId','kind,locationId','kind,locationId,programId'].includes(keys))return false
    return (scope.programId===undefined || validId(scope.programId)) && (scope.locationId===undefined || validId(scope.locationId))
  })
}
type NativeSession={token:string;expiresAt:number}
type SessionVault={load:()=>Promise<NativeSession|null>;save:(session:NativeSession)=>Promise<boolean>;clear:()=>Promise<boolean>}

/** The bearer stays in main and optional OS-protected storage. The renderer
 * cannot select an origin, path, credentials or headers. */
export function createWorkflowService(options:{origin:string;openApproval:ApprovalOpener;openProvider?:(url:string)=>Promise<void>;fetcher?:typeof fetch;vault?:SessionVault;handoff:(options:{origin:string;openApproval:ApprovalOpener;fetcher?:typeof fetch})=>Promise<NativeSession>}) {
  if(options.origin!=='https://dev.ovelle.org' && options.origin!=='https://ovelle.org')throw unavailable()
  const fetcher:typeof fetch=(input,init)=>(options.fetcher ?? fetch)(input,init), handoff=options.handoff
  let session:NativeSession|null=null,candidate:NativeSession|null=null,generation=0,pending:Promise<void>|null=null,signingOut:Promise<{revoked:boolean;localCleared:boolean}>|null=null,persistent=false
  let vaultWork:Promise<unknown>=Promise.resolve()
  function enqueue<T>(work:()=>Promise<T>):Promise<T>{const next=vaultWork.then(work,work);vaultWork=next.then(()=>undefined,()=>undefined);return next}
  async function revoke(prior:NativeSession):Promise<boolean>{
    try {const response=await fetcher(`${options.origin}/api/v1/native/auth/logout`,{method:'POST',headers:{Authorization:`Bearer ${prior.token}`},redirect:'error',signal:AbortSignal.timeout(15_000)});return response.status===204 || response.status===401} catch {return false}
  }
  async function validateCandidate(saved:NativeSession,started:number):Promise<void>{
    if(saved.expiresAt<=Date.now()){
      if(started===generation && candidate===saved){candidate=null;if(options.vault)await enqueue(async()=>started===generation && options.vault!.clear()).catch(()=>false)}
      return
    }
    try {
      const response=await fetcher(`${options.origin}/api/v1/native/me`,{method:'GET',headers:{Authorization:`Bearer ${saved.token}`},redirect:'error',signal:AbortSignal.timeout(15_000)})
      if(started!==generation)return
      if(response.status===401){candidate=null;if(options.vault)await enqueue(async()=>started===generation && options.vault!.clear()).catch(()=>false);return}
      if(response.status===200 && /^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') ?? '')){
        const identity=await readJson(response)
        if(started===generation && saved.expiresAt>Date.now() && validNativeIdentity(identity)){session=saved;candidate=null;persistent=true}
      }
    } catch { /* Keep encrypted data for a later online attempt; do not trust it offline. */ }
  }
  let restoring:Promise<void>|null=null
  async function retryCandidate():Promise<void>{
    if(restoring)return restoring
    if(!candidate)return
    const task=validateCandidate(candidate,generation)
    restoring=task
    try{await task}finally{if(restoring===task)restoring=null}
  }
  const ready=(async()=>{
    if(!options.vault)return
    const started=generation,saved=await options.vault.load().catch(()=>null)
    if(!saved || started!==generation)return
    candidate=saved
    await retryCandidate()
  })()
  function active(){if(session && session.expiresAt<=Date.now()){session=null;persistent=false;if(options.vault)void enqueue(()=>options.vault!.clear()).catch(()=>false)}return session}
  async function signIn(openApproval = options.openApproval):Promise<void>{
    const invoked=generation
    await ready;if(signingOut)await signingOut
    if(invoked!==generation)throw unavailable()
    if(active())return
    if(candidate)await retryCandidate()
    if(invoked!==generation)throw unavailable()
    if(active())return
    if(pending)return pending
    const started=generation
    const task=(async()=>{
      const next=await handoff({origin:options.origin,openApproval,fetcher})
      if(started!==generation){await revoke(next);throw unavailable()}
      session=next;candidate=null
      const stored=options.vault?await enqueue(async()=>{
        if(started!==generation)return false
        const saved=await options.vault!.save(next).catch(()=>false)
        // Remove a previous account's persisted session if replacement fails.
        if(!saved)await options.vault!.clear().catch(()=>false)
        return saved
      }).catch(()=>false):false
      if(started!==generation)throw unavailable()
      persistent=stored
    })()
    pending=task
    try {await task} finally {if(pending===task)pending=null}
  }
  async function signOut():Promise<{revoked:boolean;localCleared:boolean}>{
    if(signingOut)return signingOut
    const hadPending=!!pending
    generation++
    const task=(async()=>{
      await ready
      const prior=session ?? candidate;session=null;candidate=null;persistent=false
      const localCleared=options.vault?await enqueue(()=>options.vault!.clear()).catch(()=>false):true
      if(!prior)return {revoked:!hadPending,localCleared}
      return {revoked:(await revoke(prior)) && !hadPending,localCleared}
    })()
    signingOut=task
    try{return await task}finally{if(signingOut===task)signingOut=null}
  }
  async function request(value:unknown):Promise<unknown>{
    await ready;if(signingOut)await signingOut
    if(!value || typeof value!=='object' || Array.isArray(value))throw invalid()
    const input=value as Record<string,unknown>,operation=input.operation
    if(typeof operation!=='string' || !Object.hasOwn(specs,operation))throw invalid()
    const spec=specs[operation],pathKeys=[...spec.path.matchAll(/:([A-Za-z]+)/g)].map(match=>match[1])
    const needsIdempotency=spec.method!=='GET' && !['searchVolunteers','participationExplanation','previewVolunteerImport'].includes(operation)
    const required=[...pathKeys,...(spec.query??[]),...(spec.body??[]),...(needsIdempotency?['idempotencyKey']:[])]
    const allowed=new Set(['operation',...required,...(spec.optionalQuery??[]),...(spec.optionalBody??[])])
    if(Object.keys(input).some(k=>!allowed.has(k)) || required.some(k=>!Object.hasOwn(input,k) || input[k]===undefined))throw invalid()
    let path=spec.path
    for(const name of pathKeys){if(!validId(input[name]))throw invalid();path=path.replace(`:${name}`,encodeURIComponent(input[name] as string))}
    const query=new URLSearchParams()
    for(const name of [...(spec.query??[]),...(spec.optionalQuery??[])])if(input[name]!==undefined){const v=input[name];if((typeof v!=='string' && !(typeof v==='number' && Number.isSafeInteger(v))) || String(v).length>(name==='cursor'?2048:256) || !String(v) || /\p{Cc}/u.test(String(v)))throw invalid();query.set(name,String(v))}
    const headers:Record<string,string>={}
    let body:string|undefined
    if(spec.method!=='GET'){
      if(needsIdempotency && (typeof input.idempotencyKey!=='string' || !/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)))throw invalid()
      const fields=[...(spec.body??[]),...(spec.optionalBody??[])],data:Record<string,unknown>={}
      for(const name of fields)if(Object.hasOwn(input,name)){
        const v=input[name]
        if((name==='grants' && operation==='replaceVolunteerGrants') || (name==='volunteerGrants' && (operation==='createStaffInvitation' || operation==='replaceStaffGrants'))){
          if(!Array.isArray(v) || v.length>100 || v.some(g=>!g || typeof g!=='object' || Array.isArray(g) || Object.keys(g).sort().join(',')!=='action,locationId,programId' || !validId(g.action) || !validId(g.programId) || !validId(g.locationId)))throw invalid()
        }else if(name==='grants' && (operation==='createStaffInvitation' || operation==='replaceStaffGrants')){
          if(!validStaffGrants(v))throw invalid()
        }else if(name==='fields' && operation==='saveRecruitmentForm'){
          if(!Array.isArray(v) || v.length>5 || v.some(field=>{
            if(!field || typeof field!=='object' || Array.isArray(field)
              || Object.keys(field).sort().join(',')!=='instructions,kind,label,required') return true
            const { instructions, kind, label, required }=field
            return typeof instructions!=='string' || typeof label!=='string' || typeof required!=='boolean'
              || (kind!=='text' && kind!=='yes_no')
          }))throw invalid()
        }else if(v!==null && typeof v!=='string' && typeof v!=='boolean' && !(typeof v==='number' && Number.isSafeInteger(v)))throw invalid()
        data[name]=v
      }
      body=JSON.stringify(data);if(Buffer.byteLength(body)>(spec.maxBodyBytes ?? (operation==='createOrganization'?1_500_000:16_384)))throw invalid()
      headers['Content-Type']='application/json';if(needsIdempotency)headers['Idempotency-Key']=input.idempotencyKey as string
    }
    const current=active();if(!current)throw new Error('Sign in required')
    headers.Authorization=`Bearer ${current.token}`
    let response:Response
    try {response=await fetcher(`${options.origin}/api/v1/native${path}${query.size?`?${query}`:''}`,{method:spec.method,headers,body,redirect:'error',signal:AbortSignal.timeout(['squarePreview','squareLink','stripePreview','stripeLink'].includes(operation)?120_000:15_000)})} catch {throw unavailable()}
    if(response.status===401){if(session===current){session=null;persistent=false;if(options.vault)await enqueue(()=>options.vault!.clear()).catch(()=>false)}throw new Error('Sign in required')}
    if(!response.ok){if(response.status===409)throw new Error('Workflow changed; refresh and retry');if(response.status===403 || response.status===404)throw new Error('Workflow unavailable or access denied');if(response.status===400)throw invalid();throw unavailable()}
    if (operation === 'accountProfile') {
      const value = await readJson(response, 8192)
      if (!validNativeIdentity(value) || active() !== current || signingOut) throw unavailable()
      const { displayName, email } = value.account
      return { displayName, email } satisfies AccountProfile
    }
    if (operation==='calendarSettingsAvailability' || operation==='openCalendarSettings') {
      const access=await readJson(response,1024) as {available?:unknown} | null
      if(!access || access.available!==true || active()!==current || signingOut || !options.openProvider)throw unavailable()
      if(operation==='calendarSettingsAvailability')return {available:true}
      const organization=input.organizationId
      if(typeof organization!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(organization))throw invalid()
      const url=new URL('/account/calendar',options.origin)
      url.searchParams.set('organization',organization)
      await options.openProvider(url.href)
      return {opened:true}
    }
    if (operation==='squareStart') {
      const sandbox=options.origin==='https://dev.ovelle.org'
      if (!sandbox && options.origin!=='https://ovelle.org') throw unavailable()
      const providerOrigin=sandbox?'https://connect.squareupsandbox.com':'https://connect.squareup.com'
      const clientIdPattern=sandbox?/^sandbox-[A-Za-z0-9_-]+$/:/^sq0id[bp]-[A-Za-z0-9_-]+$/
      const value=await readJson(response,8192)
      if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).join(',')!=='url' || typeof (value as {url?:unknown}).url!=='string' || !options.openProvider || active()!==current || signingOut) throw unavailable()
      let url:URL
      try {url=new URL((value as {url:string}).url)}catch{throw unavailable()}
      const parameters=[...url.searchParams.keys()].sort().join(',')
      if (url.origin!==providerOrigin || url.pathname!=='/oauth2/authorize' || url.username || url.password || url.hash || parameters!=='client_id,redirect_uri,scope,session,state' || !clientIdPattern.test(url.searchParams.get('client_id')??'') || url.searchParams.get('scope')!=='MERCHANT_PROFILE_READ PAYMENTS_READ' || url.searchParams.get('session')!==(sandbox?'true':'false') || url.searchParams.get('redirect_uri')!==`${options.origin}/api/v1/giving/connections/square/callback` || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('state')??'')) throw unavailable()
      await options.openProvider(url.href)
      return {opened:true}
    }
    if (operation==='stripeStart') {
      const value=await readJson(response,8192)
      if (!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).join(',')!=='url' || typeof (value as {url?:unknown}).url!=='string' || !options.openProvider || active()!==current || signingOut) throw unavailable()
      let url:URL
      try {url=new URL((value as {url:string}).url)}catch{throw unavailable()}
      const validPath=url.pathname==='/oauth/v2/authorize' || /^\/oauth\/v2\/chnlink_[A-Za-z0-9]+\/authorize$/.test(url.pathname)
      if(url.origin!=='https://marketplace.stripe.com' || !validPath || url.username || url.password || url.hash || [...url.searchParams.keys()].sort().join(',')!=='client_id,redirect_uri,state' || !/^ca_[A-Za-z0-9]+$/.test(url.searchParams.get('client_id')??'') || url.searchParams.get('redirect_uri')!==`${options.origin}/api/v1/giving/connections/stripe/callback` || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('state')??''))throw unavailable()
      await options.openProvider(url.href)
      return {opened:true}
    }
    if (operation==='justGivingStart') {
      if (options.origin!=='https://dev.ovelle.org') throw unavailable()
      const value=await readJson(response,8192)
      if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).join(',')!=='url' || typeof (value as {url?:unknown}).url!=='string' || !options.openProvider || active()!==current || signingOut)throw unavailable()
      let url:URL
      try{url=new URL((value as {url:string}).url)}catch{throw unavailable()}
      if(url.origin!=='https://app.blackbaud.com' || url.pathname!=='/oauth/authorize' || url.username || url.password || url.hash || [...url.searchParams.keys()].sort().join(',')!=='client_id,redirect_uri,response_type,state' || !/^[A-Za-z0-9-]{1,191}$/.test(url.searchParams.get('client_id')??'') || url.searchParams.get('response_type')!=='code' || url.searchParams.get('redirect_uri')!=='https://dev.ovelle.org/api/v1/giving/connections/justgiving/callback' || !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('state')??''))throw unavailable()
      await options.openProvider(url.href)
      return {opened:true}
    }
    const result=await readJson(response, operation === 'eventDrafts' || operation === 'occurrence' ? 1_500_000 : 1_048_576)
    if(active()!==current || signingOut)throw unavailable()
    return result
  }
  async function status(){await ready;if(signingOut)await signingOut;return {signedIn:!!active(),persistent}}
  return Object.freeze({signIn,signOut,status,request})
}

function validNativeIdentity(value:unknown):value is { account: AccountProfile }{
  if(!value || typeof value!=='object' || Array.isArray(value))return false
  const body=value as Record<string,unknown>, account=body.account, session=body.session
  if(!account || typeof account!=='object' || Array.isArray(account) || !session || typeof session!=='object' || Array.isArray(session) || body.csrfToken!==null)return false
  const a=account as Record<string,unknown>,s=session as Record<string,unknown>
  return validId(a.id) && typeof a.email==='string' && a.email.length>0 && a.email.length<=320 && typeof a.displayName==='string' && a.displayName.length>0 && a.displayName.length<=256
    && (a.verifiedAt===null || (Number.isSafeInteger(a.verifiedAt) && (a.verifiedAt as number)>=0))
    && (s.assurance==='authenticated' || s.assurance==='passkey') && ['password','passkey','oidc','saml'].includes(s.method as string)
    && Number.isSafeInteger(s.authenticatedAt) && (s.authenticatedAt as number)>=0 && (s.passkeyVerifiedAt===null || (Number.isSafeInteger(s.passkeyVerifiedAt) && (s.passkeyVerifiedAt as number)>=0))
}

async function readJson(response:Response, limit=1_048_576):Promise<unknown>{
  if(!response.body)throw unavailable()
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0
  try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();throw unavailable()}chunks.push(value)}} catch {throw unavailable()}
  try {return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown} catch {throw unavailable()}
}
