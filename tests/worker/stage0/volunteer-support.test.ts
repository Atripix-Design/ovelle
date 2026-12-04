import { beforeEach, expect, it } from 'vitest'
import type { SendEmail } from '@cloudflare/workers-types'
import worker from '../../../src/cloudflare/worker-production'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { databaseFixture } from './database'

let f: Awaited<ReturnType<typeof databaseFixture>>
let owner: IssuedSession, coordinator: IssuedSession, limited: IssuedSession, outsider: IssuedSession
let volunteer: IssuedSession, unlinked: IssuedSession
let outbound: number
const origin='https://ovelle.org'
const native='/api/v1/native/organizations/org-a'
const portal='/api/v1/volunteer'

function call(path:string, actor?:IssuedSession, body?:object, key='routine-support-fixture-key') {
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
  for(const account of ['a','c','d']){
    await f.execute('INSERT INTO passkey_users(account_id,user_handle) VALUES(?,?)',account,account.repeat(43)).run()
    await f.execute(`INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at)
      VALUES(?,?,'AA',0,'singleDevice',0,'[]','Fixture',?)`,'key-'+account,account,Date.now()).run()
  }
  owner=await issueSession(f.ctx,{accountId:'a',method:'passkey'},'desktop')
  coordinator=await issueSession(f.ctx,{accountId:'c',method:'passkey'},'desktop')
  limited=await issueSession(f.ctx,{accountId:'d',method:'passkey'},'desktop')
  outsider=await issueSession(f.ctx,{accountId:'b',method:'passkey'},'desktop')
  volunteer=await issueSession(f.ctx,{accountId:'b',method:'password'},'browser')
  unlinked=await issueSession(f.ctx,{accountId:'d',method:'password'},'browser')
  outbound=0
  const now=Date.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('support-shift','org-a','a1','ax','Food distribution',?,?,2,'published')",now+60_000,now+3_600_000),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','support-shift','pack','Packer',2)"),
    f.execute("INSERT INTO volunteer_people VALUES('support-volunteer','org-a','First volunteer',?)",now),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','support-shift','pack','support-volunteer','ready','a',?)",now),
  ])
  const invite=await call(native+'/volunteer-invitations',owner,{programId:'a1',locationId:'ax',personId:'support-volunteer',email:'b@example.test',roleId:'pack',occurrenceId:'support-shift'})
  expect(invite.status).toBe(201)
  const {url}=await invite.json() as {url:string}
  expect((await call(portal+'/invitation/accept',volunteer,{token:new URL(url).hash.slice(1)})).status).toBe(200)

  await f.db.batch([
    f.execute("INSERT INTO membership_grants VALUES('c-reads','mc-a','org-a','program.read','program_location','a1','ax')"),
    f.execute("INSERT INTO membership_grants VALUES('d-reads','md-a','org-a','program.read','program_location','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('mc-a','org-a','people.read','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('mc-a','org-a','readiness.review','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','people.read','a1','ax')"),
  ])
})

const support = portal+'/support'
const staff = native+'/volunteer-support'
const scope = {programId:'a1',locationId:'ax'}
const query = '?programId=a1&locationId=ax'
async function volunteerPayload() {
  const home = await call(support,volunteer)
  expect(home.status).toBe(200)
  const data = await home.json() as {placements:{id:string;organizationId:string}[]}
  expect(data.placements).toHaveLength(1)
  return { organizationId:data.placements[0].organizationId, placementId:data.placements[0].id, concern:'How do I find my next shift instructions?' }
}
function updateInput(expectedVersion:number) {
  return {...scope,expectedVersion,state:'awaiting_volunteer',assigneeId:'mc-a',dueAt:Date.now()-1000,
    nextAction:'Check the packet',message:'Which instructions do you need?',internalNote:'Private coordinator note'}
}

