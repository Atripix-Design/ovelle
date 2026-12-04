import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { secretDigest } from '../../../src/cloudflare/stage0/auth/secrets'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { changeStaffContinuity, listStaffContinuity } from '../../../src/cloudflare/stage0/staff/continuity'
import { revokeMembership } from '../../../src/cloudflare/stage0/staff/memberships'
import { resolveCorrection } from '../../../src/cloudflare/stage0/volunteer/corrections'
import { mutateGroupBooking } from '../../../src/cloudflare/stage0/volunteer/group-bookings'
import { decideReadiness } from '../../../src/cloudflare/stage0/volunteer/readiness'
import { reviewHours } from '../../../src/cloudflare/stage0/volunteer/hours'
import { databaseFixture } from './database'

async function continuityFixture(migrationLimit?: number) {
  const f = await databaseFixture(migrationLimit)
  const now = f.ctx.clock.now()
  await f.db.batch([
    ...['a', 'c', 'd'].flatMap(id => [
      f.execute('INSERT INTO passkey_users(account_id,user_handle) VALUES(?,?)', id, id.repeat(43)),
      f.execute("INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at) VALUES(?,?,'AA',0,'singleDevice',0,'[]','Fixture',?)", `key-${id}`, id, now),
    ]),
    f.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('manage','mc-a','org-a','staff.manage_coordinators','organization')"),
    f.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind,program_id,location_id) VALUES('d-read','md-a','org-a','program.read','program_location','a1','ax'),('c-read','mc-a','org-a','program.read','program_location','a1','ax')"),
    f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','schedule.manage','a1','ax'),('md-a','org-a','hours.review','a1','ax'),('mc-a','org-a','hours.review','a1','ax')"),
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Meal delivery',?,?,1,'published'),('out-of-scope','org-a','a1','ay','Other site',?,?,1,'published'),('draft','org-a','a1','ax','Draft',?,?,1,'draft'),('past','org-a','a1','ax','Past shift',100,200,1,'published')", now+60_000,now+120_000,now+50_000,now+100_000,now+50_000,now+100_000),
    f.execute("INSERT INTO volunteer_people VALUES('p','org-a','Volunteer',1)"),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','past','role','Volunteer',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','past','role','p','ready','a',1)"),
    f.execute("INSERT INTO volunteer_assignments VALUES('assignment','org-a','past','p','role','confirmed',1)"),
    f.execute("INSERT INTO volunteer_hours_submissions VALUES('hours','org-a','assignment',100,3600100,0,'pending')"),
  ])
  const session = async (accountId: string) => (await issueSession(f.ctx, {accountId, method:'passkey'}, 'desktop')).principal
  const owner = await session('a'), recipient = await session('d'), admin = await session('c')
  const command = (principal = owner, key = 'continuity-command-1') => ({...f.ctx, principal, idempotencyKey:key})
  const list = (principal = owner) => listStaffContinuity(f.ctx, principal, 'org-a')
  return {...f, owner, recipient, admin, command, list, session}
}

const coverage = {kind:'shift', workId:'shift', expectedEventId:null, recipientId:'md-a', durationDays:7}

