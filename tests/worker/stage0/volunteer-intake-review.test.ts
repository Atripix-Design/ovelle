import { expect, it } from 'vitest'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { databaseFixture } from './database'

it('records one scoped intake decision and exposes only the applicant’s own outcome', async () => {
  const f = await databaseFixture()
  const now = f.ctx.clock.now()
  await f.db.batch([
    ...['applicant-one','applicant-two'].map(id => f.execute(
      'INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES(?,?,?,?,?)',id,`${id}@example.test`,id,now,now,
    )),
    f.execute("INSERT INTO passkey_users(account_id,user_handle) VALUES('c',?)",'c'.repeat(43)),
    f.execute("INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at) VALUES('reviewer-key','c','AA',0,'singleDevice',0,'[]','Fixture',?)",now),
    f.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind,program_id,location_id) VALUES('reviewer-read','mc-a','org-a','program.read','program_location','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('mc-a','org-a','readiness.review','a1','ax'),('mc-a','org-a','people.read','a1','ax')"),
    f.execute("INSERT INTO volunteer_occurrences VALUES('intake-shift','org-a','a1','ax','Food sorting',?,?,8,'published')",now+60_000,now+120_000),
  ])
  const owner = await issueSession(f.ctx,{accountId:'a',method:'passkey'},'desktop')
  const reviewer = await issueSession(f.ctx,{accountId:'c',method:'passkey'},'desktop')
  const first = await issueSession(f.ctx,{accountId:'applicant-one',method:'passkey'},'browser')
  const second = await issueSession(f.ctx,{accountId:'applicant-two',method:'passkey'},'browser')
  const outsider = await issueSession(f.ctx,{accountId:'applicant-two',method:'passkey'},'desktop')
  const origin = 'https://dev.ovelle.org'
  const app = createStage0Backend({
    APP_ENV:'development', AUTH_ORIGIN:origin, AUTH_RP_ID:'dev.ovelle.org', AUTH_EMAIL_FROM:'fixtures@example.test',
    TURNSTILE_SITE_KEY:'fixture-site', TURNSTILE_SECRET_KEY:'fixture-secret',
    AUTH_ADMISSION_KEY:'HR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0',
    AUTH_GOOGLE_CONNECTION_ID:'google', AUTH_GOOGLE_CONNECTION_VERSION:'1', AUTH_GOOGLE_CLIENT_ID:'fixture-id', AUTH_GOOGLE_CLIENT_SECRET:'fixture-secret',
  },{db:f.db,clock:f.ctx.clock,ids:f.ctx.ids,email:{async send(){throw new Error('Outbound mail disabled')}}})
  const base = '/api/v1/native/organizations/org-a'
  const recruitment = `${base}/volunteer-recruitment/intake-shift`
  const scope = {programId:'a1',locationId:'ax'}
  const call = (path: string, headers: Record<string,string>, method = 'GET', body?:object) =>
    app.fetch(new Request(origin+path,{method,headers:{...headers,...(body ? {'Content-Type':'application/json'} : {})},
      ...(body ? {body:JSON.stringify(body)} : {})}),'127.0.0.1')
  const native = (token:string,key:string) => ({Authorization:`Bearer ${token}`,'Idempotency-Key':key})
  const browser = (session:typeof first) => {
    if (!session.csrfToken) throw new Error('Expected a browser CSRF token')
    return {Cookie:`__Host-ovelle_session=${session.token}`,Origin:origin,'X-CSRF-Token':session.csrfToken}
  }
  const request = (operation:string, token:string, key:string, body:object) => call(recruitment+'/'+operation,native(token,key),'POST',body)
  const question = {kind:'text',label:'Preferred task',required:true,instructions:''}
  expect((await request('form',owner.token,'review-form-version-one',{...scope,version:0,fields:[question]})).status).toBe(200)
  expect((await request('listing',owner.token,'review-open-opportunity',{...scope,listed:true})).status).toBe(200)
  const listing = await f.execute("SELECT id FROM volunteer_recruitment_listings WHERE occurrence_id='intake-shift'").first<string>('id')
  const apply = `/api/v1/volunteer/opportunities/${listing}/apply`
  expect((await call(apply,browser(first),'POST',{version:1,answers:['Inventory']})).status).toBe(201)
  expect((await request('form',owner.token,'review-form-version-two',{...scope,version:1,fields:[{...question,label:'Your preferred task'}]})).status).toBe(200)
  expect((await call(apply,browser(second),'POST',{version:2,answers:['Receiving']})).status).toBe(201)
  const workId = JSON.stringify([listing,'applicant-one'])
  const coverage = `${base}/staff-continuity`
  const coverageResult = await call(coverage,native(owner.token,'review-cover-intake'),'PATCH',{
    kind:'intake',workId,recipientId:'mc-a',expectedEventId:null,durationDays:7,
  })
  expect(coverageResult.status).toBe(200)
  const getCover = async () => (await (await call(coverage,native(reviewer.token,'review-read-coverage'))).json() as {items:unknown[]}).items
  expect(await getCover()).toMatchObject([{kind:'intake',workId,event:{active:1}}])

  const draft = {...scope,applicantId:'applicant-one',expectedDecisionId:null,outcome:'next_step',message:'Contact the volunteer desk for orientation.'}
  expect((await request('decision',reviewer.token,'review-wrong-location',{...draft,locationId:'ay'})).status).toBe(404)
  expect((await request('decision',outsider.token,'review-other-applicant',draft)).status).toBe(404)
  expect((await call(recruitment+'/decision',browser(second),'POST',draft)).status).toBe(401)
  const alternative = {...draft,message:'Arrange an orientation call with our volunteer desk.'}
  const [staffResult, ownerResult] = await Promise.all([
    request('decision',reviewer.token,'review-concurrent-staff',draft),
    request('decision',owner.token,'review-concurrent-owner',alternative),
  ])
  expect([staffResult.status,ownerResult.status].sort()).toEqual([200,409])
  const winner = staffResult.ok ? reviewer.token : owner.token
  const winningKey = staffResult.ok ? 'review-concurrent-staff' : 'review-concurrent-owner'
  const winnerInput = staffResult.ok ? draft : alternative
  const recorded = await (staffResult.ok ? staffResult : ownerResult).json() as {id:string}
  expect(await (await request('decision',winner,winningKey,winnerInput)).json()).toEqual(recorded)
  expect((await request('decision',owner.token,'review-stale-new-key',draft)).status).toBe(409)
  expect(await getCover()).toEqual([])
  const staff = await (await request('overview',reviewer.token,'review-staff-overview',scope)).json()
  expect(staff).toMatchObject({applicants:expect.arrayContaining([
    expect.objectContaining({id:'applicant-one',status:'next_step',decision:{id:recorded.id,contributor:staffResult.ok ? 'C' : 'A',message:winnerInput.message,outcome:'next_step',decidedAt:now},
      intake:{version:1,responses:[{label:'Preferred task',answer:'Inventory'}]}}),
    expect.objectContaining({id:'applicant-two',status:'pending',intake:{version:2,responses:[{label:'Your preferred task',answer:'Receiving'}]}}),
  ])})
  const own = '/api/v1/volunteer/applications'
  expect(await (await call(own,browser(first))).json()).toEqual({
    applications:[{id:listing,title:'Food sorting',organizationName:'A',status:'next_step',message:winnerInput.message}],
  })
  expect((await call(own+'?applicantId=applicant-one',browser(second))).status).toBe(400)
  expect(await (await call(own,browser(second))).json()).toEqual({
    applications:[{id:listing,title:'Food sorting',organizationName:'A',status:'pending'}],
  })
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_assignments').first('n')).toBe(0)

  expect((await call(base+'/memberships/mc-a/revoke',native(owner.token,'review-revoke-reviewer'),'POST',{expectedVersion:1})).status).toBe(200)
  expect((await request('decision',reviewer.token,staffResult.ok ? 'review-concurrent-staff' : 'review-revoked-staff',draft)).status).toBe(404)
  await expect(f.execute("UPDATE volunteer_intake_review_events SET message='different'").run()).rejects.toThrow('immutable_volunteer_intake_review')
  await expect(f.execute('DELETE FROM volunteer_intake_review_events').run()).rejects.toThrow('immutable_volunteer_intake_review')

  // A verified, already-confirmed placement remains authoritative over the intake record.
  await f.db.batch([
    f.execute("INSERT INTO volunteer_people VALUES('placed-person','org-a','Placed volunteer',?)",now),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','intake-shift','placed-role','Sorter',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','intake-shift','placed-role','placed-person','ready','a',?)",now),
    f.execute("INSERT INTO volunteer_assignments VALUES('placed','org-a','intake-shift','placed-person','placed-role','confirmed',?)",now),
    f.execute(`INSERT INTO volunteer_portal_invitations
      (id,token_digest,organization_id,occurrence_id,role_id,person_id,contact_proof,issuer_membership_id,issuer_membership_version,created_at,expires_at,account_id,assignment_id)
      VALUES('fixture-invite',?,'org-a','intake-shift','placed-role','placed-person',?,'owner:org-a',1,?,?,'applicant-one','placed')`,'e'.repeat(64),'f'.repeat(43),now,now+1000),
  ])
  expect(await (await call(own,browser(first))).json()).toEqual({
    applications:[{id:listing,title:'Food sorting',organizationName:'A',status:'confirmed'}],
  })
  expect((await request('decision',owner.token,'review-placed-applicant',{...draft,expectedDecisionId:recorded.id,outcome:'declined'})).status).toBe(409)
  expect(await f.execute("SELECT status FROM volunteer_assignments WHERE id='placed'").first('status')).toBe('confirmed')
  expect((await request('decision',owner.token,'review-decline-applicant',{
    ...draft,applicantId:'applicant-two',outcome:'declined',message:'We cannot offer a role for this shift.',
  })).status).toBe(200)
  expect(await (await call(own,browser(second))).json()).toEqual({
    applications:[{id:listing,title:'Food sorting',organizationName:'A',status:'declined',message:'We cannot offer a role for this shift.'}],
  })
  expect(await f.execute('SELECT count(*) AS n FROM volunteer_intake_review_events').first('n')).toBe(2)
})
