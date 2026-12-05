import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkflowService } from './workflow-service.ts'
const origin='https://dev.ovelle.org',token='T'.repeat(43)
const auth=async()=>({token,expiresAt:Date.now()+60_000})
const identity={account:{id:'account',email:'volunteer@example.test',displayName:'Volunteer',verifiedAt:1},session:{assurance:'authenticated',method:'oidc',authenticatedAt:1,passkeyVerifiedAt:null},csrfToken:null}

test('uses the production account origin without opening development provider authorization',async()=>{
 const calls=[],opened=[]
 const service=createWorkflowService({origin:'https://ovelle.org',handoff:auth,openApproval:async()=>{},openProvider:async url=>opened.push(url),fetcher:async url=>{calls.push(String(url));return Response.json({url:'https://connect.squareupsandbox.com/oauth2/authorize'})}})
 await service.signIn()
 for(const operation of ['squareStart','stripeStart','justGivingStart']) {
  await assert.rejects(service.request({operation,organizationId:'org-a',idempotencyKey:'connection-key-1234'}),/unavailable/)
 }
 assert.deepEqual(opened,[])
 assert.equal(calls[0],'https://ovelle.org/api/v1/native/organizations/org-a/giving/connections/square/start')
})

test('opens the exact owner calendar settings in a browser without forwarding native credentials',async()=>{
 const calls=[],opened=[]
 let reply=Response.json({available:true})
 const service=createWorkflowService({origin:'https://ovelle.org',handoff:auth,openApproval:async()=>{},
   openProvider:async url=>opened.push(url),fetcher:async (url,init)=>{calls.push({url:String(url),init});return reply.clone()}})
 await service.signIn()
 assert.deepEqual(await service.request({operation:'calendarSettingsAvailability',organizationId:'org-b'}),{available:true})
 assert.deepEqual(opened,[])
 assert.deepEqual(await service.request({operation:'openCalendarSettings',organizationId:'org-b'}),{opened:true})
 assert.deepEqual(opened,['https://ovelle.org/account/calendar?organization=org-b'])
 assert.equal(calls[0].url,'https://ovelle.org/api/v1/native/organizations/org-b/calendar-settings')
 assert.equal(calls[0].init.method,'GET')
 assert.equal(calls[0].init.headers.Authorization,`Bearer ${token}`)
 await assert.rejects(service.request({operation:'openCalendarSettings',organizationId:'org-b',url:'https://evil.example'}),/Invalid/)
 reply=Response.json({error:'not_found'},{status:404})
 await assert.rejects(service.request({operation:'openCalendarSettings',organizationId:'org-b'}),/unavailable/)
 assert.equal(opened.length,1)
})

test('opens only the fixed Square sandbox authorization URL outside the renderer',async()=>{
 const opened=[],url=new URL('https://connect.squareupsandbox.com/oauth2/authorize')
 for(const [key,value] of Object.entries({client_id:'sandbox-fixture',scope:'MERCHANT_PROFILE_READ PAYMENTS_READ',session:'true',state:'s'.repeat(43),redirect_uri:`${origin}/api/v1/giving/connections/square/callback`}))url.searchParams.set(key,value)
 let reply=url.href
 const service=createWorkflowService({origin,handoff:auth,openApproval:async()=>{},openProvider:async value=>{opened.push(value)},fetcher:async()=>Response.json({url:reply})})
 await service.signIn()
 const request={operation:'squareStart',organizationId:'org-a',idempotencyKey:'connection-key-1234'}
 assert.deepEqual(await service.request(request),{opened:true})
 assert.deepEqual(opened,[url.href])
 reply=url.href.replace('connect.squareupsandbox.com','evil.example')
 await assert.rejects(service.request(request),/unavailable/)
 assert.equal(opened.length,1)
})

test('opens production Square only with the production app, callback and consent mode',async()=>{
 const opened=[],liveOrigin='https://ovelle.org',url=new URL('https://connect.squareup.com/oauth2/authorize')
 for(const [key,value] of Object.entries({client_id:'sq0idp-fixture',scope:'MERCHANT_PROFILE_READ PAYMENTS_READ',session:'false',state:'s'.repeat(43),redirect_uri:`${liveOrigin}/api/v1/giving/connections/square/callback`}))url.searchParams.set(key,value)
 let reply=url.href
 const service=createWorkflowService({origin:liveOrigin,handoff:auth,openApproval:async()=>{},openProvider:async value=>{opened.push(value)},fetcher:async()=>Response.json({url:reply})})
 await service.signIn()
 const request={operation:'squareStart',organizationId:'org-a',idempotencyKey:'connection-key-1234'}
 assert.deepEqual(await service.request(request),{opened:true})
 for(const [key,value] of Object.entries({client_id:'sandbox-fixture',session:'true',redirect_uri:`${origin}/api/v1/giving/connections/square/callback`})) {
  const invalid=new URL(url);invalid.searchParams.set(key,value);reply=invalid.href
  await assert.rejects(service.request(request),/unavailable/)
 }
 assert.deepEqual(opened,[url.href])
})