it('scopes managers and recipients, preserves history, and revokes staff independently of coverage', async () => {
  const f = await continuityFixture()
  expect((await f.list(f.admin)).items.map(item => item.workId)).toEqual(['hours'])
  expect((await f.list(f.recipient)).items).toEqual([])
  expect((await f.list()).items.map(item => item.workId)).toEqual(['hours','out-of-scope','shift'])
  expect((await f.list()).items.find(item=>item.workId==='shift')?.recipients.map(member=>member.id)).toEqual(['owner:org-a','md-a'])
  await expect(changeStaffContinuity(f.command(), 'org-a', {...coverage, workId:'out-of-scope'})).rejects.toMatchObject({code:'conflict'})
  await expect(changeStaffContinuity(f.command(), 'org-a', {...coverage, recipientId:'mc-b'})).rejects.toMatchObject({code:'conflict'})
  await expect(changeStaffContinuity(f.command(f.recipient), 'org-a', coverage)).rejects.toMatchObject({code:'not_found'})
  const [first, retry] = await Promise.all([changeStaffContinuity(f.command(), 'org-a', coverage), changeStaffContinuity(f.command(), 'org-a', coverage)])
  expect(retry).toEqual(first)
  await expect(changeStaffContinuity(f.command(), 'org-a', {...coverage, durationDays:1})).rejects.toMatchObject({code:'conflict'})
  expect((await f.list(f.recipient)).items).toMatchObject([{workId:'shift',canManage:false,event:{id:first.id,active:1},recipients:[]}])
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_grants").first('n')).toBe(3)
  await revokeMembership(f.command(f.owner,'continuity-revoke-staff'), {organizationId:'org-a',membershipId:'md-a',expectedVersion:1})
  expect((await f.list(f.recipient)).items).toEqual([])
  expect((await f.list()).items.find(item=>item.workId==='shift')?.event).toMatchObject({id:first.id,active:0,recipientName:'D'})
  await expect(changeStaffContinuity(f.command(f.owner,'continuity-command-2'), 'org-a', {...coverage, recipientId:'owner:org-a'})).rejects.toMatchObject({code:'conflict'})
  const second = await changeStaffContinuity(f.command(f.owner,'continuity-command-2'), 'org-a', {...coverage, expectedEventId:first.id, recipientId:'owner:org-a'})
  await changeStaffContinuity(f.command(f.owner,'continuity-command-3'), 'org-a', {...coverage, expectedEventId:second.id, recipientId:null, durationDays:null})
  const history = await f.execute("SELECT source_membership_id AS source,recipient_membership_id AS recipient,actor_account_id AS actor FROM staff_continuity_events ORDER BY rowid").all()
  expect(history.results).toEqual([{source:null,recipient:'md-a',actor:'a'},{source:'md-a',recipient:'owner:org-a',actor:'a'},{source:'owner:org-a',recipient:null,actor:'a'}])
  await expect(f.execute("UPDATE staff_continuity_events SET actor_account_id='d'").run()).rejects.toThrow('staff_continuity_immutable')
  await expect(f.execute("DELETE FROM staff_continuity_events").run()).rejects.toThrow('staff_continuity_immutable')
  expect(await f.execute("SELECT owner_account_id FROM organizations WHERE id='org-a'").first('owner_account_id')).toBe('a')
})

it('expires pending hours coverage without rewriting the original review actor', async () => {
  const f = await continuityFixture()
  const body = {...coverage, kind:'hours',workId:'hours',durationDays:1}
  const assigned = await changeStaffContinuity(f.command(f.admin), 'org-a', body)
  expect((await f.list(f.recipient)).items).toMatchObject([{workId:'hours', volunteerName:'Volunteer',event:{active:1,actorName:null}}])
  expect((await f.list(f.admin)).items).toMatchObject([{workId:'hours',event:{active:1,actorName:'C'}}])
  f.advance(86_400_000)
  const recipient = await f.session('d'), owner = await f.session('a')
  expect((await f.list(recipient)).items).toEqual([])
  expect((await f.list(owner)).items).toMatchObject([{workId:'hours',event:{active:0}}])
  const decision = await reviewHours(f.command(recipient,'continuity-hours-review'), {
    organizationId:'org-a',submissionId:'hours',programId:'a1',locationId:'ax',decision:'approve',approvedMinutes:60,reason:null,
  })
  expect((await f.list(owner)).items).toEqual([])
  const manager = await f.session('c')
  expect(await changeStaffContinuity(f.command(manager), 'org-a', body)).toEqual(assigned)
  expect(await f.execute('SELECT reviewer_account_id FROM volunteer_hours_decisions WHERE id=?',decision.id).first('reviewer_account_id')).toBe('d')
  expect(await f.execute('SELECT actor_account_id FROM staff_continuity_events WHERE id=?',assigned.id).first('actor_account_id')).toBe('c')
})

