import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createGivingRecord, endGivingSchedule, listGivingRecords } from '../../../src/cloudflare/stage0/giving/records'

it('stores manual gifts and schedules once while keeping future commitments distinct', async () => {
  const f = await databaseFixture()
  const owner = (await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal
  const ctx = { ...f.ctx, principal: owner, idempotencyKey:'giving-record-00001' }
  const gift = { organizationId:'org-a', supporter:' Avery ', fund:' Pantry ', amountCents:7550, date:'2026-12-01', status:'received', intervalCount:null, intervalUnit:null }
  const first = await createGivingRecord(ctx,gift)
  expect(await createGivingRecord(ctx,gift)).toEqual(first)
  await expect(createGivingRecord(ctx,{...gift,amountCents:7551})).rejects.toMatchObject({code:'conflict'})
  const scheduled = { ...gift, status:'scheduled', date:'2027-01-31', intervalCount:3, intervalUnit:'month' }
  await createGivingRecord({...ctx,idempotencyKey:'giving-record-00002'},scheduled)
  const list = await listGivingRecords(f.ctx,owner,'org-a')
  expect(list.truncated).toBe(false)
  expect(list.records).toMatchObject([
    {supporter:'Avery',fund:'Pantry',status:'scheduled',amountCents:7550,intervalCount:3,intervalUnit:'month'},
    {supporter:'Avery',fund:'Pantry',status:'received',amountCents:7550,intervalCount:null,intervalUnit:null},
  ])
  expect(await f.execute('SELECT count(*) AS n FROM giving_records').first('n')).toBe(2)
  await expect(f.execute("UPDATE giving_records SET amount_cents=1 WHERE id=?",first.id).run()).rejects.toThrow()
  await expect(f.execute("INSERT INTO giving_records SELECT organization_id,'invalid',supporter,fund,amount_cents,date,'scheduled',NULL,NULL,actor_account_id,session_id,request_id,created_at FROM giving_records WHERE id=?",first.id).run()).rejects.toThrow()
})

it('ends only an owner schedule, safely retries, and preserves the original record',async()=>{
  const f=await databaseFixture(),owner=(await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal,other=(await issueSession(f.ctx,{accountId:'d',method:'password'},'browser')).principal
  const base={organizationId:'org-a',supporter:'Donor',fund:'Pantry',amountCents:1000,date:'2026-12-01',status:'scheduled',intervalCount:1,intervalUnit:'month'}
  const schedule=await createGivingRecord({...f.ctx,principal:owner,idempotencyKey:'schedule-create-001'},base)
  const second=await createGivingRecord({...f.ctx,principal:owner,idempotencyKey:'schedule-create-002'},{...base,supporter:'Other'})
  const gift=await createGivingRecord({...f.ctx,principal:owner,idempotencyKey:'schedule-create-003'},{...base,status:'received',intervalCount:null,intervalUnit:null})
  const ctx={...f.ctx,principal:owner,idempotencyKey:'schedule-ending-001'}
  await expect(endGivingSchedule({...ctx,principal:other},'org-a',schedule.id)).rejects.toMatchObject({code:'conflict'})
  await expect(endGivingSchedule(ctx,'org-a',gift.id)).rejects.toMatchObject({code:'conflict'})
  expect(await endGivingSchedule(ctx,'org-a',schedule.id)).toEqual({ended:true})
  expect(await endGivingSchedule(ctx,'org-a',schedule.id)).toEqual({ended:true})
  await expect(endGivingSchedule(ctx,'org-a',second.id)).rejects.toMatchObject({code:'conflict'})
  expect(await endGivingSchedule({...ctx,idempotencyKey:'schedule-ending-002'},'org-a',schedule.id)).toEqual({ended:true})
  const list=await listGivingRecords(f.ctx,owner,'org-a'),ended=list.records.find(row=>row.id===schedule.id) as {status:string;scheduleEndedAt:number}
  expect(ended.status).toBe('scheduled');expect(ended.scheduleEndedAt).toBe(f.ctx.clock.now())
  expect(await f.execute('SELECT count(*) AS n FROM giving_records').first('n')).toBe(3)
  expect(await f.execute('SELECT count(*) AS n FROM giving_schedule_ends').first('n')).toBe(1)
  await expect(f.execute('DELETE FROM giving_schedule_ends').run()).rejects.toThrow()
})

it('rejects invalid data and does not let other organization members read or write financial records', async () => {
  const f = await databaseFixture()
  const owner = (await issueSession(f.ctx,{accountId:'a',method:'password'},'browser')).principal
  const other = (await issueSession(f.ctx,{accountId:'d',method:'password'},'browser')).principal
  const ctx = { ...f.ctx, principal:owner, idempotencyKey:'giving-record-00003' }
  const gift = { organizationId:'org-a', supporter:'Name', fund:'Fund', amountCents:100, date:'2026-12-01', status:'pledged', intervalCount:null, intervalUnit:null }
  await expect(createGivingRecord(ctx,{...gift,date:'2026-02-30'})).rejects.toMatchObject({code:'invalid_input'})
  await expect(createGivingRecord(ctx,{...gift,status:'scheduled'})).rejects.toMatchObject({code:'invalid_input'})
  await expect(createGivingRecord(ctx,{...gift,amountCents:0})).rejects.toMatchObject({code:'invalid_input'})
  await expect(createGivingRecord({...ctx,principal:other},gift)).rejects.toMatchObject({code:'conflict'})
  await expect(listGivingRecords(f.ctx,other,'org-a')).rejects.toMatchObject({code:'not_found'})
  await createGivingRecord(ctx,gift)
  await f.execute("UPDATE sessions SET revoked_at=? WHERE id=?",f.ctx.clock.now(),owner.sessionId).run()
  await expect(createGivingRecord(ctx,gift)).rejects.toMatchObject({code:'unauthenticated'})
  await expect(listGivingRecords(f.ctx,owner,'org-a')).rejects.toMatchObject({code:'unauthenticated'})
})
