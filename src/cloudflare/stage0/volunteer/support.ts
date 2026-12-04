import { secretDigest } from '../auth/secrets'
import { liveSessionCondition } from '../auth/sessions'
import type { CommandContext } from '../contracts'
import { Bindings, guardedBatch } from '../db'
import { Stage0Error } from '../errors'
import { volunteerWritePredicate } from './policy'

type Selection = { organizationId: string; programId: string; locationId: string; personId?: string }
type Link = Selection & { personId: string; volunteerAccountId: string; placementId: string }
type State = 'open' | 'in_progress' | 'awaiting_volunteer' | 'resolved' | 'closed'
type Snapshot = { version: number; state: State; assigneeId: string | null; dueAt: number | null; nextAction: string | null }
type Ticket = Link & Snapshot & { id: string; concern: string; source: 'portal' | 'phone' | 'in_person'; openedAt: number }

const selectTicket = `r.organization_id AS organizationId,r.program_id AS programId,r.location_id AS locationId,r.person_id AS personId,
  r.volunteer_account_id AS volunteerAccountId,r.placement_id AS placementId,r.id,r.concern,r.source,r.opened_at AS openedAt,
  coalesce(u.version,1) AS version,coalesce(u.state,'open') AS state,u.assignee_id AS assigneeId,u.due_at AS dueAt,u.next_action AS nextAction`
const tickets = `FROM volunteer_support_requests r LEFT JOIN volunteer_support_updates u
  ON u.organization_id=r.organization_id AND u.request_id=r.id AND u.version=(
    SELECT max(version) FROM volunteer_support_updates WHERE organization_id=r.organization_id AND request_id=r.id)`
const stateOptions = new Set<State>(['open','in_progress','awaiting_volunteer','resolved','closed'])
const finished = (state: State) => state === 'closed' || state === 'resolved'

function requiredText(input: unknown, limit: number) {
  if (typeof input !== 'string' || !input.trim() || input.length > limit ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input)) throw new Stage0Error('invalid_input')
  return input.trim()
}

function nullableText(input: unknown, limit: number) {
  return input === null ? null : requiredText(input, limit)
}

function requestKey(ctx: CommandContext) {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(ctx.idempotencyKey)) throw new Stage0Error('invalid_input')
  return ctx.idempotencyKey
}

function staffPredicate(b: Bindings, ctx: CommandContext, scope: Selection) {
  const selection = { kind: 'program_location' as const, programId: scope.programId, locationId: scope.locationId }
  const read = volunteerWritePredicate(b, ctx.principal, scope.organizationId, selection, 'people.read', ctx.clock.now())
  const review = volunteerWritePredicate(b, ctx.principal, scope.organizationId, selection, 'readiness.review', ctx.clock.now())
  return `(${read}) AND (${review})`
}

const links = `FROM volunteer_portal_invitations i
  JOIN volunteer_assignments a ON a.organization_id=i.organization_id AND a.id=i.assignment_id
  JOIN volunteer_occurrences o ON o.organization_id=a.organization_id AND o.id=a.occurrence_id
  JOIN volunteer_availability_links l ON l.organization_id=i.organization_id AND l.person_id=i.person_id AND l.account_id=i.account_id
  JOIN accounts v ON v.id=i.account_id AND v.email_verified_at IS NOT NULL AND v.disabled_at IS NULL
  JOIN organizations g ON g.id=i.organization_id`

function volunteerPredicate(b: Bindings, ctx: CommandContext) {
  const live = liveSessionCondition(ctx.principal, ctx.clock.now())
  let index = 0
  const session = live.sql.replace(/\?/g, () => b.add(live.values[index++]))
  const row = b.add(ctx.principal.sessionId), account = b.add(ctx.principal.accountId)
  return `(${session}) AND v.id=${account}
    AND EXISTS(SELECT 1 FROM stage0_live_sessions s LEFT JOIN identity_connections c ON c.id=s.connection_id
      WHERE s.id=${row} AND s.assurance!='enrollment' AND (c.organization_id IS NULL OR c.organization_id=g.id)
      AND (g.required_connection_id IS NULL OR (s.method='saml' AND s.connection_id=g.required_connection_id)))`
}

function linkScope(b: Bindings, item: Link) {
  return `i.organization_id=${b.add(item.organizationId)} AND o.program_id=${b.add(item.programId)}
    AND o.location_id=${b.add(item.locationId)} AND i.person_id=${b.add(item.personId)} AND i.account_id=${b.add(item.volunteerAccountId)}`
}