test('opens only the registered Stripe Marketplace authorization URL outside the renderer',async()=>{
 const opened=[],url=new URL('https://marketplace.stripe.com/oauth/v2/authorize')
 for(const [key,value] of Object.entries({client_id:'ca_fixture',state:'s'.repeat(43),redirect_uri:`${origin}/api/v1/giving/connections/stripe/callback`}))url.searchParams.set(key,value)
 let reply=url.href
 const service=createWorkflowService({origin,handoff:auth,openApproval:async()=>{},openProvider:async value=>{opened.push(value)},fetcher:async()=>Response.json({url:reply})})
 await service.signIn()
 const request={operation:'stripeStart',organizationId:'org-a',idempotencyKey:'connection-key-1234'}
 assert.deepEqual(await service.request(request),{opened:true});assert.deepEqual(opened,[url.href])
 const sandbox=new URL(url);sandbox.pathname='/oauth/v2/chnlink_fixture123/authorize';reply=sandbox.href
 assert.deepEqual(await service.request(request),{opened:true});assert.equal(opened[1],sandbox.href)
 reply=url.href.replace('marketplace.stripe.com','evil.example')
 await assert.rejects(service.request(request),/unavailable/)
 for(const path of ['/oauth/v2/chnlink_fixture%2Fbad/authorize','/oauth/v2/chnlink_/authorize','/oauth/v2/chnlink_fixture/authorize/other']) {
  const invalid=new URL(sandbox);invalid.pathname=path;reply=invalid.href
  await assert.rejects(service.request(request),/unavailable/)
 }
 assert.equal(opened.length,2)
})

test('opens a production Stripe link only with the production callback',async()=>{
 const liveOrigin='https://ovelle.org', opened=[]
 const url=new URL('https://marketplace.stripe.com/oauth/v2/chnlink_fixture123/authorize')
 for(const [key,value] of Object.entries({client_id:'ca_fixture',state:'s'.repeat(43),redirect_uri:`${liveOrigin}/api/v1/giving/connections/stripe/callback`}))url.searchParams.set(key,value)
 let reply=url.href
 const service=createWorkflowService({origin:liveOrigin,handoff:auth,openApproval:async()=>{},openProvider:async value=>opened.push(value),fetcher:async()=>Response.json({url:reply})})
 await service.signIn()
 const request={operation:'stripeStart',organizationId:'org-a',idempotencyKey:'connection-key-1234'}
 assert.deepEqual(await service.request(request),{opened:true})
 assert.deepEqual(opened,[url.href])
 url.searchParams.set('redirect_uri',`${origin}/api/v1/giving/connections/stripe/callback`);reply=url.href
 await assert.rejects(service.request(request),/unavailable/)
 assert.equal(opened.length,1)
})

test('opens only the fixed Blackbaud authorization URL outside the renderer',async()=>{
 const opened=[],url=new URL('https://app.blackbaud.com/oauth/authorize')
 for(const [key,value] of Object.entries({client_id:'fixture-app',redirect_uri:`${origin}/api/v1/giving/connections/justgiving/callback`,response_type:'code',state:'s'.repeat(43)}))url.searchParams.set(key,value)
 let reply=url.href
 const service=createWorkflowService({origin,handoff:auth,openApproval:async()=>{},openProvider:async value=>{opened.push(value)},fetcher:async()=>Response.json({url:reply})})
 await service.signIn()
 const request={operation:'justGivingStart',organizationId:'org-a',idempotencyKey:'connection-key-1234'}
 assert.deepEqual(await service.request(request),{opened:true});assert.deepEqual(opened,[url.href])
 reply=url.href.replace('app.blackbaud.com','evil.example')
 await assert.rejects(service.request(request),/unavailable/);assert.equal(opened.length,1)
})

test('does not return a donation report after the native session signs out',async()=>{
 let finish
 const service=createWorkflowService({origin,handoff:auth,openApproval:async()=>{},fetcher:async url=>String(url).endsWith('/native/auth/logout')?new Response(null,{status:204}):new Promise(resolve=>{finish=resolve})})
 await service.signIn()
 const pending=service.request({operation:'justGivingPreview',organizationId:'org-a'})
 while(!finish)await new Promise(resolve=>setImmediate(resolve))
 await service.signOut()
 finish(Response.json({donations:[{reference:'private'}]}))
 await assert.rejects(pending,/unavailable/)
})

