import type { CommandContext, Principal, RequestContext } from '../contracts'
import { donorPaymentRows, type DonationRow } from './donor-ledger'
import { givingOwnerPredicate } from './policy'
import { loadLiveSession } from '../auth/sessions'
import { secretDigest } from '../auth/secrets'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'

type GivingRecordInput = {
  organizationId: string; supporter: string; fund: string; amountCents: number; date: string
  status: 'received' | 'pledged' | 'scheduled'; intervalCount: number | null; intervalUnit: 'week' | 'month' | 'year' | null
}

function validate(value: unknown): GivingRecordInput {
  const v = exactObject(value, ['organizationId','supporter','fund','amountCents','date','status','intervalCount','intervalUnit'], true)
  for (const key of ['organizationId','supporter','fund']) {
    if (typeof v[key] !== 'string' || !(v[key] as string).trim() || (v[key] as string).length > 200 || /\p{Cc}/u.test(v[key] as string)) throw new Stage0Error('invalid_input')
  }
  if (!Number.isSafeInteger(v.amountCents) || (v.amountCents as number) < 1 || (v.amountCents as number) > 100_000_000_000) throw new Stage0Error('invalid_input')
  if (typeof v.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.date) || !Number.isFinite(Date.parse(`${v.date}T00:00:00Z`)) || new Date(`${v.date}T00:00:00Z`).toISOString().slice(0,10) !== v.date) throw new Stage0Error('invalid_input')
  if (v.status === 'scheduled') {
    if (!Number.isInteger(v.intervalCount) || (v.intervalCount as number) < 1 || (v.intervalCount as number) > 120 || !['week','month','year'].includes(v.intervalUnit as string)) throw new Stage0Error('invalid_input')
  } else if (!['received','pledged'].includes(v.status as string) || v.intervalCount !== null || v.intervalUnit !== null) throw new Stage0Error('invalid_input')
  return { ...v, organizationId: (v.organizationId as string).trim(), supporter: (v.supporter as string).trim(), fund: (v.fund as string).trim() } as GivingRecordInput
}

export async function createGivingRecord(ctx: CommandContext, value: unknown): Promise<{ id: string }> {
  const input = validate(value)
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx, ctx.principal)
  const digest = await secretDigest(JSON.stringify(['giving-record-v1', input.organizationId, input.supporter, input.fund, input.amountCents, input.date, input.status, input.intervalCount, input.intervalUnit]))
  const replay = async (): Promise<{ id: string } | null> => {
    const row = await ctx.db.prepare('SELECT request_digest,record_id FROM giving_receipts WHERE actor_account_id=? AND organization_id=? AND idempotency_key=?').bind(ctx.principal.accountId,input.organizationId,ctx.idempotencyKey).first<{request_digest:string;record_id:string}>()
    if (!row) return null
    const b = new Bindings(), policy = givingOwnerPredicate(b,ctx.principal,input.organizationId,ctx.clock.now())
    if (!await ctx.db.prepare(`SELECT 1 WHERE ${policy}`).bind(...b.values).first()) throw new Stage0Error('not_found')
    if (row.request_digest !== digest) throw new Stage0Error('conflict')
    return { id: row.record_id }
  }
  const existing = await replay(); if (existing) return existing
  const b = new Bindings(), policy = givingOwnerPredicate(b,ctx.principal,input.organizationId,ctx.clock.now()), id = ctx.ids.next()
  try {
    await guardedBatch(ctx, policy, b.values, [
      ctx.db.prepare('INSERT INTO giving_records VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(input.organizationId,id,input.supporter,input.fund,input.amountCents,input.date,input.status,input.intervalCount,input.intervalUnit,ctx.principal.accountId,ctx.principal.sessionId,ctx.requestId,ctx.clock.now()),
      ctx.db.prepare('INSERT INTO giving_receipts VALUES(?,?,?,?,?)').bind(ctx.principal.accountId,input.organizationId,ctx.idempotencyKey,digest,id),
    ])
  } catch (error) {
    if ((error instanceof Stage0Error && error.code === 'conflict') || (error instanceof Error && error.message.includes('UNIQUE constraint failed'))) { const saved = await replay(); if (saved) return saved; throw new Stage0Error('conflict') }
    throw error
  }
  return { id }
}

/** Stop a future commitment without altering the original gift or charging a
 * payment method. Receipts make a repeated request safe across restarts. */
