import { expect, it } from 'vitest'
import { handleOrganizationRequest } from '../../../src/cloudflare/stage0/access/routes'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { databaseFixture } from './database'

const base = '/api/v1/organizations/org-a'
const scope = { programId: 'a1', locationId: 'ax' }
const date = (iso: string) => Date.parse(iso + 'Z')
const seriesPayload = {
  ...scope, title: 'Pantry packing', capacity: 6, count: 3,
  startsAt: date('2027-03-07T14:00'), endsAt: date('2027-03-07T15:00'),
}
type Receipt = { id: string; seriesId: string; affected: number }
type Occurrence = { id: string; seriesId: string; title: string; startsAt: number; endsAt: number; capacity: number; status: string }

async function setup() {
  const fixture = await databaseFixture()
  fixture.ctx.clock.now = () => date('2027-03-01T12:00')
  await fixture.execute("UPDATE organizations SET time_zone='America/New_York' WHERE id='org-a'").run()
  await fixture.execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('series-read','md-a','org-a','program.read','organization')").run()
  let token = (await issueSession(fixture.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')).token
  const grant = () => fixture.execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','schedule.manage','a1','ax')").run()
  const send = (path: string, method: string, input?: object, key = 'recurring-series-0001', transport: 'desktop' | 'browser' = 'desktop') =>
    handleOrganizationRequest(fixture.ctx, new Request(fixture.ctx.config.origin + base + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(input && { 'Content-Type': 'application/json', 'Idempotency-Key': key }) },
      ...(input && { body: JSON.stringify(input) }),
    }), transport)
  const schedule = async () => {
    const query = new URLSearchParams({ ...scope, from: String(date('2027-03-01T00:00')), until: String(date('2027-04-01T00:00')) })
    const response = await send('/volunteer-schedule?' + query, 'GET')
    expect(response.status).toBe(200)
    return (await response.json() as { occurrences: Occurrence[] }).occurrences
  }
  const advanceAndSignIn = async (iso: string) => {
    fixture.ctx.clock.now = () => date(iso)
    token = (await issueSession(fixture.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')).token
  }
  return { ...fixture, grant, send, schedule, advanceAndSignIn }
}

it('creates three linked 9 a.m. shifts across spring DST, with scoped and idempotent writes', async () => {
  const { grant, send, schedule, execute } = await setup()
  expect((await send('/volunteer-series', 'POST', seriesPayload)).status).toBe(404)
  await grant()
  expect((await send('/volunteer-series', 'POST', seriesPayload, undefined, 'browser')).status).toBe(404)
  expect((await send('/volunteer-series', 'POST', { ...seriesPayload, locationId: 'ay' })).status).toBe(404)
  const responses = await Promise.all([
    send('/volunteer-series', 'POST', seriesPayload),
    send('/volunteer-series', 'POST', seriesPayload),
  ])
  expect(responses.map(response => response.status)).toEqual([201, 201])
  const [first, retry] = await Promise.all(responses.map(response => response.json())) as Receipt[]
  expect(retry).toEqual(first)
  const occurrences = await schedule()
  expect(first).toEqual({ id: occurrences[0].id, seriesId: occurrences[0].seriesId, affected: 3 })
  expect(occurrences.map(({ seriesId, status, startsAt, endsAt, capacity }) => [seriesId, status, startsAt, endsAt, capacity])).toEqual([
    [first.seriesId, 'draft', date('2027-03-07T14:00'), date('2027-03-07T15:00'), 6],
    [first.seriesId, 'draft', date('2027-03-14T13:00'), date('2027-03-14T14:00'), 6],
    [first.seriesId, 'draft', date('2027-03-21T13:00'), date('2027-03-21T14:00'), 6],
  ])
  expect(new Set(occurrences.map(row => row.id)).size).toBe(3)
  expect(await execute('SELECT count(*) AS count FROM volunteer_shift_series_receipts').first('count')).toBe(1)
  expect((await send('/volunteer-series', 'POST', { ...seriesPayload, count: 4 })).status).toBe(409)
  const skippedHour = { ...seriesPayload, startsAt: date('2027-03-07T07:30'), endsAt: date('2027-03-07T09:00') }
  expect((await send('/volunteer-series', 'POST', skippedHour, 'recurring-series-gap')).status).toBe(400)
  expect((await schedule()).length).toBe(3)
  await execute("UPDATE organization_memberships SET state='revoked',version=version+1 WHERE id='md-a'").run()
  expect((await send('/volunteer-series', 'POST', seriesPayload)).status).toBe(404)
})

it('edits a single occurrence and moves later drafts without changing completed or committed shifts', async () => {
  const f = await setup()
  await f.grant()
  const created = await f.send('/volunteer-series', 'POST', seriesPayload)
  expect(created.status).toBe(201)
  const receipt = await created.json() as Receipt
  const [past, second, third] = await f.schedule()
  const single = await f.send('/volunteer-occurrences/' + second.id, 'PATCH', {
    ...scope, title: 'Special packing shift', capacity: second.capacity, startsAt: date('2027-03-14T13:30'), endsAt: date('2027-03-14T14:30'),
    expectedTitle: second.title, expectedStartsAt: second.startsAt, expectedEndsAt: second.endsAt, expectedCapacity: second.capacity,
  }, 'recurring-single-edit')
  expect(single.status).toBe(200)
  const afterSingle = await f.schedule()
  expect(afterSingle).toEqual([past, { ...second, title: 'Special packing shift', startsAt: date('2027-03-14T13:30'), endsAt: date('2027-03-14T14:30') }, third])
  await f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a',?,'lead','Lead',6)", past.id).run()
  expect((await f.send('/volunteer-occurrences/' + past.id + '/publish', 'POST', scope, 'recurring-publish-past')).status).toBe(200)
  await f.execute("INSERT INTO volunteer_people VALUES('person','org-a','Volunteer',1)").run()
  await f.execute("INSERT INTO volunteer_readiness VALUES('org-a',?,'lead','person','ready','a',1)", past.id).run()
  await f.execute("INSERT INTO volunteer_assignments VALUES('old-assignment','org-a',?,'person','lead','confirmed',1)", past.id).run()
  await f.execute("INSERT INTO volunteer_attendance VALUES('org-a','old-assignment',?,?)", past.startsAt, past.endsAt).run()
  await f.advanceAndSignIn('2027-03-08T12:00')

  const path = '/volunteer-series/' + receipt.seriesId + '/reschedule'
  const move = {
    ...scope, occurrenceId: second.id, startsAt: date('2027-03-14T14:00'), endsAt: date('2027-03-14T15:00'),
    expectedStartsAt: afterSingle[1].startsAt, expectedEndsAt: afterSingle[1].endsAt,
  }
  const moved = await f.send(path, 'POST', move, 'recurring-future-edit')
  expect(moved.status).toBe(200)
  expect(await moved.json()).toEqual({ ...receipt, id: second.id, affected: 2 })
  expect(await (await f.send(path, 'POST', move, 'recurring-future-edit')).json()).toEqual({ ...receipt, id: second.id, affected: 2 })
  const afterMove = await f.schedule()
  expect(afterMove).toEqual([
    { ...past, status: 'published', assigned: 1, canMove: 0 },
    { ...afterSingle[1], startsAt: move.startsAt, endsAt: move.endsAt },
    { ...third, startsAt: date('2027-03-21T13:30'), endsAt: date('2027-03-21T14:30') },
  ])
  expect(await f.execute("SELECT checked_in_at AS start,checked_out_at AS end FROM volunteer_attendance WHERE assignment_id='old-assignment'").first())
    .toEqual({ start: past.startsAt, end: past.endsAt })
  expect((await f.send(path, 'POST', move, 'recurring-stale-edit')).status).toBe(409)

  await f.execute("INSERT INTO volunteer_role_requirements VALUES('org-a',?,'lead','Lead',6)", third.id).run()
  expect((await f.send('/volunteer-occurrences/' + third.id + '/publish', 'POST', scope, 'recurring-publish-third')).status).toBe(200)
  const committed = await f.schedule()
  const nextMove = { ...move, expectedStartsAt: move.startsAt, expectedEndsAt: move.endsAt, startsAt: date('2027-03-14T15:00'), endsAt: date('2027-03-14T16:00') }
  expect((await f.send(path, 'POST', nextMove, 'recurring-blocked-edit')).status).toBe(409)
  expect(await f.schedule()).toEqual(committed)
})
