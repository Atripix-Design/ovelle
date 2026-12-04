import { beforeEach, expect, it } from 'vitest'
import { issueSession, type IssuedSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createStage0Backend } from '../../../src/cloudflare/stage0/backend'
import { loadStage0Config } from '../../../src/cloudflare/stage0/config'
import { databaseFixture } from './database'

let f: Awaited<ReturnType<typeof databaseFixture>>
let backend: ReturnType<typeof createStage0Backend>
let owner: IssuedSession, leader: IssuedSession, other: IssuedSession
let nextKey = 0
const hour = 3_600_000
const scope = { programId: 'a1', locationId: 'ax' }
const api = '/api/v1/organizations/org-a'
const groups = `${api}/volunteer-groups/shift`
const leaderPage = '/api/v1/volunteer/group-bookings'
const query = '?programId=a1&locationId=ax'

function call(path: string, actor: IssuedSession, body?: object, key = `group-bookings-${++nextKey}`, method = body ? 'POST' : 'GET') {
  const headers = new Headers()
  const native = actor.principal.transport === 'desktop'
  if (native) headers.set('Authorization', `Bearer ${actor.token}`)
  else {
    headers.set('Cookie', `__Host-ovelle_session=${actor.token}`)
    headers.set('Origin', f.ctx.config.origin)
    if (actor.csrfToken) headers.set('X-CSRF-Token', actor.csrfToken)
  }
  if (body) {
    headers.set('Content-Type', 'application/json')
    headers.set('Idempotency-Key', key)
  }
  return backend.fetch(new Request(f.ctx.config.origin + (native ? path.replace('/api/v1/', '/api/v1/native/') : path), {
    method, body: body && JSON.stringify(body), headers,
  }), '192.0.2.45')
}

async function reserve(places: number, name = 'School club', key?: string) {
  const response = await call(groups, owner, { ...scope, roleId: 'pack', name, places }, key)
  expect(response.status).toBe(201)
  return (await response.json() as { id: string }).id
}

async function confirmed(personId: string, roleId = 'pack') {
  return call(`${api}/volunteer-assignments`, owner, { ...scope, occurrenceId: 'shift', roleId, personId })
}

type Booking = { name: string; heldPlaces: number; confirmedPlaces: number; reservedPlaces: number; members: { name: string; readiness: string }[] }
async function groupList(actor: IssuedSession = owner) {
  const response = await call(actor === owner ? groups + query : leaderPage, actor)
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toContain('no-store')
  return (await response.json() as { bookings: Booking[] }).bookings
}

beforeEach(async () => {
  f = await databaseFixture()
  const bindings = {
    APP_ENV: 'development', AUTH_ORIGIN: 'https://dev.ovelle.org', AUTH_RP_ID: 'dev.ovelle.org',
    AUTH_EMAIL_FROM: 'fixture@example.test', TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: 'A'.repeat(43),
  }
  f.ctx.config = loadStage0Config(bindings)
  owner = await issueSession(f.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  leader = await issueSession(f.ctx, { accountId: 'b', method: 'password' }, 'browser')
  other = await issueSession(f.ctx, { accountId: 'c', method: 'password' }, 'browser')
  backend = createStage0Backend(bindings, { db: f.db, clock: f.ctx.clock, ids: f.ctx.ids, email: { async send() { throw new Error('unexpected delivery') } } })
  const now = f.ctx.clock.now()
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Food sorting',?,?,12,'published')", now + hour, now + hour * 2),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','pack','Packer',12)"),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','guide','Guide',12)"),
    ...Array.from({ length: 13 }, (_, n) => f.execute("INSERT INTO volunteer_people VALUES(?,'org-a',?,?)", `p${n + 1}`, `Volunteer ${n + 1}`, now)),
    ...['pack', 'guide'].flatMap(role => Array.from({ length: 12 }, (_, n) => f.execute(
      "INSERT INTO volunteer_readiness VALUES('org-a','shift',?,?,'ready','a',?)", role, `p${n + 1}`, now,
    ))),
  ])
})

it('reserves six of twelve, confirms four group members, and returns two unused places to the shared pool', async () => {
  const id = await reserve(6, 'School club', 'reserve-six-fixed-retry')
  expect(await reserve(6, 'School club', 'reserve-six-fixed-retry')).toBe(id)
  const assign = (personId: string, key?: string) => call(`${groups}/${id}/assign`, owner, { ...scope, personId }, key)
  expect((await assign('p13')).status).toBe(409)
  const first = await assign('p1', 'group-person-one-retry')
  expect(first.status).toBe(201)
  expect(await (await assign('p1', 'group-person-one-retry')).json()).toEqual(await first.json())
  for (const person of ['p2', 'p3', 'p4']) expect((await assign(person)).status).toBe(201)
  expect(await groupList()).toMatchObject([{ reservedPlaces: 6, confirmedPlaces: 4, heldPlaces: 2, members: Array(4).fill(expect.objectContaining({ readiness: 'ready' })) }])
  expect(await (await call(`${api}/volunteer-occurrences/shift${query}`, owner)).json()).toMatchObject({ occurrence: { assigned: 4, held: 2, capacity: 12 } })
  for (const person of ['p5', 'p6', 'p7', 'p8', 'p9', 'p10']) expect((await confirmed(person)).status).toBe(201)
  expect((await confirmed('p11', 'guide')).status).toBe(409)
  await expect(f.execute("UPDATE volunteer_occurrences SET capacity=11 WHERE id='shift'").run()).rejects.toThrow(/volunteer_occurrence_in_use/)
  await expect(f.execute("UPDATE volunteer_role_requirements SET capacity=11 WHERE occurrence_id='shift' AND role_id='pack'").run()).rejects.toThrow(/volunteer_role_in_use/)
  const release = () => call(`${groups}/${id}/release`, owner, scope, 'release-school-fixed-retry')
  expect(await (await release()).json()).toMatchObject({ id, releasedPlaces: 2 })
  expect(await (await release()).json()).toMatchObject({ id, releasedPlaces: 2 })
  expect((await assign('p11')).status).toBe(409)
  for (const person of ['p11', 'p12']) expect((await confirmed(person, 'guide')).status).toBe(201)
  expect(await groupList()).toMatchObject([{ confirmedPlaces: 4, heldPlaces: 0 }])
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_assignments WHERE occurrence_id='shift' AND status='confirmed'").first('n')).toBe(12)
})

