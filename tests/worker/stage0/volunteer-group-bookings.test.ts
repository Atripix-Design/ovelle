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

function call(path: string, actor: IssuedSession, body?: object, key = `group-bookings-${++nextKey}`) {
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
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers,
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
