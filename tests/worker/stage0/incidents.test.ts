import { beforeEach, expect, it } from 'vitest'
import type { SendEmail } from '@cloudflare/workers-types'
import worker from '../../../src/cloudflare/worker-production'
import { issueSession, revokeSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { databaseFixture } from './database'

let f: Awaited<ReturnType<typeof databaseFixture>>
let owner: IssuedSession, reviewer: IssuedSession, coordinator: IssuedSession, outsider: IssuedSession
let volunteer: IssuedSession, unlinked: IssuedSession
let outbound: number
const origin='https://ovelle.org'
const native='/api/v1/native/organizations/org-a'
const portal='/api/v1/volunteer'

function call(path:string, actor?:IssuedSession, body?:object, key='incident-fixture-key') {
  const headers=new Headers({'CF-Connecting-IP':'192.0.2.9'})
  if(actor?.principal.transport==='desktop')headers.set('Authorization',`Bearer ${actor.token}`)
  if(actor?.principal.transport==='browser'){
    headers.set('Cookie',`__Host-ovelle_session=${actor.token}`)
    if(body&&actor.csrfToken){headers.set('Origin',origin);headers.set('X-CSRF-Token',actor.csrfToken)}
  }
  if(body){headers.set('Content-Type','application/json');headers.set('Idempotency-Key',key)}
  const request = new Request(origin+path,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body)}) as Parameters<typeof worker.fetch>[0]
  Object.defineProperty(request,'cf',{value:{colo:'TST'}})
  return worker.fetch(request,{
    APP_ENV:'production', AUTH_ORIGIN:origin, AUTH_RP_ID:'ovelle.org', AUTH_EMAIL_FROM:'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY:'fixture-site',TURNSTILE_SECRET_KEY:'fixture-secret',AUTH_ADMISSION_KEY:'A'.repeat(43),
    DB:f.db,AUTH_EMAIL:{send:async()=>{outbound++;return {messageId:'fixture'}}} as unknown as SendEmail,
    ASSETS:{fetch:async()=>new Response('asset')}, STORAGE:{},R2_ACCOUNT_ID:'fixture',R2_BUCKET_NAME:'fixture',
  })
}

beforeEach(async()=>{
  f=await databaseFixture()
  f.ctx.clock.now=Date.now
  for(const account of ['a','c']){
    await f.execute('INSERT INTO passkey_users(account_id,user_handle) VALUES(?,?)',account,account.repeat(43)).run()
    await f.execute(`INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
      VALUES(?,?,'AA',0,'singleDevice',0,'[]','Fixture',?)`,'key-'+account,account,Date.now()).run()
  }
  owner=await issueSession(f.ctx,{accountId:'a',method:'passkey'},'desktop')
  reviewer=await issueSession(f.ctx,{accountId:'c',method:'passkey'},'desktop')
  coordinator=await issueSession(f.ctx,{accountId:'d',method:'passkey'},'desktop')
  outsider=await issueSession(f.ctx,{accountId:'b',method:'passkey'},'desktop')
  volunteer=await issueSession(f.ctx,{accountId:'b',method:'password'},'browser')
  unlinked=await issueSession(f.ctx,{accountId:'d',method:'password'},'browser')
  outbound=0
  const now=Date.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('incident-shift','org-a','a1','ax','Food distribution',?,?,2,'published')",now+60_000,now+3_600_000),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','incident-shift','pack','Packer',2)"),
    f.execute("INSERT INTO volunteer_people VALUES('incident-volunteer','org-a','First volunteer',?)",now),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','incident-shift','pack','incident-volunteer','ready','a',?)",now),
  ])
  const invite=await call(native+'/volunteer-invitations',owner,{programId:'a1',locationId:'ax',personId:'incident-volunteer',email:'b@example.test',roleId:'pack',occurrenceId:'incident-shift'})
  expect(invite.status).toBe(201)
  const {url}=await invite.json() as {url:string}
  expect((await call(portal+'/invitation/accept',volunteer,{token:new URL(url).hash.slice(1)})).status).toBe(200)
  await f.execute(`INSERT INTO volunteer_group_bookings(organization_id,id,occurrence_id,role_id,name,reserved_places,held_places,leader_account_id,created_at)
    VALUES('org-a','incident-group','incident-shift','pack','A group',1,1,'d',?)`,now).run()
})

async function assign() {
  const response=await call(native+'/incidents/reviewer',owner,{membershipId:'mc-a',expectedVersion:0})
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({membershipId:'mc-a',version:1})
}