it('runs a scoped conversation from verified volunteer intake to coordinator close', async () => {
  const open=await call(support,volunteer,await volunteerPayload())
  expect(open.status).toBe(201)
  const {id}=await open.json() as {id:string}
  expect(await (await call(staff+query,coordinator)).json()).toMatchObject({ requests:[{id,source:'portal',state:'open',unassigned:1}] })
  const route=staff+'/'+id
  expect((await call(route,coordinator,updateInput(1),'support-triage-fixture')).status).toBe(200)
  expect(await (await call(staff+query,coordinator)).json()).toMatchObject({requests:[{id,assigneeId:'mc-a',overdue:1,unassigned:0}]})
  const publicDetail=await (await call(support+'/'+id,volunteer)).json()
  expect(publicDetail).toEqual({
    id,version:2,state:'awaiting_volunteer',concern:'How do I find my next shift instructions?',
    openedAt:expect.any(Number),updates:[{ version:2,actor:'staff',state:'awaiting_volunteer',message:'Which instructions do you need?',createdAt:expect.any(Number) }],
  })
  expect(await (await call(route+query,coordinator)).json()).toMatchObject({
    updates:[{internalNote:'Private coordinator note',actorName:'C'}],
    assignees:[{id:'owner:org-a',name:'A'},{id:'mc-a',name:'C'}],
  })
  expect((await call(support+'/'+id,volunteer,{ expectedVersion:2,message:'I need the pickup location.' },'support-reply-fixture')).status).toBe(200)
  expect(await (await call(route+query,coordinator)).json()).toMatchObject({ state:'in_progress',version:3,updates:[
    {actor:'staff',internalNote:'Private coordinator note'},{actor:'volunteer',message:'I need the pickup location.',internalNote:null},
  ] })
  expect((await call(route,coordinator,{...updateInput(3),state:'closed',message:null},'support-close-no-message')).status).toBe(400)
  const closing={...updateInput(3),state:'closed',message:'Pickup is at the pantry entrance.',internalNote:null}
  expect((await call(route,coordinator,closing,'support-close-fixture')).status).toBe(200)
  expect((await call(support+'/'+id,volunteer,{expectedVersion:4,message:'Is this closed?'},'support-after-close')).status).toBe(409)
  expect(await (await call(support+'/'+id,volunteer)).json()).toMatchObject({state:'closed',updates:[{version:2},{version:3},{version:4}]})
  expect((await call(route,coordinator,{...closing,expectedVersion:4,state:'in_progress',message:null},'support-reopen-no-message')).status).toBe(400)
  const reopened={...closing,expectedVersion:4,state:'in_progress',message:'A follow-up location question came in.'}
  expect((await call(route,coordinator,reopened,'support-reopen-fixture')).status).toBe(200)
  expect(await (await call(support+'/'+id,volunteer)).json()).toMatchObject({state:'in_progress',version:5})
  expect(await f.execute('SELECT status FROM volunteer_assignments').first('status')).toBe('confirmed')
  expect(await f.execute('SELECT count(*) AS total FROM incident_reports').first('total')).toBe(0)
  expect(await f.execute('SELECT count(*) AS total FROM volunteer_support_updates').first('total')).toBe(4)
  await expect(f.execute('DELETE FROM volunteer_support_updates').run()).rejects.toThrow(/volunteer_support_update_immutable/)
  expect(await f.execute('SELECT opened_by,source,session_id FROM volunteer_support_requests').first()).toEqual({
    opened_by:'b',source:'portal',session_id:volunteer.principal.sessionId,
  })
  expect(outbound).toBe(0)
})

it('replays matching requests, rejects stale edits and hides cases from other volunteers and scopes', async () => {
  const input=await volunteerPayload()
  const create=()=>call(support,volunteer,input,'support-deduplicate-intake')
  const results=await Promise.all([create(),create()])
  expect(results.map(result=>result.status)).toEqual([201,201])
  const receipts=await Promise.all(results.map(result=>result.json())) as {id:string}[]
  expect(receipts[0]).toEqual(receipts[1])
  const {id}=receipts[0]
  const route=staff+'/'+id
  expect((await call(support,volunteer,{...input,concern:'Changed'},'support-deduplicate-intake')).status).toBe(409)
  expect((await call(support,unlinked,input)).status).toBe(404)
  expect((await call(support+'/'+id,unlinked)).status).toBe(404)
  expect((await call(route+query,limited)).status).toBe(404)
  expect((await call(route+query.replace('a1','a2'),coordinator)).status).toBe(404)
  expect((await call(route.replace('org-a','org-b')+'?programId=b1&locationId=bx',outsider)).status).toBe(404)
  const review=updateInput(1)
  expect((await call(route,coordinator,{...review,assigneeId:'md-a'},'support-ineligible-assign')).status).toBe(409)
  const update=()=>call(route,coordinator,review,'support-deduplicate-triage')
  expect((await update()).status).toBe(200)
  expect((await update()).status).toBe(200)
  expect((await call(route,coordinator,{...review,nextAction:'Changed'},'support-deduplicate-triage')).status).toBe(409)
  expect((await call(route,coordinator,review,'support-stale-edit')).status).toBe(409)
  await f.execute("UPDATE organization_memberships SET state='revoked',version=version+1 WHERE id='mc-a'").run()
  expect((await call(route+query,coordinator)).status).toBe(404)
  expect((await update()).status).toBe(404)
  expect(await (await call(staff+query,owner)).json()).toMatchObject({requests:[{id,unassigned:1}]})
})

it('records a phone request for a linked volunteer and leaves private-only updates out of their conversation', async () => {
  const result=await call(staff,owner,{...scope,personId:'support-volunteer',source:'phone',concern:'A volunteer asked about the meeting time.'})
  expect(result.status).toBe(201)
  const {id}=await result.json() as {id:string}
  expect(await (await call(staff+query+'&personId=support-volunteer',owner)).json()).toMatchObject({canRecord:true,requests:[{id,source:'phone'}]})
  expect(await (await call(support,volunteer)).json()).toMatchObject({requests:[{id}]})
  expect((await call(staff+'/'+id,owner,{...updateInput(1),message:null},'support-private-only')).status).toBe(200)
  expect(await (await call(support+'/'+id,volunteer)).json()).toMatchObject({updates:[]})
})