export async function endGivingSchedule(ctx:CommandContext,organizationId:string,recordId:string):Promise<{ended:true}> {
  if(typeof organizationId!=='string' || !organizationId.trim() || organizationId.length>200 || /\p{Cc}/u.test(organizationId) || typeof recordId!=='string' || !recordId || recordId.length>200 || /\p{Cc}/u.test(recordId) || !/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey))throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,ctx.principal)
  const replay=async()=>{
    const row=await ctx.db.prepare('SELECT record_id FROM giving_schedule_end_receipts WHERE organization_id=? AND actor_account_id=? AND request_key=?').bind(organizationId,ctx.principal.accountId,ctx.idempotencyKey).first<{record_id:string}>()
    if(!row)return false
    const b=new Bindings(),owner=givingOwnerPredicate(b,ctx.principal,organizationId,ctx.clock.now())
    if(!await ctx.db.prepare(`SELECT 1 WHERE ${owner}`).bind(...b.values).first())throw new Stage0Error('not_found')
    if(row.record_id!==recordId)throw new Stage0Error('conflict')
    return true
  }
  if(await replay())return {ended:true}
  const b=new Bindings(),owner=givingOwnerPredicate(b,ctx.principal,organizationId,ctx.clock.now()),org=b.add(organizationId),id=b.add(recordId)
  const guard=`(${owner}) AND EXISTS(SELECT 1 FROM giving_records WHERE organization_id=${org} AND id=${id} AND status='scheduled')`
  try {await guardedBatch(ctx,guard,b.values,[
    ctx.db.prepare('INSERT OR IGNORE INTO giving_schedule_ends(organization_id,record_id,actor_account_id,session_id,ended_at) VALUES(?,?,?,?,?)').bind(organizationId,recordId,ctx.principal.accountId,ctx.principal.sessionId,ctx.clock.now()),
    ctx.db.prepare('INSERT INTO giving_schedule_end_receipts(organization_id,actor_account_id,request_key,record_id) VALUES(?,?,?,?)').bind(organizationId,ctx.principal.accountId,ctx.idempotencyKey,recordId),
  ])}catch(error){if(await replay())return {ended:true};if(error instanceof Stage0Error || (error instanceof Error && error.message.includes('UNIQUE constraint failed')))throw new Stage0Error('conflict');throw error}
  return {ended:true}
}

export async function listGivingRecords(ctx: RequestContext, principal: Principal, organizationId: string) {
  if (typeof organizationId !== 'string' || !organizationId.trim() || organizationId.length > 200 || /\p{Cc}/u.test(organizationId)) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx,principal)
  const b = new Bindings(), policy = givingOwnerPredicate(b,principal,organizationId,ctx.clock.now())
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${policy}`).bind(...b.values).first()) throw new Stage0Error('not_found')
  // Re-evaluate authority in the data query, not just in the prior existence check.
  const q = new Bindings(), readPolicy = givingOwnerPredicate(q,principal,organizationId,ctx.clock.now())
  const rows = await ctx.db.prepare(`SELECT g.id,g.supporter,g.fund,g.amount_cents AS amountCents,g.date,g.status,g.interval_count AS intervalCount,g.interval_unit AS intervalUnit,
    (SELECT l.checked_through FROM giving_square_links l WHERE l.organization_id=g.organization_id AND l.record_id=g.id AND l.unlinked_at IS NULL) AS squareCheckedThrough,
    (SELECT l.checked_through FROM giving_stripe_links l WHERE l.organization_id=g.organization_id AND l.record_id=g.id AND l.unlinked_at IS NULL) AS stripeCheckedThrough,
    (SELECT e.ended_at FROM giving_schedule_ends e WHERE e.organization_id=g.organization_id AND e.record_id=g.id) AS scheduleEndedAt
    FROM giving_records g WHERE g.organization_id=${q.add(organizationId)} AND (${readPolicy}) ORDER BY g.date DESC,g.id DESC LIMIT 1001`).bind(...q.values).all()
  const provider = new Bindings()
  const providerPolicy = givingOwnerPredicate(provider,principal,organizationId,ctx.clock.now())
  const donorRows = await donorPaymentRows(ctx, {
    sql: `c.organization_id=${provider.add(organizationId)} AND (${providerPolicy})`, values: provider.values,
  }).all<DonationRow>()
  return { records: rows.results.slice(0,1000), truncated: rows.results.length > 1000,
    ...(donorRows.results.length ? { donorPayments: donorRows.results.map(({ confirmationUrl: _privateDonorLink, ...row }) => row) } : {}) }
}