it('accepts a verified volunteer concern without a shift and restricts case details to the designated reviewer',async()=>{
  const path=native+'/incidents'
  expect((await call(path,owner)).status).toBe(404)
  expect(await (await call(path+'/access',owner)).json()).toEqual({manage:true,review:false,report:false,reviewer:{membershipId:null,version:0}})
  expect(await (await call(portal+'/incidents',volunteer)).json()).toEqual({organizations:[{id:'org-a',name:'A',hasReviewer:false}]})
  expect((await call(portal+'/group-bookings',unlinked)).status).toBe(200)
  expect(await (await call(portal+'/incidents',unlinked)).json()).toEqual({organizations:[]})
  expect((await call(portal+'/incidents/org-b',volunteer,{facts:'Wrong organization',occurredAt:null})).status).toBe(404)
  const occurredAt=Date.now()-60000
  const response=await call(portal+'/incidents/org-a',volunteer,{facts:'A concern unrelated to the shift',occurredAt})
  expect(response.status).toBe(201)
  const {id}=await response.json() as {id:string}
  expect((await call(path+'/'+id,reviewer)).status).toBe(404)
  await assign()
  expect(await (await call(portal+'/incidents',volunteer)).json()).toEqual({organizations:[{id:'org-a',name:'A',hasReviewer:true}]})
  const list=await (await call(path,reviewer)).json()
  expect(list).toEqual({incidents:[{id,occurredAt,reportedAt:expect.any(Number),reviewedAt:null}]})
  expect(await (await call(path+'/'+id,reviewer)).json()).toEqual({
    id,occurredAt,reportedAt:expect.any(Number),reviewedAt:null,facts:'A concern unrelated to the shift',assessment:null,
  })
  for(const actor of [owner,coordinator,outsider]){
    expect((await call(path,actor)).status).toBe(404)
    expect((await call(path+'/'+id,actor)).status).toBe(404)
  }
  expect((await call(path+'/'+id)).status).toBe(401)
  expect((await call(portal+'/incidents/org-a',volunteer)).status).toBe(405)
  expect(JSON.stringify(await (await call(portal+'/placements',volunteer)).json())).not.toContain('A concern unrelated to the shift')
  expect(outbound).toBe(0)
})

it('guards reviewer assignment, records a separate audit trail and deduplicates reports and review retries',async()=>{
  const path=native+'/incidents'
  expect((await call(path+'/reviewer',coordinator,{membershipId:'mc-a',expectedVersion:0})).status).toBe(404)
  expect((await call(path+'/reviewer',owner,{membershipId:'md-a',expectedVersion:0})).status).toBe(404)
  await assign()
  await assign()
  expect((await call(path+'/reviewer',owner,{membershipId:'owner:org-a',expectedVersion:0})).status).toBe(409)
  const payload={facts:'First factual report',occurredAt:null}
  const send=()=>call(portal+'/incidents/org-a',volunteer,payload,'same-report-retry-key')
  const results=await Promise.all([send(),send()])
  const receipts=await Promise.all(results.map(result=>result.json())) as {id:string}[]
  expect(receipts[0]).toEqual(receipts[1])
  expect((await call(portal+'/incidents/org-a',volunteer,{...payload,facts:'Changed'},'same-report-retry-key')).status).toBe(409)
  const detail=path+'/'+receipts[0].id
  const review=()=>call(detail+'/review',reviewer,{assessment:'First staff assessment'},'same-review-retry-key')
  expect((await review()).status).toBe(200)
  expect((await review()).status).toBe(200)
  expect((await call(detail+'/review',reviewer,{assessment:'Different assessment'},'other-review-command')).status).toBe(409)
  expect(await (await call(detail,reviewer)).json()).toMatchObject({facts:'First factual report',assessment:'First staff assessment',reviewedAt:expect.any(Number)})
  for(const table of ['incident_reviewer_events','incident_reports','incident_reviews']){
    expect(await f.execute(`SELECT count(*) AS count FROM ${table}`).first('count')).toBe(1)
    await expect(f.execute(`DELETE FROM ${table}`).run()).rejects.toThrow(/incident_.*_immutable/)
  }
  expect(await f.execute("SELECT count(*) AS count FROM audit_events WHERE action LIKE 'incident.%'").first('count')).toBe(0)
  expect(outbound).toBe(0)
})

