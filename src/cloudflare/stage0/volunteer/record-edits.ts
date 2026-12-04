import type { CommandContext, Principal, RequestContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { exactObject } from '../domain/input'
import { Stage0Error } from '../errors'
import { loadLiveSession } from '../auth/sessions'
import { secretDigest } from '../auth/secrets'
import { recordPlacementChanges } from './placement-notices'
import { volunteerWritePredicate } from './policy'

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /\p{Cc}/u.test(value)) throw new Stage0Error('invalid_input')
  return value.trim()
}

type Scope = { org: string; programId: string; locationId: string }
function scopeFrom(input: Record<string, unknown>): Scope {
  return { org: text(input.organizationId), programId: text(input.programId), locationId: text(input.locationId) }
}

function personScope(b: Bindings, scope: Scope, id: string) {
  return `EXISTS(SELECT 1 FROM volunteer_people_scopes s WHERE s.organization_id=${b.add(scope.org)}
    AND s.person_id=${b.add(id)} AND s.program_id=${b.add(scope.programId)} AND s.location_id=${b.add(scope.locationId)})`
}

export async function getVolunteer(ctx: RequestContext, principal: Principal, organizationId: string, personId: string, query: Record<string, string>) {
  const scope = scopeFrom({ ...query, organizationId }), id = text(personId)
  await loadLiveSession(ctx, principal)
  const b = new Bindings()
  const allowed = volunteerWritePredicate(b, principal, scope.org, {kind:'program_location', ...scope}, 'people.read', ctx.clock.now())
  const row = await ctx.db.prepare(`SELECT p.id,p.display_name AS displayName,
    EXISTS(SELECT 1 FROM organizations o WHERE o.id=p.organization_id AND o.owner_account_id=${b.add(principal.accountId)}) AS editable
    FROM volunteer_people p WHERE p.organization_id=${b.add(scope.org)} AND p.id=${b.add(id)}
    AND ${personScope(b, scope, id)} AND (${allowed})`).bind(...b.values).first<{id:string; displayName:string; editable:number}>()
  if (!row) throw new Stage0Error('not_found')
  return { id:row.id, displayName:row.displayName, editable:row.editable === 1 }
}

type Edit = {
  kind: 'person' | 'shift'
  scope: Scope
  id: string
  input: unknown
  policy: (b: Bindings) => string
  apply: (digest: string) => Promise<void>
}

/** Creation and edits share the immutable receipt tables, with distinct digest
 * domains. Replays recheck access to the specific record and current scope. */
async function editWithReceipt(ctx: CommandContext, edit: Edit) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  await loadLiveSession(ctx, ctx.principal)
  const [table, column] = edit.kind === 'person'
    ? ['volunteer_people_receipts','person_id'] : ['volunteer_occurrence_receipts','occurrence_id']
  const org = edit.scope.org
  const digest = await secretDigest(JSON.stringify(['workspace-edit-v1', edit.kind, edit.scope, edit.id, edit.input]))
  const replay = async () => {
    const b = new Bindings()
    const receipt = await ctx.db.prepare(`SELECT request_digest AS digest,${column} AS id FROM ${table}
      WHERE actor_account_id=${b.add(ctx.principal.accountId)} AND organization_id=${b.add(org)} AND idempotency_key=${b.add(ctx.idempotencyKey)}`)
      .bind(...b.values).first<{id:string; digest:string}>()
    if (!receipt) return false
    const guard = new Bindings()
    const allowed = edit.policy(guard)
    if (!await ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...guard.values).first()) throw new Stage0Error('not_found')
    if (receipt.digest !== digest || receipt.id !== edit.id) throw new Stage0Error('conflict')
    return true
  }
  if (!await replay()) {
    try { await edit.apply(digest) }
    catch (error) {
      if (!(error instanceof Stage0Error && error.code === 'conflict') &&
          !(error instanceof Error && error.message.includes('UNIQUE constraint failed'))) throw error
      if (!await replay()) throw new Stage0Error('conflict')
    }
  }
  return { id: edit.id }
}