it('accepts only independently authorized recipients for onboarding, corrections and group contacts through the Worker', async () => {
  const f = await continuityFixture()
  const now = f.ctx.clock.now()
  const session = (accountId: string) => issueSession(f.ctx,{accountId,method:'passkey'},'desktop')
  const owner = await session('a'), recipient = await session('d'), manager = await session('c')
  await f.db.batch([
    f.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','readiness.review','a1','ax'),('md-a','org-a','assignment.manage','a1','ax'),('md-a','org-a','people.read','a1','ax')"),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','onboard-role','Check-in helper',1),('org-a','out-of-scope','outside-role','Greeter',1)"),
    f.execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','onboard-role','p','pending',NULL,NULL)"),
    f.execute("INSERT INTO volunteer_readiness_open_events VALUES('open-case','org-a','shift','onboard-role','p','a',?,'opened',?)",owner.principal.sessionId,now),
    f.execute("INSERT INTO volunteer_attendance VALUES('org-a','assignment',100,200)"),
    f.execute("INSERT INTO volunteer_correction_requests VALUES('filed-correction','org-a','assignment','Clock error','a',?,'filed',?)",owner.principal.sessionId,now),
    f.execute("INSERT INTO volunteer_group_bookings(organization_id,id,occurrence_id,role_id,name,reserved_places,held_places,leader_account_id,released_at,created_at) VALUES('org-a','contact-booking','shift','onboard-role','North group',1,1,'b',NULL,?),('org-a','outside-booking','out-of-scope','outside-role','West group',1,1,'b',NULL,?)",now,now),
  ])
  const origin = 'https://dev.ovelle.org'
  const app = createStage0Backend({
    APP_ENV:'development', AUTH_ORIGIN:origin, AUTH_RP_ID:'dev.ovelle.org', AUTH_EMAIL_FROM:'fixtures@example.test',
    TURNSTILE_SITE_KEY:'fixture-site', TURNSTILE_SECRET_KEY:'fixture-secret',
    AUTH_ADMISSION_KEY:'HR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0',
    AUTH_GOOGLE_CONNECTION_ID:'google', AUTH_GOOGLE_CONNECTION_VERSION:'1', AUTH_GOOGLE_CLIENT_ID:'fixture-id', AUTH_GOOGLE_CLIENT_SECRET:'fixture-secret',
  },{db:f.db,clock:f.ctx.clock,ids:f.ctx.ids,email:{async send(){throw new Error('Outbound mail disabled')}}})
  const endpoint = `${origin}/api/v1/native/organizations/org-a/staff-continuity`
  const call = async (token: string, key?: string, body?: object) => app.fetch(new Request(endpoint, {
    method: body ? 'PATCH' : 'GET',
    headers: {Authorization:`Bearer ${token}`, ...(body ? {'Content-Type':'application/json','Idempotency-Key':key!} : {})},
    ...(body ? {body:JSON.stringify(body)} : {}),
  }),'127.0.0.1')
  const read = async (token: string) => {
    const response = await call(token)
    expect(response.status).toBe(200)
    return (await response.json() as Awaited<ReturnType<typeof listStaffContinuity>>).items
  }
  const grants = (await f.execute('SELECT * FROM volunteer_grants ORDER BY membership_id,action').all()).results
  const cases = [
    ['onboarding','open-case'],
    ['correction','filed-correction'],
    ['group-contact','contact-booking'],
  ] as const
  for (const [kind,workId] of cases) {
    const body = {...coverage,kind,workId}
    const initial = (await read(owner.token)).find(item => item.workId === workId)
    expect(initial?.recipients.map(member => member.id)).toContain('md-a')
    // This coordinator has no group, readiness, or cross-tenant permission.
    expect((await call(owner.token,`invalid-${kind}-request`,{...body,recipientId:'mc-b'})).status).toBe(409)
    if (kind !== 'correction') {
      expect((await call(manager.token,`delegated-${kind}-denied`,body)).status).toBe(404)
      expect((await call(owner.token,`member-grant-missing-${kind}`,{...body,recipientId:'mc-a'})).status).toBe(409)
    }
    expect((await call(owner.token,`valid-${kind}-request`,body)).status).toBe(200)
    expect((await read(recipient.token)).find(item => item.workId === workId)).toMatchObject({kind,canManage:false,event:{active:1}})
  }
  expect((await call(owner.token,'wrong-location-contact',{...coverage,kind:'group-contact',workId:'outside-booking'})).status).toBe(409)
  expect((await read(recipient.token)).some(item => item.workId === 'outside-booking')).toBe(false)
  expect((await f.execute('SELECT * FROM volunteer_grants ORDER BY membership_id,action').all()).results).toEqual(grants)

  const scope = {organizationId:'org-a',programId:'a1',locationId:'ax'}
  await decideReadiness(f.command(recipient.principal,'staff-ready-decision'),{
    ...scope,occurrenceId:'shift',roleId:'onboard-role',personId:'p',state:'ready',evidenceNote:'Verified fixture readiness',
  })
  await resolveCorrection(f.command(recipient.principal,'staff-correction-decision'),{
    ...scope,correctionId:'filed-correction',expectedDecisionId:null,checkedInAt:100,checkedOutAt:300,approvedMinutes:null,reason:'Corrected fixture evidence',
  })
  await mutateGroupBooking(f.command(recipient.principal,'staff-release-booking'),'org-a','shift','release','contact-booking',{
    programId:'a1', locationId:'ax',
  })
  const closed = new Set(cases.map(([,id]) => String(id)))
  expect((await read(owner.token)).some(item => closed.has(item.workId))).toBe(false)
  expect(await f.execute("SELECT actor_account_id FROM volunteer_readiness_open_events WHERE id='open-case'").first('actor_account_id')).toBe('a')
  expect(await f.execute("SELECT actor_account_id FROM volunteer_correction_requests WHERE id='filed-correction'").first('actor_account_id')).toBe('a')
  expect(await f.execute("SELECT leader_account_id FROM volunteer_group_bookings WHERE id='contact-booking'").first('leader_account_id')).toBe('b')
  expect(await f.execute("SELECT count(*) AS count FROM staff_continuity_events WHERE actor_account_id='a' AND recipient_membership_id='md-a'").first('count')).toBe(3)
})