it('revokes review on membership changes or session revocation and keeps self-reports out of the review queue',async()=>{
  await assign()
  const path=native+'/incidents'
  const result=await call(path+'/report',reviewer,{facts:'Own staff report',occurredAt:null})
  expect(result.status).toBe(201)
  const {id}=await result.json() as {id:string}
  expect(await (await call(path,reviewer)).json()).toEqual({incidents:[]})
  expect((await call(path+'/'+id,reviewer)).status).toBe(404)
  await f.execute("UPDATE organization_memberships SET version=version+1,state='revoked' WHERE id='mc-a'").run()
  expect((await call(path,reviewer)).status).toBe(404)
  expect(await (await call(portal+'/incidents',volunteer)).json()).toEqual({organizations:[{id:'org-a',name:'A',hasReviewer:false}]})
  expect((await call(path+'/reviewer',owner,{membershipId:'owner:org-a',expectedVersion:1},'replace-active-reviewer')).status).toBe(200)
  expect((await call(path+'/'+id,owner)).status).toBe(200)
  await revokeSession(f.ctx,owner.principal,owner.principal.sessionId)
  expect((await call(path+'/'+id,owner)).status).toBe(401)
})

it('requires a verified organization relationship and refuses invalid or future occurrence times',async()=>{
  await assign()
  const path=portal+'/incidents/org-a'
  expect((await call(path,unlinked,{facts:'Unlinked reporter',occurredAt:null})).status).toBe(404)
  for(const input of [{facts:' ',occurredAt:null},{facts:'Future',occurredAt:Date.now()+600000},
    {facts:'Unknown field',occurredAt:null,organizationId:'org-b'},{facts:'Incomplete'}]){
    expect((await call(path,volunteer,input)).status).toBe(400)
  }
  expect(await f.execute('SELECT count(*) AS count FROM incident_reports').first('count')).toBe(0)
})

it('requires recent owner verification and keeps intake open when the reviewer loses their last passkey',async()=>{
  const path=native+'/incidents/reviewer'
  f.ctx.clock.now=()=>Date.now()-310_000
  const stale=await issueSession(f.ctx,{accountId:'a',method:'passkey'},'desktop')
  f.ctx.clock.now=Date.now
  expect((await call(path,stale,{membershipId:'mc-a',expectedVersion:0})).status).toBe(404)
  await assign()
  await f.execute("UPDATE passkey_credentials SET disabled_at=?,version=version+1 WHERE id='key-c'",Date.now()).run()
  expect(await (await call(portal+'/incidents',volunteer)).json()).toEqual({organizations:[{id:'org-a',name:'A',hasReviewer:false}]})
  expect((await call(native+'/incidents',reviewer)).status).toBe(404)
})