it('awards a competing final group place once and restores a canceled place to that group', async () => {
  const id = await reserve(1)
  const assign = (personId: string) => call(`${groups}/${id}/assign`, owner, { ...scope, personId })
  const contenders = await Promise.all([assign('p1'), assign('p2')])
  expect(contenders.map(response => response.status).sort()).toEqual([201, 409])
  const { assignmentId } = await contenders.find(item => item.status === 201)!.json() as { assignmentId: string }
  expect((await call(`${api}/volunteer-assignments/${assignmentId}/cancel`, owner, { ...scope, reason: 'Group member unavailable' })).status).toBe(200)
  expect(await groupList()).toMatchObject([{ confirmedPlaces: 0, heldPlaces: 1 }])
  expect((await assign('p3')).status).toBe(201)
  expect(await f.execute("SELECT status FROM volunteer_assignments WHERE id=?", assignmentId).first('status')).toBe('canceled')
  const active = await f.execute("SELECT count(*) AS n FROM volunteer_group_assignments g JOIN volunteer_assignments a ON a.id=g.assignment_id AND a.organization_id=g.organization_id WHERE g.booking_id=? AND a.status='confirmed'", id).first('n')
  expect(active).toBe(1)
})

it('restricts group leaders to the explicitly appointed booking and removes access on revocation', async () => {
  const school = await reserve(2)
  const library = await reserve(2, 'Library volunteers')
  expect((await call(`${groups}/${school}/assign`, owner, { ...scope, personId: 'p1' })).status).toBe(201)
  expect((await call(`${groups}/${library}/assign`, owner, { ...scope, personId: 'p2' })).status).toBe(201)
  expect(await groupList(leader)).toEqual([])
  expect((await call(`${groups}/${school}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
  const visible = await groupList(leader)
  expect(visible).toHaveLength(1)
  expect(visible).toMatchObject([{ name: 'School club', members: [{ name: 'Volunteer 1', readiness: 'ready' }] }])
  expect(Object.keys(visible[0].members[0]).sort()).toEqual(['name', 'readiness'])
  expect(JSON.stringify(visible)).not.toMatch(/Library volunteers|Volunteer 2|@example.test|privateNote|approvedMinutes/)
  expect(await groupList(other)).toEqual([])
  expect((await call(groups + query, leader)).status).toBe(404)
  expect((await call(`${api}/volunteer-hours/private-submission/review`, leader, { ...scope, decision: 'approve', approvedMinutes: 60, reason: null })).ok).toBe(false)
  expect((await call(`${groups}/${school}/leader`, owner, { ...scope, email: null })).status).toBe(200)
  expect(await groupList(leader)).toEqual([])
})

it('prevents a waitlist offer or walk-in from spending an unclaimed group reservation', async () => {
  await reserve(12)
  await expect(f.execute("UPDATE volunteer_occurrences SET starts_at=starts_at+1 WHERE id='shift'").run()).rejects.toThrow(/volunteer_occurrence_in_use/)
  await f.execute("INSERT INTO volunteer_people_scopes(organization_id,person_id,program_id,location_id) VALUES('org-a','p1','a1','ax')").run()
  const waiting = await call(`${api}/volunteer-occurrences/shift/waitlist`, owner, { ...scope, roleId: 'pack', personId: 'p1' })
  expect(waiting.status).toBe(201)
  const { id } = await waiting.json() as { id: string }
  expect((await call(`${api}/volunteer-waitlist/${id}/offers`, owner, { ...scope, expiresAt: f.ctx.clock.now() + hour })).status).toBe(409)
  expect((await call(`${api}/volunteer-walk-ins`, owner, { ...scope, occurrenceId: 'shift', roleId: 'pack', personId: 'p2' })).status).toBe(409)
  expect((await confirmed('p3')).status).toBe(409)
})

const signup = '/api/v1/volunteer/group-signup'
async function openSignup(id: string, token: string) {
  const response = await call(`${groups}/${id}/signup-link`, owner, { ...scope, token })
  expect(response.status).toBe(201)
  const link = await response.json() as { id: string; url: string }
  expect(link.url).toBe(`${f.ctx.config.origin}/volunteer#group=${token}`)
  return link
}
async function applicants(bookingId: string) {
  const response = await call(groups + query, owner)
  expect(response.status).toBe(200)
  const { bookings } = await response.json() as { bookings: { id: string; applicants: { id: string; email: string }[] }[] }
  return bookings.find(booking => booking.id === bookingId)!.applicants
}

it('accepts a verified opt-in without exposing a roster or consuming a hold, then admits one ready person through the portal', async () => {
  const id = await reserve(2)
  expect((await call(`${groups}/${id}/assign`, owner, { ...scope, personId: 'p1' })).status).toBe(201)
  const token = 'G'.repeat(43)
  const link = await openSignup(id, token)
  expect(await openSignup(id, token)).toEqual(link)
  const preview = await call(`${signup}/preview`, other, { token })
  expect(preview.status).toBe(200)
  expect(preview.headers.get('Cache-Control')).toContain('no-store')
  expect(await preview.json()).toEqual({ title: 'Food sorting', startsAt: f.ctx.clock.now() + hour, signupClosesAt: f.ctx.clock.now() + hour, timeZone: 'UTC', status: 'open' })
  expect(await groupList(other)).toEqual([])
  const request = () => call(`${signup}/request`, other, { token })
  const concurrent = await Promise.all([request(), request()])
  for (const response of concurrent) expect(await response.json()).toEqual({ status: 'requested' })
  expect(await groupList()).toMatchObject([{ heldPlaces: 1, confirmedPlaces: 1 }])
  const pending = await applicants(id)
  expect(pending).toEqual([{ id: expect.any(String), name: expect.any(String), email: 'c@example.test' }])
  const placements = '/api/v1/volunteer/placements'
  expect(await (await call(placements, other)).json()).toEqual({ placements: [] })
  const admit = (personId: string, key?: string) => call(`${groups}/${id}/admit`, owner, { ...scope, personId, applicantId: pending[0].id }, key)
  expect((await admit('p13')).status).toBe(409)
  const first = await admit('p2', 'admit-group-person-two')
  expect(first.status).toBe(201)
  expect(await (await admit('p2', 'admit-group-person-two')).json()).toEqual(await first.json())
  expect(await groupList()).toMatchObject([{ heldPlaces: 0, confirmedPlaces: 2 }])
  expect(await applicants(id)).toEqual([])
  expect(await (await call(placements, other)).json()).toMatchObject({ placements: [{ title: 'Food sorting', assignmentStatus: 'confirmed' }] })
  expect(await (await call('/api/v1/volunteer/updates', other)).json()).toMatchObject({ updates: [{ kind: 'confirmed', title: 'Food sorting' }] })
  expect(await (await call(placements, leader)).json()).toEqual({ placements: [] })
})

it('denies wrong-scope admission and revoked signup credentials while preserving holds', async () => {
  const id = await reserve(2)
  const otherGroup = await reserve(1, 'Library volunteers')
  const token = 'H'.repeat(43)
  const link = await openSignup(id, token)
  expect((await call(`${signup}/request`, other, { token })).status).toBe(200)
  const [applicant] = await applicants(id)
  expect((await call(`${groups}/${otherGroup}/admit`, owner, { ...scope, personId: 'p1', applicantId: applicant.id })).status).toBe(409)
  expect((await call(`${groups}/${id}/admit`, owner, { ...scope, locationId: 'other', personId: 'p1', applicantId: applicant.id })).status).toBe(404)
  const revoke = () => call(`${groups}/${id}/revoke-signup-link`, owner, { ...scope, linkId: link.id })
  expect((await revoke()).status).toBe(200)
  expect((await revoke()).status).toBe(200)
  expect((await call(`${signup}/preview`, other, { token })).status).toBe(404)
  expect((await call(`${signup}/request`, other, { token })).status).toBe(404)
  expect((await call(`${groups}/${id}/admit`, owner, { ...scope, personId: 'p1', applicantId: applicant.id })).status).toBe(409)
  expect(await applicants(id)).toEqual([])
  const replacement = 'I'.repeat(43)
  await openSignup(id, replacement)
  expect((await revoke()).status).toBe(200)
  expect((await call(`${signup}/request`, other, { token: replacement })).status).toBe(200)
  expect(await applicants(id)).toMatchObject([{ id: expect.not.stringContaining(applicant.id) }])
  expect(await groupList()).toMatchObject([{ heldPlaces: 2, confirmedPlaces: 0 }, { heldPlaces: 1, confirmedPlaces: 0 }])
})

it('admits exactly one of two eligible applicants to the final held place', async () => {
  const id = await reserve(1)
  const token = 'J'.repeat(43)
  await openSignup(id, token)
  expect((await call(`${signup}/request`, leader, { token })).status).toBe(200)
  expect((await call(`${signup}/request`, other, { token })).status).toBe(200)
  const pending = await applicants(id)
  const results = await Promise.all(pending.map((applicant, index) => call(`${groups}/${id}/admit`, owner,
    { ...scope, personId: `p${index + 1}`, applicantId: applicant.id })))
  expect(results.map(response => response.status).sort()).toEqual([201, 409])
  expect(await groupList()).toMatchObject([{ heldPlaces: 0, confirmedPlaces: 1 }])
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_portal_invitations WHERE assignment_id IS NOT NULL").first('n')).toBe(1)
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_group_signup_requests WHERE placement_id IS NOT NULL").first('n')).toBe(1)
})

it('records only a scoped leader release request and leaves the release to staff', async () => {
  const id = await reserve(2)
  expect((await call(`${groups}/${id}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
  const request = (actor: IssuedSession) => call(`${leaderPage}/${id}/release-request`, actor, {})
  expect((await request(other)).status).toBe(404)
  expect((await request(leader)).status).toBe(200)
  expect((await request(leader)).status).toBe(200)
  expect(await groupList()).toMatchObject([{ heldPlaces: 2, releaseRequested: true }])
  expect(await groupList(leader)).toMatchObject([{ heldPlaces: 2, releaseRequested: true }])
  expect((await call(`${groups}/${id}/release`, leader, scope)).status).toBe(404)
  expect((await call(`${groups}/${id}/leader`, owner, { ...scope, email: null })).status).toBe(200)
  expect((await request(leader)).status).toBe(404)
  expect(await groupList()).toMatchObject([{ heldPlaces: 2, releaseRequested: false }])
  expect((await call(`${groups}/${id}/release`, owner, scope)).status).toBe(200)
  expect(await groupList()).toMatchObject([{ heldPlaces: 0, releaseRequested: false }])
})

it('keeps each signup link deadline, rejects late requests, and preserves an earlier application', async () => {
  const policy = api + '/group-signup-policy'
  const cutoffAt = f.ctx.clock.now() + hour / 2
  const existing = await reserve(2, 'Existing group')
  const configured = await reserve(2, 'Configured group')
  const unsent = await reserve(1, 'Unsent group')
  const legacyToken = 'K'.repeat(43), policyToken = 'L'.repeat(43)
  const update = (minutes: number, version: number, key: string) => call(policy, owner, {
    cutoffMinutes: minutes, expectedVersion: version,
  }, key, 'PATCH')

  expect(await (await call(policy, owner)).json()).toEqual({ cutoffMinutes: 0, version: 0, canEdit: true })
  await openSignup(existing, legacyToken)
  expect(await (await update(30, 0, 'set-signup-cutoff')).json()).toEqual({ cutoffMinutes: 30, version: 1 })
  expect(await (await update(30, 0, 'set-signup-cutoff')).json()).toEqual({ cutoffMinutes: 30, version: 1 })
  expect((await update(31, 0, 'set-signup-cutoff')).status).toBe(409)
  await openSignup(configured, policyToken)
  expect(await (await call(`${signup}/preview`, leader, { token: policyToken })).json()).toMatchObject({ signupClosesAt: cutoffAt, status: 'open' })
  expect((await call(`${signup}/request`, leader, { token: policyToken })).status).toBe(200)
  const [applicant] = await applicants(configured)
  expect(await (await update(45, 1, 'revise-signup-cutoff')).json()).toEqual({ cutoffMinutes: 45, version: 2 })
  expect(await (await call(`${signup}/preview`, other, { token: policyToken })).json()).toMatchObject({ signupClosesAt: cutoffAt, status: 'open' })

  f.advance(hour / 2)
  expect(await (await call(`${signup}/preview`, other, { token: policyToken })).json()).toMatchObject({ signupClosesAt: cutoffAt, status: 'closed' })
  expect((await call(`${signup}/request`, other, { token: policyToken })).status).toBe(409)
  expect((await call(`${signup}/request`, other, { token: legacyToken })).status).toBe(200)
  expect(await (await call(`${signup}/request`, leader, { token: policyToken })).json()).toEqual({ status: 'requested' })
  expect((await call(`${groups}/${unsent}/signup-link`, owner, { ...scope, token: 'M'.repeat(43) })).status).toBe(409)
  expect((await call(`${groups}/${configured}/admit`, owner, { ...scope, personId: 'p1', applicantId: applicant.id })).status).toBe(201)
  expect(await (await call('/api/v1/volunteer/placements', leader)).json()).toMatchObject({ placements: [{ assignmentStatus: 'confirmed' }] })

  const audit = await f.execute('SELECT version,previous_cutoff_minutes AS previous,cutoff_minutes AS cutoff,actor_account_id AS actor FROM organization_group_signup_policy_events ORDER BY version').all()
  expect(audit.results).toEqual([{ version: 1, previous: 0, cutoff: 30, actor: 'a' }, { version: 2, previous: 30, cutoff: 45, actor: 'a' }])
  await expect(f.execute('UPDATE volunteer_group_signup_links SET cutoff_minutes=0 WHERE booking_id=?', configured).run()).rejects.toThrow('group_signup_cutoff_immutable')
})

it('keeps cutoff changes scoped to organization policy editors', async () => {
  const policy = api + '/group-signup-policy'
  const admin = await issueSession(f.ctx, { accountId: 'c', method: 'passkey' }, 'desktop')
  const outsider = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  const update = (actor: IssuedSession, cutoffMinutes = 60) => call(policy, actor, {
    cutoffMinutes, expectedVersion: 0,
  }, 'staff-policy-update-1', 'PATCH')
  expect((await call(policy, leader)).status).toBe(404)
  expect((await call(policy, outsider)).status).toBe(404)
  expect(await (await call(policy, admin)).json()).toMatchObject({ canEdit: false })
  expect((await update(admin)).status).toBe(403)
  expect((await update(owner, -1)).status).toBe(400)
  expect((await update(owner, 10081)).status).toBe(400)
  await f.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('admin-org-edit','mc-a','org-a','organization.update','organization')").run()
  expect((await update(admin)).status).toBe(200)
  expect(await (await call(policy, owner)).json()).toMatchObject({ cutoffMinutes: 60, version: 1 })
  expect(await (await call('/api/v1/organizations/org-b/group-signup-policy', outsider)).json()).toMatchObject({ cutoffMinutes: 0, version: 0 })
})

it('records both coordinator outcomes and returns only explicitly approved unused places once', async () => {
  const booking = await reserve(3)
  expect((await call(`${groups}/${booking}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
  expect((await call(`${groups}/${booking}/assign`, owner, { ...scope, personId: 'p1' })).status).toBe(201)
  const ask = (actor: IssuedSession, count: number, key: string) => call(`${leaderPage}/${booking}/release-request`, actor, { expectedHeldPlaces: count }, key)
  const requestKey = 'group-initial-release-request'
  expect((await ask(other, 2, requestKey)).status).toBe(404)
  expect((await ask(leader, 3, requestKey)).status).toBe(409)
  const requests = await Promise.all([ask(leader, 2, requestKey), ask(leader, 2, requestKey)])
  expect(requests.map(response => response.status)).toEqual([200, 200])
  const first = await requests[0].json() as { changeRequest: { id: string } }
  expect(await requests[1].json()).toEqual(first)
  expect(await groupList(leader)).toMatchObject([{ heldPlaces: 2, confirmedPlaces: 1, changeRequest: { outcome: 'pending', requestedPlaces: 2 } }])
  expect(await groupList(other)).toEqual([])
  const choose = (actor: IssuedSession, changeId: string, decision: string, key?: string) =>
    call(`${groups}/${booking}/release-decision`, actor, { ...scope, changeId, decision }, key)
  const crossTenant = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  expect((await choose(leader, first.changeRequest.id, 'approved')).status).toBe(404)
  expect((await choose(crossTenant, first.changeRequest.id, 'approved')).status).toBe(404)
  expect((await call(`${groups}/${booking}/release`, owner, scope)).status).toBe(409)
  expect((await choose(owner, first.changeRequest.id, 'declined')).status).toBe(200)
  expect((await choose(owner, first.changeRequest.id, 'approved')).status).toBe(409)
  expect(await (await ask(leader, 2, requestKey)).json()).toMatchObject({ changeRequest: { id: first.changeRequest.id, outcome: 'declined' } })
  expect(await groupList(leader)).toMatchObject([{ heldPlaces: 2, confirmedPlaces: 1, changeRequest: { outcome: 'declined' } }])
  const { changeRequest: second } = await (await ask(leader, 2, 'group-new-release-request')).json() as { changeRequest: { id: string } }
  expect(second.id).not.toBe(first.changeRequest.id)
  const approvals = await Promise.all([
    choose(owner, second.id, 'approved', 'group-approve-repeat-key'),
    choose(owner, second.id, 'approved', 'group-approve-repeat-key'),
  ])
  expect(approvals.map(response => response.status)).toEqual([200, 200])
  expect(await groupList(leader)).toMatchObject([{ heldPlaces: 0, confirmedPlaces: 1, changeRequest: { outcome: 'approved', requestedPlaces: 2 } }])
  const audit = await f.execute(`SELECT outcome,leader_account_id AS leader,coordinator_account_id AS coordinator
    FROM volunteer_group_booking_changes WHERE booking_id=? ORDER BY rowid`, booking).all()
  expect(audit.results).toEqual([{ outcome: 'declined', leader: 'b', coordinator: 'a' }, { outcome: 'approved', leader: 'b', coordinator: 'a' }])
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_group_booking_events WHERE booking_id=? AND kind='released'", booking).first('n')).toBe(1)
  await expect(f.execute("UPDATE volunteer_group_booking_changes SET outcome='declined' WHERE id=?", second.id).run()).rejects.toThrow('volunteer_group_change_immutable')
})

it('rejects a stale approval and retires the pending request when the leader is revoked', async () => {
  const booking = await reserve(2)
  expect((await call(`${groups}/${booking}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
  const path = `${leaderPage}/${booking}/release-request`
  const requested = await call(path, leader, { expectedHeldPlaces: 2 })
  expect(requested.status).toBe(200)
  const { changeRequest } = await requested.json() as { changeRequest: { id: string } }
  expect((await call(`${groups}/${booking}/assign`, owner, { ...scope, personId: 'p1' })).status).toBe(201)
  const approve = () => call(`${groups}/${booking}/release-decision`, owner, { ...scope, changeId: changeRequest.id, decision: 'approved' })
  expect((await approve()).status).toBe(409)
  expect(await groupList(leader)).toMatchObject([{ heldPlaces: 1, confirmedPlaces: 1, changeRequest: { outcome: 'pending' } }])
  expect((await call(`${groups}/${booking}/leader`, owner, { ...scope, email: 'c@example.test' })).status).toBe(200)
  expect((await call(path, leader, { expectedHeldPlaces: 1 })).status).toBe(404)
  expect(await groupList(leader)).toEqual([])
  expect(await groupList(other)).toMatchObject([{ heldPlaces: 1, changeRequest: null, releaseRequested: false }])
  expect((await approve()).status).toBe(409)
  expect(await f.execute('SELECT outcome FROM volunteer_group_booking_changes WHERE id=?', changeRequest.id).first('outcome')).toBe('declined')
  f.advance(3 * hour)
  expect(await groupList(other)).toEqual([])
})

it('adds only staff-approved places and preserves confirmed assignments and the release workflow', async () => {
  const id = await reserve(2)
  expect((await call(`${groups}/${id}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
  const initial = await call(`${groups}/${id}/assign`, owner, { ...scope, personId: 'p1' })
  expect(initial.status).toBe(201)
  const { assignmentId } = await initial.json() as { assignmentId: string }
  const readAssignment = () => f.execute('SELECT * FROM volunteer_assignments WHERE organization_id=? AND id=?', 'org-a', assignmentId).first()
  expect((await call(`${api}/volunteer-assignments/${assignmentId}/check-in`, owner, scope)).status).toBe(200)
  const readAttendance = () => f.execute('SELECT * FROM volunteer_attendance WHERE organization_id=? AND assignment_id=?', 'org-a', assignmentId).first()
  const attendance = await readAttendance()
  expect(attendance).not.toBeNull()
  const before = await readAssignment()
  const ask = (actor: IssuedSession, key: string, additionalPlaces = 2) =>
    call(`${leaderPage}/${id}/increase-request`, actor, { additionalPlaces }, key)
  expect((await ask(other, 'capacity-unauthorized')).status).toBe(404)
  for (const value of [0, -1, 1.5, 100_001]) expect((await ask(leader, 'capacity-invalid-value', value)).status).toBe(400)
  const pending = await ask(leader, 'first-capacity-request')
  expect(pending.status).toBe(200)
  const { changeRequest: first } = await pending.json() as { changeRequest: { id: string } }
  expect(await groupList(leader)).toMatchObject([{ reservedPlaces: 2, heldPlaces: 1, confirmedPlaces: 1, changeRequest: {
    kind: 'increase', outcome: 'pending', requestedPlaces: 2,
  } }])
  expect((await ask(leader, 'first-capacity-request', 3)).status).toBe(409)
  const decide = (actor: IssuedSession, changeId: string, decision: string, key?: string) =>
    call(`${groups}/${id}/increase-decision`, actor, { ...scope, changeId, decision }, key)
  expect((await decide(leader, first.id, 'approved')).status).toBe(404)
  const otherTenant = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  expect((await decide(otherTenant, first.id, 'approved')).status).toBe(404)
  expect((await call(`${groups}/${id}/release-decision`, owner, { ...scope, changeId: first.id, decision: 'approved' })).status).toBe(404)
  expect((await decide(owner, first.id, 'declined')).status).toBe(200)
  expect(await groupList(leader)).toMatchObject([{ reservedPlaces: 2, heldPlaces: 1, confirmedPlaces: 1, changeRequest: { outcome: 'declined' } }])
  const { changeRequest: second } = await (await ask(leader, 'second-capacity-request')).json() as { changeRequest: { id: string } }
  const approve = () => decide(owner, second.id, 'approved', 'capacity-approval-retry')
  const approvals = await Promise.all([approve(), approve()])
  expect(approvals.map(response => response.status)).toEqual([200, 200])
  for (const response of approvals) expect(await response.json()).toMatchObject({ addedPlaces: 2, releasedPlaces: null })
  expect(await readAssignment()).toEqual(before)
  expect(await readAttendance()).toEqual(attendance)
  expect(await groupList(leader)).toMatchObject([{ reservedPlaces: 4, heldPlaces: 3, confirmedPlaces: 1, changeRequest: { outcome: 'approved' } }])
  await expect(f.execute(`UPDATE volunteer_group_bookings SET reserved_places=reserved_places+2,held_places=held_places+2
    WHERE id=?`, id).run()).rejects.toThrow('volunteer_group_capacity_unavailable')

  const laterAssignment = await call(`${groups}/${id}/assign`, owner, { ...scope, personId: 'p2' })
  expect(laterAssignment.status).toBe(201)
  expect((await call(`${groups}/${id}/release`, owner, scope)).status).toBe(200)
  expect(await groupList()).toMatchObject([{ reservedPlaces: 4, heldPlaces: 0, confirmedPlaces: 2 }])
  expect(await readAssignment()).toEqual(before)
  expect(await readAttendance()).toEqual(attendance)
})

it('lets only one group take the last open place when two scoped approvals compete', async () => {
  const ids = [await reserve(5, 'North group'), await reserve(6, 'South group')]
  const requests: string[] = []
  for (const booking of ids) {
    expect((await call(`${groups}/${booking}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
    const request = await call(`${leaderPage}/${booking}/increase-request`, leader, { additionalPlaces: 1 })
    expect(request.status).toBe(200)
    requests.push((await request.json() as { changeRequest: { id: string } }).changeRequest.id)
  }
  const results = await Promise.all(ids.map((id, index) => call(`${groups}/${id}/increase-decision`, owner, {
    ...scope, changeId: requests[index], decision: 'approved',
  })))
  expect(results.map(response => response.status).sort()).toEqual([200, 409])
  expect(await f.execute('SELECT sum(held_places) AS n FROM volunteer_group_bookings').first('n')).toBe(12)
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_group_booking_changes WHERE outcome='approved'").first('n')).toBe(1)
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_group_booking_changes WHERE outcome='pending'").first('n')).toBe(1)
})

it('rejects a stale increase when role capacity shrinks even though the shift has room', async () => {
  const booking = await reserve(2)
  expect((await call(`${groups}/${booking}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
  const request = await call(`${leaderPage}/${booking}/increase-request`, leader, { additionalPlaces: 2 })
  expect(request.status).toBe(200)
  const { changeRequest } = await request.json() as { changeRequest: { id: string } }
  await f.execute("UPDATE volunteer_role_requirements SET capacity=3 WHERE occurrence_id='shift' AND role_id='pack'").run()
  const decide = (decision: string) => call(`${groups}/${booking}/increase-decision`, owner, { ...scope, changeId: changeRequest.id, decision })
  expect((await decide('approved')).status).toBe(409)
  expect(await groupList()).toMatchObject([{ reservedPlaces: 2, heldPlaces: 2, changeRequest: { outcome: 'pending' } }])
  expect((await decide('declined')).status).toBe(200)
  expect(await groupList()).toMatchObject([{ reservedPlaces: 2, heldPlaces: 2, changeRequest: { outcome: 'declined' } }])
})

async function moveDestination(id: string, capacity: number, programId = 'a1', locationId = 'ax') {
  const startsAt = f.ctx.clock.now() + 24 * hour
  await f.db.batch([
    f.execute("INSERT INTO volunteer_occurrences VALUES(?,'org-a',?,?,'Next food sorting',?,?,?,'published')", id, programId, locationId, startsAt, startsAt + hour, capacity),
    f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a',?,'load','Loader',?)", id, capacity),
  ])
  return new Date(startsAt).toISOString().slice(0, 10)
}
async function appointForMove(bookingId: string) {
  expect((await call(`${groups}/${bookingId}/leader`, owner, { ...scope, email: 'b@example.test' })).status).toBe(200)
}
const askForMove = (bookingId: string, actor: IssuedSession, preferredDate: string | null, preferredRole: string | null, key?: string) =>
  call(`${leaderPage}/${bookingId}/move-request`, actor, { preferredDate, preferredRole }, key)
const moveDecision = (bookingId: string, changeId: string, actor: IssuedSession, targetOccurrenceId: string | null, key?: string) =>
  call(`${groups}/${bookingId}/move-decision`, actor, { ...scope, changeId, decision: targetOccurrenceId ? 'approved' : 'declined',
    targetOccurrenceId, targetRoleId: targetOccurrenceId ? 'load' : null }, key)
async function requestedMove(booking: string, preferredDate: string | null, key?: string) {
  const response = await askForMove(booking, leader, preferredDate, 'Loader', key)
  expect(response.status).toBe(200)
  return (await response.json() as { moveRequest: { id: string } }).moveRequest.id
}

it('moves an empty group to a different date and role once, closing the old link and retaining approval history', async () => {
  const date = await moveDestination('target', 4)
  await moveDestination('other-program', 5, 'a2')
  const id = await reserve(2)
  await appointForMove(id)
  const token = 'Q'.repeat(43)
  await openSignup(id, token)
  expect((await askForMove(id, other, date, 'Loader')).status).toBe(404)
  const changeId = await requestedMove(id, date, 'group-move-fixed-request')
  expect(await requestedMove(id, date, 'group-move-fixed-request')).toBe(changeId)
  expect((await askForMove(id, leader, date, 'Guide', 'group-move-fixed-request')).status).toBe(409)
  expect((await call(`${groups}/${id}/release`, owner, scope)).status).toBe(409)
  expect(await groupList(leader)).toMatchObject([{ heldPlaces: 2, confirmedPlaces: 0, moveRequest: { outcome: 'pending' } }])
  const otherTenant = await issueSession(f.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  expect((await moveDecision(id, changeId, leader, 'target')).status).toBe(404)
  expect((await moveDecision(id, changeId, otherTenant, 'target')).status).toBe(404)
  expect((await moveDecision(id, changeId, owner, 'other-program')).status).toBe(404)
  const approve = () => moveDecision(id, changeId, owner, 'target', 'group-move-fixed-approval')
  await f.execute("UPDATE volunteer_occurrences SET starts_at=starts_at+?,ends_at=ends_at+? WHERE id='target'", 24 * hour, 24 * hour).run()
  expect((await approve()).status).toBe(409)
  await f.execute("UPDATE volunteer_occurrences SET starts_at=starts_at-?,ends_at=ends_at-? WHERE id='target'", 24 * hour, 24 * hour).run()

  const approvals = await Promise.all([approve(), approve()])
  expect(approvals.map(response => response.status)).toEqual([200, 200])
  const approved = await approvals[0].json() as { targetBookingId: string }
  expect(await approvals[1].json()).toEqual(approved)
  expect((await moveDecision(id, changeId, owner, null)).status).toBe(409)
  expect((await call(`${signup}/preview`, other, { token })).status).toBe(404)
  expect(await groupList(leader)).toMatchObject([
    { id: approved.targetBookingId, role: 'Loader', heldPlaces: 2 },
    { id, role: 'Packer', heldPlaces: 0, moveRequest: { outcome: 'approved', targetRole: 'Loader', targetTitle: 'Next food sorting' } },
  ])
  expect(await f.execute("SELECT sum(held_places) AS n FROM volunteer_group_bookings").first('n')).toBe(2)
})

it('allows one of two competing moves into a full target and rolls back the losing source hold', async () => {
  const date = await moveDestination('target', 2)
  const ids = [await reserve(2, 'North group'), await reserve(2, 'South group')]
  const changes: string[] = []
  for (const booking of ids) {
    await appointForMove(booking)
    changes.push(await requestedMove(booking, date))
  }
  const decisions = await Promise.all(ids.map((booking, index) => moveDecision(booking, changes[index], owner, 'target')))
  expect(decisions.map(response => response.status).sort()).toEqual([200, 409])
  expect(await f.execute("SELECT count(*) AS n FROM volunteer_group_moves WHERE outcome='pending'").first('n')).toBe(1)
  expect(await f.execute("SELECT sum(held_places) AS n FROM volunteer_group_bookings WHERE occurrence_id='shift'").first('n')).toBe(2)
  expect(await f.execute("SELECT sum(held_places) AS n FROM volunteer_group_bookings WHERE occurrence_id='target'").first('n')).toBe(2)
  const rejected = decisions.findIndex(response => response.status === 409)
  expect((await moveDecision(ids[rejected], changes[rejected], owner, null)).status).toBe(200)
  expect(await f.execute("SELECT outcome FROM volunteer_group_moves WHERE id=?", changes[rejected]).first('outcome')).toBe('declined')

})

it('requires explicit cancellation and fresh reconfirmation, and preserves the original assignment', async () => {
  const date = await moveDestination('target', 3)
  const id = await reserve(2)
  await appointForMove(id)
  const assign = await call(`${groups}/${id}/assign`, owner, { ...scope, personId: 'p1' })
  expect(assign.status).toBe(201)
  const { assignmentId } = await assign.json() as { assignmentId: string }
  const change = await requestedMove(id, date)
  const approve = () => moveDecision(id, change, owner, 'target')
  expect((await approve()).status).toBe(409)
  expect(await f.execute("SELECT status FROM volunteer_assignments WHERE id=?", assignmentId).first('status')).toBe('confirmed')
  expect((await call(`${api}/volunteer-assignments/${assignmentId}/cancel`, owner, { ...scope, reason: 'Group is changing shifts' })).status).toBe(200)
  const approval = await approve()
  expect(approval.status).toBe(200)
  const { targetBookingId } = await approval.json() as { targetBookingId: string }
  expect(await f.execute("SELECT occurrence_id,status FROM volunteer_assignments WHERE id=?", assignmentId).first())
    .toEqual({ occurrence_id: 'shift', status: 'canceled' })
  const targetAssign = () => call(`${api}/volunteer-groups/target/${targetBookingId}/assign`, owner, { ...scope, personId: 'p1' })
  expect((await targetAssign()).status).toBe(409)
  await f.execute("INSERT INTO volunteer_readiness VALUES('org-a','target','load','p1','ready','a',?)", f.ctx.clock.now()).run()
  expect((await targetAssign()).status).toBe(201)
  const history = await f.execute("SELECT occurrence_id,status FROM volunteer_assignments WHERE person_id='p1' ORDER BY occurrence_id").all()
  expect(history.results).toEqual([{ occurrence_id: 'shift', status: 'canceled' }, { occurrence_id: 'target', status: 'confirmed' }])
})

it('leaves attended assignments in place and retires stale requests when the leader loses access', async () => {
  const date = await moveDestination('target', 2)
  const id = await reserve(1)
  await appointForMove(id)
  const assigned = await call(`${groups}/${id}/assign`, owner, { ...scope, personId: 'p1' })
  expect(assigned.status).toBe(201)
  const { assignmentId } = await assigned.json() as { assignmentId: string }
  expect((await call(`${api}/volunteer-assignments/${assignmentId}/check-in`, owner, scope)).status).toBe(200)
  const change = await requestedMove(id, date)
  expect((await call(`${api}/volunteer-assignments/${assignmentId}/cancel`, owner, { ...scope, reason: 'Move requested' })).status).toBe(409)
  expect((await moveDecision(id, change, owner, 'target')).status).toBe(409)
  expect((await call(`${groups}/${id}/leader`, owner, { ...scope, email: null })).status).toBe(200)
  expect((await askForMove(id, leader, date, 'Loader')).status).toBe(404)
  expect((await moveDecision(id, change, owner, 'target')).status).toBe(409)
  expect(await f.execute("SELECT status FROM volunteer_assignments WHERE id=?", assignmentId).first('status')).toBe('confirmed')
  expect(await f.execute("SELECT checked_in_at FROM volunteer_attendance WHERE assignment_id=?", assignmentId).first('checked_in_at')).toBeTypeOf('number')
})