test('allows only named workflow calls and keeps the bearer in main',async()=>{
 const calls=[]
 const fetcher=async(url,init)=>{calls.push({url,init});return Response.json({occurrences:[{id:'shift'}]})}
 const service=createWorkflowService({origin,fetcher,handoff:auth,openApproval:async()=>{}})
 assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
 const schedule={operation:'schedule',organizationId:'org-a',programId:'program',locationId:'site',from:1,until:100}
 await assert.rejects(service.request(schedule),/Sign in required/)
 await assert.rejects(service.request({...schedule,operation:'fetch',url:'https://evil.test'}),/Invalid/)
 await assert.rejects(service.request({...schedule,organizationId:'../other'}),/Invalid/)
 await assert.rejects(service.request({...schedule,organizationId:'..'}),/Invalid/)
 await assert.rejects(service.request({...schedule,extra:true}),/Invalid/)
 assert.equal(calls.length,0)
 assert.equal(await service.signIn(),undefined)
 assert.deepEqual(await service.status(),{signedIn:true,persistent:false})
 const result=await service.request(schedule)
 assert.deepEqual(result,{occurrences:[{id:'shift'}]});assert.equal(JSON.stringify(result).includes(token),false)
 assert.equal(calls[0].url,`${origin}/api/v1/native/organizations/org-a/volunteer-schedule?programId=program&locationId=site&from=1&until=100`)
 assert.equal(calls[0].init.headers.Authorization,`Bearer ${token}`)
 assert.equal(calls[0].init.redirect,'error')
 const body={operation:'assign',organizationId:'org-a',programId:'program',locationId:'site',occurrenceId:'shift',roleId:'role',personId:'person',idempotencyKey:'operation-key-1234'}
 await service.request(body)
 assert.deepEqual(JSON.parse(calls[1].init.body),{programId:'program',locationId:'site',occurrenceId:'shift',roleId:'role',personId:'person'})
 assert.equal(calls[1].init.headers['Idempotency-Key'],body.idempotencyKey)
 await assert.rejects(service.request({...body,idempotencyKey:'short'}),/Invalid/)
 const grant={action:'assignment.manage',programId:'program',locationId:'site'}
 await service.request({operation:'replaceVolunteerGrants',organizationId:'org-a',membershipId:'member',expectedVersion:1,grants:[grant],idempotencyKey:'operation-key-5678'})
 assert.equal(calls[2].init.method,'PATCH');assert.deepEqual(JSON.parse(calls[2].init.body),{expectedVersion:1,grants:[grant]})
 await assert.rejects(service.request({operation:'replaceVolunteerGrants',organizationId:'org-a',membershipId:'member',expectedVersion:1,grants:[{...grant,extra:true}],idempotencyKey:'operation-key-5678'}),/Invalid/)
 await service.request({operation:'searchVolunteers',organizationId:'org-a',programId:'program',locationId:'site',search:'Alice'})
 assert.equal(calls[3].url,`${origin}/api/v1/native/organizations/org-a/volunteers/search`)
 assert.equal(calls[3].init.headers['Idempotency-Key'],undefined);assert.equal(JSON.parse(calls[3].init.body).search,'Alice')
 const organization={operation:'createOrganization',name:'Fixture',contactEmail:'fixture@example.test',timeZone:'America/New_York',firstProgram:'Program',officeAddress:'Site',idempotencyKey:'organization-key-1234'}
 await service.request(organization)
 assert.equal(calls[4].url,`${origin}/api/v1/native/organizations`)
 assert.deepEqual(JSON.parse(calls[4].init.body),{name:'Fixture',contactEmail:'fixture@example.test',timeZone:'America/New_York',firstProgram:'Program',officeAddress:'Site'})
 await assert.rejects(service.request({...organization,ownerAccountId:'other'}),/Invalid/)
 await service.request({operation:'createLocation',organizationId:'org-a',name:'Pantry',idempotencyKey:'location-key-1234'})
 assert.equal(calls[5].url,`${origin}/api/v1/native/organizations/org-a/locations`)
 assert.deepEqual(JSON.parse(calls[5].init.body),{name:'Pantry'})
})