function volunteerCase(b: Bindings, ctx: CommandContext, item: Link) {
  return `EXISTS(SELECT 1 ${links} WHERE ${linkScope(b,item)} AND (${volunteerPredicate(b,ctx)}))`
}

function eligibleAssignees(b: Bindings, scope: Selection) {
  const org = b.add(scope.organizationId), program = b.add(scope.programId), location = b.add(scope.locationId)
  return `FROM organization_memberships m JOIN accounts a ON a.id=m.account_id
    JOIN organizations g ON g.id=m.organization_id
    WHERE m.organization_id=${org} AND m.state='active' AND a.disabled_at IS NULL
    AND a.email_verified_at IS NOT NULL AND EXISTS(SELECT 1 FROM passkey_credentials k WHERE k.account_id=a.id AND k.disabled_at IS NULL)
    AND (g.owner_account_id=a.id OR (EXISTS(SELECT 1 FROM membership_grants p WHERE p.membership_id=m.id
      AND p.organization_id=g.id AND p.action='program.read' AND
      (p.scope_kind='organization' OR ((p.program_id IS NULL OR p.program_id=${program}) AND (p.location_id IS NULL OR p.location_id=${location}))))
    AND (SELECT count(DISTINCT vg.action) FROM volunteer_grants vg WHERE vg.membership_id=m.id AND vg.organization_id=g.id
      AND vg.action IN ('people.read','readiness.review') AND (vg.program_id IS NULL OR vg.program_id=${program})
      AND (vg.location_id IS NULL OR vg.location_id=${location}))=2))`
}

export async function volunteerSupportHome(ctx: CommandContext) {
  const b = new Bindings(), policy = volunteerPredicate(b,ctx)
  const { results: placements } = await ctx.db.prepare(`SELECT DISTINCT a.id,g.id AS organizationId,g.name AS organizationName,o.title AS shiftTitle
    ${links} WHERE ${policy} AND a.status='confirmed' ORDER BY o.starts_at DESC,a.id LIMIT 50`)
    .bind(...b.values).all<{ id:string; organizationId:string; organizationName:string; shiftTitle:string }>()
  const c = new Bindings(), active = volunteerPredicate(c,ctx)
  const { results: requests } = await ctx.db.prepare(`SELECT DISTINCT r.id,g.name AS organizationName,r.concern,r.opened_at AS openedAt,
    coalesce(u.state,'open') AS state,coalesce(u.version,1) AS version ${tickets}
    JOIN volunteer_portal_invitations i ON i.organization_id=r.organization_id AND i.person_id=r.person_id AND i.account_id=r.volunteer_account_id
    JOIN volunteer_assignments a ON a.organization_id=i.organization_id AND a.id=i.assignment_id
    JOIN volunteer_occurrences o ON o.organization_id=a.organization_id AND o.id=a.occurrence_id AND o.program_id=r.program_id AND o.location_id=r.location_id
    JOIN volunteer_availability_links l ON l.organization_id=i.organization_id AND l.person_id=i.person_id AND l.account_id=i.account_id
    JOIN organizations g ON g.id=r.organization_id
    JOIN accounts v ON v.id=r.volunteer_account_id AND v.email_verified_at IS NOT NULL AND v.disabled_at IS NULL
    WHERE ${active} ORDER BY r.opened_at DESC,r.id LIMIT 50`).bind(...c.values)
    .all<{id:string; organizationName:string; concern:string; openedAt:number; state:State; version:number}>()
  return { placements, requests }
}