it('preserves existing shift assignment order and receipts when expanding the work types', async () => {
  const migrations = (env as unknown as {TEST_MIGRATIONS: D1Migration[]}).TEST_MIGRATIONS
  const index = migrations.findIndex(migration => migration.name === '0047_staff_continuity_work_types.sql')
  expect(index).toBeGreaterThan(0)
  const f = await continuityFixture(index)
  const now = f.ctx.clock.now()
  const digest = await secretDigest(JSON.stringify(['staff-continuity-v1','org-a','shift','shift',null,'md-a',7]))
  const first = f.execute(`INSERT INTO staff_continuity_events
    (organization_id,id,occurrence_id,recipient_membership_id,recipient_membership_version,expires_at,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at)
    VALUES('org-a','original','shift','md-a',1,?,'a',?,'original-request','continuity-command-1',?,?)`,now+604_800_000,f.owner.sessionId,digest,now)
  const clear = f.execute(`INSERT INTO staff_continuity_events
    (organization_id,id,occurrence_id,source_membership_id,actor_account_id,session_id,request_id,idempotency_key,request_digest,created_at)
    VALUES('org-a','clear','shift','md-a','a',?,'clear-request','continuity-original-clear',?,?)`,f.owner.sessionId,'f'.repeat(64),now)
  await f.db.batch([first,clear])
  await applyD1Migrations(f.db, migrations.slice(index))
  expect((await f.list()).items.find(item=>item.workId==='shift')?.event).toMatchObject({
    id:'clear',sourceName:'D',recipientId:null,active:0,
  })
  expect(await changeStaffContinuity(f.command(), 'org-a', coverage)).toEqual({id:'original'})
  expect((await f.execute("SELECT id,work_kind,work_id,actor_account_id FROM staff_continuity_events ORDER BY rowid").all()).results).toEqual([
    {id:'original',work_kind:'shift',work_id:'shift',actor_account_id:'a'},
    {id:'clear',work_kind:'shift',work_id:'shift',actor_account_id:'a'},
  ])
  await expect(f.execute("DELETE FROM staff_continuity_events WHERE id='original'").run()).rejects.toThrow('staff_continuity_immutable')
})