test('account profile projects identity from the active native session', async () => {
 const calls=[]
 let reply={...identity, ignored:token}
 const service=createWorkflowService({origin,handoff:auth,openApproval:async()=>{},fetcher:async(url,init)=>{
  calls.push({url,init})
  return Response.json(reply)
 }})
 await assert.rejects(service.request({operation:'accountProfile'}),/Sign in required/)
 await service.signIn()
 await assert.rejects(service.request({operation:'accountProfile',accountId:'other'}),/Invalid/)
 assert.deepEqual(await service.request({operation:'accountProfile'}),{displayName:'Volunteer',email:'volunteer@example.test'})
 assert.equal(calls.length,1)
 assert.equal(calls[0].url,`${origin}/api/v1/native/me`)
 assert.equal(calls[0].init.headers.Authorization,`Bearer ${token}`)
 reply={account:{displayName:'Unvalidated',email:'other@example.test'}}
 await assert.rejects(service.request({operation:'accountProfile'}),/unavailable/)
})

test('staff commands use fixed native routes and reject malformed grant payloads', async () => {
 const calls=[]
 const service=createWorkflowService({origin,handoff:auth,openApproval:async()=>{},fetcher:async(url,init)=>{calls.push({url,init});return Response.json({state:'pending'})}})
 await service.signIn()
 const grant={action:'program.read',scope:{kind:'program_location',programId:'program'}}
 const command={operation:'createStaffInvitation',organizationId:'org-a',email:'staff@example.test',preset:'coordinator',grants:[grant],idempotencyKey:'staff-invite-key-1234'}
 await service.request(command)
 assert.equal(calls[0].url,`${origin}/api/v1/native/organizations/org-a/invitations`)
 assert.deepEqual(JSON.parse(calls[0].init.body),{email:command.email,preset:command.preset,grants:[grant]})
 assert.equal(calls[0].init.headers['Idempotency-Key'],command.idempotencyKey)
 await assert.rejects(service.request({...command,grants:[{...grant,scope:{kind:'organization',programId:'other'}}]}),/Invalid/)
 await assert.rejects(service.request({...command,grants:[{...grant,unexpected:true}]}),/Invalid/)
 await assert.rejects(service.request({...command,organizationId:'../other'}),/Invalid/)
 assert.equal(calls.length,1)
 await service.request({operation:'staffMembers',organizationId:'org-a'})
 assert.equal(calls[1].url,`${origin}/api/v1/native/organizations/org-a/memberships`)
})

test('revocation and concurrent sign-out cannot revive a native session',async()=>{
 let finish
 const handoff=()=>new Promise(resolve=>{finish=resolve})
 const service=createWorkflowService({origin,handoff,fetcher:async()=>new Response(null,{status:204}),openApproval:async()=>{}})
 const pending=service.signIn()
 await Promise.resolve()
 assert.deepEqual(await service.signOut(),{revoked:false,localCleared:true})
 finish({token,expiresAt:Date.now()+60_000})
 await assert.rejects(pending,/unavailable/)
 assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
 const signed=createWorkflowService({origin,handoff:auth,fetcher:async()=>new Response(null,{status:204}),openApproval:async()=>{}})
 await signed.signIn();assert.deepEqual(await signed.signOut(),{revoked:true,localCleared:true});assert.deepEqual(await signed.status(),{signedIn:false,persistent:false})
})

test('clears a revoked session and rejects oversized service replies',async()=>{
 let mode='unauthorized'
 const fetcher=async()=>mode==='unauthorized'?new Response(null,{status:401}):new Response('x'.repeat(1_048_577),{status:200})
 const service=createWorkflowService({origin,handoff:auth,fetcher,openApproval:async()=>{}})
 await service.signIn()
 await assert.rejects(service.request({operation:'organizations'}),/Sign in required/)
 assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
 mode='large';await service.signIn()
 await assert.rejects(service.request({operation:'organizations'}),/unavailable/)
 assert.throws(()=>createWorkflowService({origin:'https://evil.test',handoff:auth,openApproval:async()=>{}}),/unavailable/)
})

test('restored sessions require online validation and sign-out clears the vault',async()=>{
 const saved=await auth();let stored=saved,requests=[]
 const vault={load:async()=>stored,save:async(value)=>{stored=value;return true},clear:async()=>{stored=null;return true}}
 const service=createWorkflowService({origin,vault,handoff:auth,openApproval:async()=>{},fetcher:async(url)=>{requests.push(url);return String(url).endsWith('/native/me')?Response.json(identity):new Response(null,{status:204})}})
 assert.deepEqual(await service.status(),{signedIn:true,persistent:true})
 assert.deepEqual(await service.signOut(),{revoked:true,localCleared:true});assert.equal(stored,null)
 assert.deepEqual(requests,[`${origin}/api/v1/native/me`,`${origin}/api/v1/native/auth/logout`])
 stored=saved
 const offline=createWorkflowService({origin,vault,handoff:auth,openApproval:async()=>{},fetcher:async()=>{throw Error('offline')}})
 assert.deepEqual(await offline.status(),{signedIn:false,persistent:false});assert.deepEqual(stored,saved)
 assert.deepEqual(await offline.signOut(),{revoked:false,localCleared:true});assert.equal(stored,null)
 stored=saved
 const rejected=createWorkflowService({origin,vault,handoff:auth,openApproval:async()=>{},fetcher:async()=>new Response(null,{status:401})})
 assert.deepEqual(await rejected.status(),{signedIn:false,persistent:false});assert.equal(stored,null)
})