export async function staffSupportQueue(ctx: CommandContext, scope: Selection) {
  const b = new Bindings(), authorized = staffPredicate(b,ctx,scope)
  const person = scope.personId ? `AND r.person_id=${b.add(scope.personId)}` : ''
  const now = b.add(ctx.clock.now())
  const eligible = eligibleAssignees(b,scope)
  const { results } = await ctx.db.prepare(`SELECT ${selectTicket},v.display_name AS volunteerName,
    (u.assignee_id IS NULL OR NOT EXISTS(SELECT 1 ${eligible} AND m.id=u.assignee_id)) AS unassigned,
    (u.due_at IS NOT NULL AND u.due_at<=${now} AND u.state NOT IN ('closed','resolved')) AS overdue
    ${tickets} JOIN volunteer_people v ON v.organization_id=r.organization_id AND v.id=r.person_id
    WHERE (${authorized}) AND r.organization_id=${b.add(scope.organizationId)} AND r.program_id=${b.add(scope.programId)}
    AND r.location_id=${b.add(scope.locationId)} ${person}
    ORDER BY coalesce(u.state,'open') IN ('closed','resolved'),overdue DESC,unassigned DESC,r.opened_at DESC,r.id LIMIT 51`).bind(...b.values)
    .all<Ticket & { volunteerName:string; unassigned:number; overdue:number }>()
  const choices = new Bindings(), allowed = staffPredicate(choices,ctx,scope)
  if (!await ctx.db.prepare(`SELECT 1 WHERE ${allowed}`).bind(...choices.values).first()) throw new Stage0Error('not_found')
  const verified = scope.personId ? await staffLink(ctx,scope) : null
  return {
    requests: results.slice(0,50).map(({ volunteerAccountId: _id, placementId: _placement, ...item })=>item),
    truncated: results.length>50, canRecord: Boolean(verified),
  }
}

async function staffLink(ctx: CommandContext, scope: Selection) {
  const b = new Bindings(), access = staffPredicate(b,ctx,scope)
  return ctx.db.prepare(`SELECT i.organization_id AS organizationId,o.program_id AS programId,o.location_id AS locationId,
    i.person_id AS personId,i.account_id AS volunteerAccountId,a.id AS placementId ${links}
    WHERE (${access}) AND i.organization_id=${b.add(scope.organizationId)} AND o.program_id=${b.add(scope.programId)}
    AND o.location_id=${b.add(scope.locationId)} AND i.person_id=${b.add(scope.personId??'')}
    ORDER BY o.starts_at DESC,a.id LIMIT 1`).bind(...b.values).first<Link>()
}

async function volunteerLink(ctx: CommandContext, organizationId: string, placementId: string) {
  const b=new Bindings(), access=volunteerPredicate(b,ctx)
  return ctx.db.prepare(`SELECT i.organization_id AS organizationId,o.program_id AS programId,o.location_id AS locationId,
    i.person_id AS personId,i.account_id AS volunteerAccountId,a.id AS placementId ${links}
    WHERE (${access}) AND i.organization_id=${b.add(organizationId)} AND i.assignment_id=${b.add(placementId)} LIMIT 2`).bind(...b.values).all<Link>()
}

export async function openVolunteerSupport(ctx: CommandContext, input: Record<string, unknown>) {
  const placement = requiredText(input.placementId,256), found=await volunteerLink(ctx,requiredText(input.organizationId,256),placement)
  if (found.results.length!==1) throw new Stage0Error('not_found')
  return open(ctx,found.results[0],'portal',requiredText(input.concern,600))
}

export async function recordStaffSupport(ctx: CommandContext, scope: Selection, input: Record<string, unknown>) {
  if (input.source!=='phone' && input.source!=='in_person') throw new Stage0Error('invalid_input')
  const link=await staffLink(ctx,scope)
  if (!link) throw new Stage0Error('not_found')
  return open(ctx,link,input.source,requiredText(input.concern,600))
}

