import { expect, it } from 'vitest'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { changeStaffContinuity, listStaffContinuity } from '../../../src/cloudflare/stage0/staff/continuity'
import { revokeMembership } from '../../../src/cloudflare/stage0/staff/memberships'
import { reviewHours } from '../../../src/cloudflare/stage0/volunteer/hours'
import { databaseFixture } from './database'

async function continuityFixture() {
  const f = await databaseFixture()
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