export async function updateVolunteer(ctx: CommandContext, value: unknown) {
  const input = exactObject(value, ['organizationId','programId','locationId','personId','displayName','expectedName'], true)
  const scope = scopeFrom(input), id = text(input.personId), name = text(input.displayName), expected = text(input.expectedName)
  const policy = (b: Bindings) => {
    const read = volunteerWritePredicate(b, ctx.principal, scope.org, {kind:'program_location', ...scope}, 'people.read', ctx.clock.now())
    // A name is organization-wide, even when a person is visible in more than one scope.
    return `(${read}) AND ${personScope(b, scope, id)} AND EXISTS(SELECT 1 FROM organizations
      WHERE id=${b.add(scope.org)} AND owner_account_id=${b.add(ctx.principal.accountId)})`
  }
  return editWithReceipt(ctx, {kind:'person',scope,id, input:[expected,name], policy, apply: async digest => {
    const b = new Bindings()
    const guard = `${policy(b)} AND EXISTS(SELECT 1 FROM volunteer_people WHERE
      organization_id=${b.add(scope.org)} AND id=${b.add(id)} AND display_name=${b.add(expected)})`
    await guardedBatch(ctx, guard, b.values, [
      ctx.db.prepare('UPDATE volunteer_people SET display_name=? WHERE organization_id=? AND id=?').bind(name,scope.org,id),
      ctx.db.prepare('INSERT INTO volunteer_people_receipts VALUES(?,?,?,?,?)').bind(ctx.principal.accountId,scope.org,ctx.idempotencyKey,digest,id),
      ctx.db.prepare('INSERT INTO volunteer_people_events VALUES(?,?,?,?,?,?,?)').bind(ctx.ids.next(),scope.org,id,ctx.principal.accountId,ctx.principal.sessionId,ctx.requestId,ctx.clock.now()),
    ])
  }})
}

function shiftValues(title: unknown, start: unknown, end: unknown, capacity: unknown) {
  if (typeof start !== 'number' || typeof end !== 'number' || typeof capacity !== 'number' ||
      ![start,end,capacity].every(Number.isSafeInteger) || start < 0 || end <= start || capacity < 0 || capacity > 100000)
    throw new Stage0Error('invalid_input')
  return { title:text(title), start, end, capacity }
}

/** A published shift can be moved only before it begins and before anyone commits to it. */
export function uncommittedFutureOccurrence(b: Bindings, now: number) {
  return `o.starts_at>${b.add(now)}
    AND NOT EXISTS(SELECT 1 FROM volunteer_assignments a WHERE a.organization_id=o.organization_id AND a.occurrence_id=o.id AND a.status='confirmed')
    AND NOT EXISTS(SELECT 1 FROM volunteer_offers x WHERE x.organization_id=o.organization_id AND x.occurrence_id=o.id AND x.state='offered' AND x.expires_at>${b.add(now)})
    AND NOT EXISTS(SELECT 1 FROM volunteer_group_holds h WHERE h.organization_id=o.organization_id AND h.occurrence_id=o.id)`
}

export async function updateOccurrence(ctx: CommandContext, value: unknown) {
  const input = exactObject(value, ['organizationId','programId','locationId','occurrenceId','title','startsAt','endsAt','capacity','expectedTitle','expectedStartsAt','expectedEndsAt','expectedCapacity'], true)
  const scope = scopeFrom(input), id = text(input.occurrenceId)
  const next = shiftValues(input.title,input.startsAt,input.endsAt,input.capacity)
  const expected = shiftValues(input.expectedTitle,input.expectedStartsAt,input.expectedEndsAt,input.expectedCapacity)
  const record = (b: Bindings) => `o.organization_id=${b.add(scope.org)} AND o.id=${b.add(id)}
    AND o.program_id=${b.add(scope.programId)} AND o.location_id=${b.add(scope.locationId)}`
  const authority = (b: Bindings) => volunteerWritePredicate(b,ctx.principal,scope.org,{kind:'program_location',...scope},'schedule.manage',ctx.clock.now())
  const policy = (b: Bindings) => `(${authority(b)}) AND EXISTS(SELECT 1 FROM volunteer_occurrences o WHERE ${record(b)})`
  return editWithReceipt(ctx, {kind:'shift',scope,id,input:[expected,next],policy,apply:async digest => {
    const b = new Bindings()
    const now = ctx.clock.now()
    const guard = `(${authority(b)}) AND EXISTS(SELECT 1 FROM volunteer_occurrences o WHERE ${record(b)}
      AND o.title=${b.add(expected.title)} AND o.starts_at=${b.add(expected.start)} AND o.ends_at=${b.add(expected.end)} AND o.capacity=${b.add(expected.capacity)}
      AND ((o.status='draft' AND NOT EXISTS(SELECT 1 FROM volunteer_role_requirements r WHERE r.organization_id=o.organization_id AND r.occurrence_id=o.id AND r.capacity>${b.add(next.capacity)}))
        OR (o.status='published' AND o.capacity=${b.add(next.capacity)}
          AND ((o.starts_at=${b.add(next.start)} AND o.ends_at=${b.add(next.end)})
            OR (${uncommittedFutureOccurrence(b, now)} AND ${b.add(next.start)}>${b.add(now)})))))`
    await guardedBatch(ctx,guard,b.values,[
      ctx.db.prepare('UPDATE volunteer_occurrences SET title=?,starts_at=?,ends_at=?,capacity=? WHERE organization_id=? AND id=?')
        .bind(next.title,next.start,next.end,next.capacity,scope.org,id),
      recordPlacementChanges(ctx, scope.org, { occurrenceId: id }, now),
      ctx.db.prepare('INSERT INTO volunteer_occurrence_receipts VALUES(?,?,?,?,?)').bind(ctx.principal.accountId,scope.org,ctx.idempotencyKey,digest,id),
    ])
  }})
}