async function open(ctx: CommandContext, link: Link, source: Ticket['source'], concern: string) {
  const key=requestKey(ctx)
  const lookup=async()=>{
    const b=new Bindings()
    const policy=source==='portal' ? volunteerCase(b,ctx,link) : staffPredicate(b,ctx,link)
    const found=await ctx.db.prepare(`SELECT id,concern,source,person_id,program_id,location_id,volunteer_account_id,placement_id
      FROM volunteer_support_requests WHERE organization_id=${b.add(link.organizationId)} AND opened_by=${b.add(ctx.principal.accountId)}
      AND request_key=${b.add(key)} AND (${policy})`).bind(...b.values)
      .first<{id:string;concern:string;source:string;person_id:string;program_id:string;location_id:string;volunteer_account_id:string;placement_id:string}>()
    if (found && (found.concern!==concern || found.source!==source || found.person_id!==link.personId ||
      found.program_id!==link.programId || found.location_id!==link.locationId || found.volunteer_account_id!==link.volunteerAccountId || (source==='portal' && found.placement_id!==link.placementId))) throw new Stage0Error('conflict')
    return found ? { id:found.id,version:1 } : null
  }
  const recent=await lookup()
  if (recent) return recent
  const b=new Bindings(), linked=linkScope(b,link)
  const policy=source==='portal' ? volunteerPredicate(b,ctx) : staffPredicate(b,ctx,link)
  const active=source==='portal' ? "AND a.status='confirmed'" : ''
  const placement=b.add(link.placementId)
  const absent=`NOT EXISTS(SELECT 1 FROM volunteer_support_requests WHERE organization_id=${b.add(link.organizationId)}
    AND opened_by=${b.add(ctx.principal.accountId)} AND request_key=${b.add(key)})`
  const id=ctx.ids.next()
  try {
    await guardedBatch(ctx,`(${absent}) AND EXISTS(SELECT 1 ${links} WHERE ${linked} AND a.id=${placement} AND (${policy}) ${active})`,b.values,[
      ctx.db.prepare(`INSERT INTO volunteer_support_requests(organization_id,id,program_id,location_id,person_id,volunteer_account_id,placement_id,opened_by,session_id,source,concern,opened_at,request_key)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(link.organizationId,id,link.programId,link.locationId,link.personId,link.volunteerAccountId,link.placementId,
          ctx.principal.accountId,ctx.principal.sessionId,source,concern,ctx.clock.now(),key),
    ])
  } catch(error) {
    const concurrent=await lookup()
    if (concurrent) return concurrent
    throw error
  }
  return { id,version:1 }
}

async function getTicket(ctx: CommandContext, id: string, staffScope?: Selection): Promise<Ticket> {
  const b=new Bindings()
  const access=staffScope
    ? `r.organization_id=${b.add(staffScope.organizationId)} AND r.program_id=${b.add(staffScope.programId)}
        AND r.location_id=${b.add(staffScope.locationId)} AND (${staffPredicate(b,ctx,staffScope)})`
    : `EXISTS(SELECT 1 ${links} WHERE i.organization_id=r.organization_id AND i.person_id=r.person_id
        AND i.account_id=r.volunteer_account_id AND o.program_id=r.program_id AND o.location_id=r.location_id
        AND (${volunteerPredicate(b,ctx)}))`
  const saved=await ctx.db.prepare(`SELECT ${selectTicket} ${tickets}
    WHERE r.id=${b.add(id)} AND (${access}) LIMIT 2`).bind(...b.values).all<Ticket>()
  if (saved.results.length!==1) throw new Stage0Error('not_found')
  return saved.results[0]
}

export async function supportDetail(ctx: CommandContext, id: string, scope?: Selection) {
  const ticket=await getTicket(ctx,id,scope)
  const b=new Bindings(), access=scope ? staffPredicate(b,ctx,ticket) : volunteerCase(b,ctx,ticket)
  const privateColumns=scope ? ',internal_note AS internalNote,(SELECT display_name FROM accounts WHERE id=actor_account_id) AS actorName' : ''
  const {results}=await ctx.db.prepare(`SELECT version,actor_kind AS actor,state,message,created_at AS createdAt${privateColumns}
    FROM volunteer_support_updates WHERE organization_id=${b.add(ticket.organizationId)} AND request_id=${b.add(id)}
    AND version<=${b.add(ticket.version)} AND (${access}) ${scope?'':'AND message IS NOT NULL'} ORDER BY version DESC LIMIT 50`).bind(...b.values).all()
  if (!scope) {
    await getTicket(ctx,id)
    return { id,version:ticket.version,state:ticket.state,concern:ticket.concern,openedAt:ticket.openedAt,updates:results.reverse() }
  }
  const a=new Bindings(), authorization=staffPredicate(a,ctx,ticket), eligible=eligibleAssignees(a,ticket)
  const {results:assignees}=await ctx.db.prepare(`SELECT m.id,a.display_name AS name ${eligible} AND (${authorization})
    ORDER BY a.display_name,m.id LIMIT 50`).bind(...a.values).all<{id:string;name:string}>()
  await getTicket(ctx,id,scope)
  const {volunteerAccountId: _account,placementId: _placement,...fields}=ticket
  return { ...fields,updates:results.reverse(),assignees }
}

export async function replyToSupport(ctx: CommandContext, id: string, input: Record<string, unknown>) {
  const message=requiredText(input.message,600), ticket=await getTicket(ctx,id), version=expectedVersion(input.expectedVersion)
  return update(ctx,ticket,'volunteer',version,{message},() => {
    if (finished(ticket.state)) throw new Stage0Error('conflict')
    return {...ticket,state:ticket.state==='awaiting_volunteer'?'in_progress':ticket.state,message,internalNote:null}
  })
}

export async function manageSupport(ctx: CommandContext, scope: Selection, id: string, input: Record<string, unknown>) {
  const ticket=await getTicket(ctx,id,scope), version=expectedVersion(input.expectedVersion)
  const {state,assigneeId,dueAt}=input
  const message=nullableText(input.message,600), internalNote=nullableText(input.internalNote,600),nextAction=nullableText(input.nextAction,240)
  if (typeof state!=='string'||!stateOptions.has(state as State) ||
    (assigneeId!==null && (typeof assigneeId!=='string'||!/^[-\w:]{1,256}$/.test(assigneeId))) ||
    (dueAt!==null && (typeof dueAt!=='number'||!Number.isSafeInteger(dueAt)||dueAt<0||dueAt>8_640_000_000_000_000))) throw new Stage0Error('invalid_input')
  const normalized={state:state as State,assigneeId,dueAt,nextAction,message,internalNote}
  return update(ctx,ticket,'staff',version,normalized,()=>{
    const reopening=finished(ticket.state)&&!finished(normalized.state)
    if ((reopening || (ticket.state!==normalized.state && finished(normalized.state))) && !message) throw new Stage0Error('invalid_input')
    if (ticket.state===normalized.state && ticket.assigneeId===assigneeId && ticket.dueAt===dueAt &&
       ticket.nextAction===nextAction && !message && !internalNote) throw new Stage0Error('invalid_input')
    return normalized
  })
}

function expectedVersion(value: unknown) {
  if (typeof value!=='number'||!Number.isSafeInteger(value)||value<1||value>=Number.MAX_SAFE_INTEGER) throw new Stage0Error('invalid_input')
  return value
}

async function update(ctx: CommandContext, ticket: Ticket, actor: 'staff'|'volunteer', version: number, input: unknown,
  resolve:()=> Omit<Snapshot,'version'> & {message:string|null;internalNote:string|null}) {
  const key=requestKey(ctx), digest=await secretDigest(JSON.stringify([actor,version,input]))
  const access=(b:Bindings)=>actor==='staff'?staffPredicate(b,ctx,ticket):volunteerCase(b,ctx,ticket)
  const lookup=async()=>{
    const b=new Bindings()
    const saved=await ctx.db.prepare(`SELECT version,digest FROM volunteer_support_updates
      WHERE organization_id=${b.add(ticket.organizationId)} AND request_id=${b.add(ticket.id)}
      AND actor_account_id=${b.add(ctx.principal.accountId)} AND request_key=${b.add(key)} AND (${access(b)})`)
      .bind(...b.values).first<{version:number;digest:string}>()
    if (saved && saved.digest!==digest) throw new Stage0Error('conflict')
    return saved ? { version:saved.version } : null
  }
  const prior=await lookup()
  if (prior) return prior
  if (version!==ticket.version) throw new Stage0Error('conflict')
  const choice=resolve(), b=new Bindings(), authorized=access(b)
  const org=b.add(ticket.organizationId), id=b.add(ticket.id)
  // Volunteer replies preserve assignment metadata. Only staff can change the
  // assignee, and the new assignee must still be eligible at commit time.
  const assigned=actor==='staff'&&choice.assigneeId!==null&&choice.assigneeId!==ticket.assigneeId
    ? `EXISTS(SELECT 1 ${eligibleAssignees(b,ticket)} AND m.id=${b.add(choice.assigneeId)})` : '1'
  try {
    await guardedBatch(ctx,`(${authorized}) AND (${assigned}) AND (SELECT coalesce(max(version),1)
      FROM volunteer_support_updates WHERE organization_id=${org} AND request_id=${id})=${b.add(version)}`,b.values,[
        ctx.db.prepare(`INSERT INTO volunteer_support_updates(organization_id,request_id,version,actor_account_id,session_id,actor_kind,state,assignee_id,due_at,next_action,message,internal_note,created_at,request_key,digest)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(ticket.organizationId,ticket.id,version+1,ctx.principal.accountId,ctx.principal.sessionId,
            actor,choice.state,choice.assigneeId,choice.dueAt,choice.nextAction,choice.message,choice.internalNote,ctx.clock.now(),key,digest),
      ])
  } catch(error) {
    const concurrent=await lookup()
    if (concurrent) return concurrent
    throw error
  }
  return {version:version+1}
}