it('keeps practical adjustments separate from incidents, rosters and group leaders',async()=>{
  const path=native+'/accommodations'
  const own=portal+'/accommodations'
  const adjustment='A seated sorting station would help me participate'
  await assign()
  expect((await call(path,reviewer)).status).toBe(404)
  expect(await (await call(own,volunteer)).json()).toEqual({organizations:[],requests:[]})
  expect((await call(path+'/reviewer',reviewer,{membershipId:'mc-a',expectedVersion:0})).status).toBe(404)
  expect((await call(path+'/reviewer',owner,{membershipId:'mc-a',expectedVersion:0})).status).toBe(200)
  expect(await (await call(own,volunteer)).json()).toEqual({organizations:[{id:'org-a',name:'A'}],requests:[]})
  expect((await call(own+'/org-a',unlinked,{adjustment})).status).toBe(404)
  expect((await call(own+'/org-b',volunteer,{adjustment})).status).toBe(404)
  expect((await call(own+'/org-a',volunteer,{adjustment,diagnosis:'unaccepted field'})).status).toBe(400)
  const assignments=await f.execute('SELECT * FROM volunteer_assignments').all()
  const readiness=await f.execute('SELECT * FROM volunteer_readiness').all()
  const send=()=>call(own+'/org-a',volunteer,{adjustment},'same-adjustment-retry')
  const [first,second]=await Promise.all([send(),send()])
  expect(first.status).toBe(201)
  expect(second.status).toBe(201)
  const {id}=await first.json() as {id:string}
  expect(await second.json()).toEqual({id})
  expect((await call(own+'/org-a',volunteer,{adjustment:'changed'},'same-adjustment-retry')).status).toBe(409)
  expect(await (await call(path+'/volunteers',reviewer)).json()).toMatchObject({volunteers:[{id:'b'}]})
  expect((await call(path+'/request',reviewer,{volunteerAccountId:'d',adjustment})).status).toBe(404)
  const assisted=await call(path+'/request',reviewer,{volunteerAccountId:'b',adjustment:'Standing rest breaks'},'assisted-adjustment-key')
  expect(assisted.status).toBe(201)
  const {id:assistedId}=await assisted.json() as {id:string}
  const expected={id,requestedAdjustment:adjustment,decision:null,version:0}
  expect(await (await call(own,volunteer)).json()).toMatchObject({requests:expect.arrayContaining([expect.objectContaining(expected),expect.objectContaining({id:assistedId,requestedAdjustment:'Standing rest breaks'})])})
  expect(await (await call(own,unlinked)).json()).toEqual({organizations:[],requests:[]})
  expect(await (await call(path,reviewer)).json()).toMatchObject({requests:expect.arrayContaining([expect.objectContaining(expected)])})
  for(const actor of [owner,coordinator,outsider]){
    expect((await call(path,actor)).status).toBe(404)
    expect((await call(path+'/volunteers',actor)).status).toBe(404)
    expect((await call(path+'/'+id+'/respond',actor,{expectedVersion:0,decision:'agreed',plan:'Wrong reviewer'})).status).toBe(404)
  }
  const wrongTenant=path.replace('org-a','org-b')
  expect((await call(wrongTenant+'/'+id+'/respond',reviewer,{expectedVersion:0,decision:'agreed',plan:'Wrong tenant'})).status).toBe(404)
  const respond=(decision:string,plan:string,version:number,key:string)=>call(path+'/'+id+'/respond',reviewer,{expectedVersion:version,decision,plan},key)
  expect((await respond('alternative','Use a sorting desk',0,'alternative-adjustment')).status).toBe(200)
  expect((await respond('alternative','Use a sorting desk',0,'alternative-adjustment')).status).toBe(200)
  expect((await respond('declined','No sorting desk',0,'alternative-adjustment')).status).toBe(409)
  expect((await respond('declined','No sorting desk',0,'stale-adjustment-plan')).status).toBe(409)
  expect((await respond('agreed','Seated sorting station reserved',1,'agreed-adjustment-plan')).status).toBe(200)
  expect((await respond('declined','Station no longer available',2,'declined-adjustment-plan')).status).toBe(200)
  expect(await (await call(own,volunteer)).json()).toMatchObject({requests:expect.arrayContaining([
    expect.objectContaining({id,requestedAdjustment:adjustment,decision:'declined',plan:'Station no longer available',version:3}),
  ])})
  expect((await f.execute('SELECT * FROM volunteer_assignments').all()).results).toEqual(assignments.results)
  expect((await f.execute('SELECT * FROM volunteer_readiness').all()).results).toEqual(readiness.results)
  for(const route of [portal+'/placements',portal+'/group-bookings',portal+'/updates']){
    expect(JSON.stringify(await (await call(route,volunteer)).json())).not.toContain(adjustment)
  }
  const roster=native+'/volunteer-occurrences/incident-shift/roster?programId=a1&locationId=ax'
  const rosterResponse=await call(roster,owner)
  expect(rosterResponse.status).toBe(200)
  expect(JSON.stringify(await rosterResponse.json())).not.toContain(adjustment)
  expect(await f.execute('SELECT count(*) AS count FROM accommodation_responses').first('count')).toBe(3)
  await expect(f.execute('DELETE FROM accommodation_responses').run()).rejects.toThrow(/accommodation_response_immutable/)
  expect(outbound).toBe(0)
})

it('blocks revoked accommodation reviewers and keeps existing outcomes available to their volunteers',async()=>{
  const path=native+'/accommodations'
  const own=portal+'/accommodations'
  expect((await call(path+'/reviewer',owner,{membershipId:'mc-a',expectedVersion:0})).status).toBe(200)
  const adjustment='A quiet check-in space'
  const response=await call(own+'/org-a',volunteer,{adjustment})
  expect(response.status).toBe(201)
  const {id}=await response.json() as {id:string}
  const outcome=path+'/'+id+'/respond'
  const plan={decision:'agreed',plan:'Check in at the office',expectedVersion:0}
  expect((await call(outcome,reviewer,plan)).status).toBe(200)
  await f.execute("UPDATE organization_memberships SET version=version+1,state='revoked' WHERE id='mc-a'").run()
  expect((await call(path,reviewer)).status).toBe(404)
  expect((await call(outcome,reviewer,plan)).status).toBe(404)
  expect((await call(own+'/org-a',volunteer,{adjustment})).status).toBe(404)
  expect(await (await call(own,volunteer)).json()).toMatchObject({organizations:[],requests:[{id,decision:'agreed',plan:plan.plan}]})
  expect((await call(path+'/reviewer',owner,{membershipId:'owner:org-a',expectedVersion:1},'replacement-accommodation')).status).toBe(200)
  await revokeSession(f.ctx,owner.principal,owner.principal.sessionId)
  expect((await call(path,owner)).status).toBe(401)
})