test('does not trust unrelated successful responses to restore or revoke a session',async()=>{
 const saved=await auth();let stored=saved
 const vault={load:async()=>stored,save:async()=>true,clear:async()=>{stored=null;return true}}
 for(const response of [()=>new Response(null,{status:204}),()=>new Response('<html>proxy</html>',{status:200}),()=>Response.json({account:{id:'account'}}),()=>Response.json({...identity,csrfToken:'browser-only'})]){
  stored=saved
  const service=createWorkflowService({origin,vault,handoff:auth,openApproval:async()=>{},fetcher:async()=>response()})
  assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
 }
 stored=saved
 const service=createWorkflowService({origin,vault,handoff:auth,openApproval:async()=>{},fetcher:async(url)=>String(url).endsWith('/native/me')?Response.json(identity):new Response('unexpected',{status:200})})
 assert.deepEqual(await service.status(),{signedIn:true,persistent:true})
 assert.deepEqual(await service.signOut(),{revoked:false,localCleared:true})
})

test('sign-out waits for an in-progress vault write and removes it',async()=>{
 let stored=null,finishSave,startedSave
 const started=new Promise(resolve=>{startedSave=resolve})
 const vault={load:async()=>null,save:async(value)=>{startedSave();await new Promise(resolve=>{finishSave=resolve});stored=value;return true},clear:async()=>{stored=null;return true}}
 const service=createWorkflowService({origin,vault,handoff:auth,openApproval:async()=>{},fetcher:async()=>new Response(null,{status:204})})
 const login=service.signIn();await started
 const logout=service.signOut();finishSave()
 await assert.rejects(login,/unavailable/);assert.deepEqual(await logout,{revoked:false,localCleared:true})
 assert.equal(stored,null);assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
})

test('a failed secure save removes the previous stored account when possible',async()=>{
 const old={token:'O'.repeat(43),expiresAt:Date.now()+60_000};let stored=old
 const vault={load:async()=>stored,save:async()=>false,clear:async()=>{stored=null;return true}}
 const service=createWorkflowService({origin,vault,handoff:auth,openApproval:async()=>{},fetcher:async()=>{throw Error('offline')}})
 assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
 await service.signIn()
 assert.deepEqual(await service.status(),{signedIn:true,persistent:false});assert.equal(stored,null)
})

test('retries an offline saved session when sign-in is requested after reconnecting',async()=>{
 let stored=await auth(),online=false,handoffs=0,checks=0
 const vault={load:async()=>stored,save:async()=>true,clear:async()=>{stored=null;return true}}
 const service=createWorkflowService({origin,vault,handoff:async()=>{handoffs++;return auth()},openApproval:async()=>{},fetcher:async()=>{checks++;if(!online)throw Error('offline');return Response.json(identity)}})
 assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
 online=true
 await Promise.all([service.signIn(),service.signIn()])
 assert.deepEqual(await service.status(),{signedIn:true,persistent:true})
 assert.equal(checks,2);assert.equal(handoffs,0)
})

test('sign-out during reconnect validation cannot restore a saved session',async()=>{
 let stored=await auth(),online=false,finish,started,handedOff=false
 const pending=new Promise(resolve=>{started=resolve})
 const vault={load:async()=>stored,save:async()=>true,clear:async()=>{stored=null;return true}}
 const service=createWorkflowService({origin,vault,handoff:async()=>{handedOff=true;return auth()},openApproval:async()=>{},fetcher:async(url)=>{
  if(String(url).endsWith('/logout'))return new Response(null,{status:204})
  if(!online)throw Error('offline')
  started();return new Promise(resolve=>{finish=resolve})
 }})
 assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
 online=true
 const login=service.signIn();await pending
 const logout=await service.signOut();finish(Response.json(identity))
 await assert.rejects(login,/unavailable/)
 assert.deepEqual(logout,{revoked:true,localCleared:true});assert.equal(stored,null);assert.equal(handedOff,false)
 assert.deepEqual(await service.status(),{signedIn:false,persistent:false})
})
