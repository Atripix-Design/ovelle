import { expect, it, vi } from 'vitest'
import { handleOrganizationRequest } from '../../../src/cloudflare/stage0/access/routes'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { databaseFixture } from './database'
import { reportExplanationRuntime } from '../../../src/cloudflare/stage0/volunteer/report-explanation-runtime'

it('reports exact totals across a local DST day with live coordinator scope and the current hours decision', async () => {
  const fixture = await databaseFixture()
  const coordinator = await issueSession(fixture.ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  const owner = await issueSession(fixture.ctx, { accountId: 'a', method: 'passkey' }, 'desktop')
  const outside = await issueSession(fixture.ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  // This New York local day contains 23 hours. Include the lower bound exactly
  // and exclude the next midnight even though the wall clock crossed DST.
  const start = Date.parse('2026-03-08T05:00:00Z')
  const until = Date.parse('2026-03-09T04:00:00Z')
  const hour = 3_600_000
  fixture.advance(Math.max(0, until + hour - fixture.ctx.clock.now()))
  const { execute } = fixture
  await execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('report-read','md-a','org-a','program.read','organization')").run()
  await execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','attendance.manage','a1','ax')").run()

  for (const [id, program, begins, state] of [
    ['mixed', 'a1', start, 'published'],
    ['ready', 'a1', start + 2 * hour, 'published'],
    ['excluded', 'a1', until, 'published'],
    ['draft', 'a1', start + 4 * hour, 'draft'],
    ['other-program', 'a2', start + 6 * hour, 'published'],
  ] as const) {
    await execute("INSERT INTO volunteer_occurrences VALUES(?,'org-a',?,'ax',?,?,?,6,?)", id, program, id, begins, begins + hour, state).run()
    if (state === 'published') await execute("INSERT INTO volunteer_role_requirements VALUES('org-a',?,'role','Helper',6)", id).run()
  }

  for (const [id, shift, startTime, outcome] of [
    ['approved', 'mixed', start, 'attended'],
    ['pending', 'mixed', start, 'attended'],
    ['open', 'mixed', start, 'open'],
    ['no-show', 'mixed', start, 'no-show'],
    ['expected', 'mixed', start, 'expected'],
    ['clean', 'ready', start + 2 * hour, 'attended'],
    ['later', 'excluded', until, 'attended'],
  ] as const) {
    await execute("INSERT INTO volunteer_people VALUES(?,'org-a',?,1)", id, id).run()
    await execute("INSERT INTO volunteer_readiness VALUES('org-a',?,'role',?,'ready','a',1)", shift, id).run()
    await execute("INSERT INTO volunteer_assignments VALUES(?,'org-a',?,?,'role','confirmed',1)", id, shift, id).run()
    if (outcome === 'attended' || outcome === 'open') {
      await execute("INSERT INTO volunteer_attendance VALUES('org-a',?,?,?)", id, startTime, outcome === 'open' ? null : startTime + hour).run()
    }
  }
  await execute("INSERT INTO volunteer_presence_events VALUES('presence','org-a','no-show','no_show','Confirmed with coordinator','a',?,'report-fixture',?)",
    owner.principal.sessionId, start + hour).run()

  for (const [id, from, status] of [
    ['approved', start, 'approved'], ['pending', start, 'pending'], ['clean', start + 2 * hour, 'approved'], ['later', until, 'approved'],
  ] as const) {
    await execute("INSERT INTO volunteer_hours_submissions VALUES(?,'org-a',?,?,?,0,?)", id, id, from, from + hour, status).run()
    if (status === 'approved') {
      await execute("INSERT INTO volunteer_hours_decisions VALUES(?,'org-a',?,'a','approve',60,NULL,?)", id, id, from + hour).run()
    }
  }
  await execute("INSERT INTO volunteer_hours_decisions VALUES('adjusted','org-a','approved','a','adjust',35,'Attendance corrected',?)", start + hour).run()

  function send(token: string, programId = 'a1', filter = 'all', from = start, through = until, transport: 'desktop' | 'browser' = 'desktop') {
    const query = new URLSearchParams({ programId, locationId: 'ax', from: String(from), until: String(through), filter })
    const request = new Request(fixture.ctx.config.origin + '/api/v1/organizations/org-a/volunteer-participation-report?' + query, {
      headers: { Authorization: 'Bearer ' + token },
    })
    return handleOrganizationRequest(fixture.ctx, request, transport)
  }

  expect((await send(coordinator.token)).status).toBe(404)
  await execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','hours.review','a1','ax')").run()
  expect((await send(outside.token)).status).toBe(404)
  expect((await send(coordinator.token, 'a2')).status).toBe(404)
  expect((await send(owner.token, 'a1', 'all', start, until, 'browser')).status).toBe(404)
  expect((await send(owner.token, 'a1', 'all', start, start - 1)).status).toBe(400)

  const response = await send(coordinator.token)
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const body = await response.json() as { totals: object; matchingShifts: number; shifts: object[] }
  expect(body).toEqual({
    totals: { shifts: 2, confirmed: 6, attended: 4, noShows: 1, openCheckouts: 1, awaitingReview: 1, approvedMinutes: 95 },
    matchingShifts: 2,
    shifts: [
      { id: 'ready', title: 'ready', startsAt: start + 2 * hour, confirmed: 1, attended: 1, noShows: 0, openCheckouts: 0, awaitingReview: 0, approvedMinutes: 60 },
      { id: 'mixed', title: 'mixed', startsAt: start, confirmed: 5, attended: 3, noShows: 1, openCheckouts: 1, awaitingReview: 1, approvedMinutes: 35 },
    ],
  })
  expect(await (await send(coordinator.token, 'a1', 'attention')).json()).toEqual({
    totals: body.totals, matchingShifts: 1, shifts: [body.shifts[1]],
  })
  expect(await (await send(owner.token, 'a1', 'all', start - hour, start)).json()).toEqual({
    totals: { shifts: 0, confirmed: 0, attended: 0, noShows: 0, openCheckouts: 0, awaitingReview: 0, approvedMinutes: 0 },
    matchingShifts: 0,
    shifts: [],
  })
  const additionalShifts = Array.from({ length: 51 }, (_, index) =>
    execute("INSERT INTO volunteer_occurrences VALUES(?,'org-a','a1','ax','Extra shift',?,?,0,'published')", 'extra-' + index, start + index + 1, start + index + hour))
  await fixture.db.batch(additionalShifts)
  const bounded = await (await send(coordinator.token)).json() as typeof body
  expect(bounded.totals).toMatchObject({ shifts: 53, confirmed: 6, approvedMinutes: 95 })
  expect(bounded.matchingShifts).toBe(53)
  expect(bounded.shifts).toHaveLength(50)
  const explanationUrl = fixture.ctx.config.origin + '/api/v1/organizations/org-a/volunteer-participation-report/explain'
  const input = { programId: 'a1', locationId: 'ax', from: start, until }
  const ai = vi.fn(async (_model: string, _payload: { messages: { role: string; content: string }[] }): Promise<unknown> =>
    ({ response: { priority: 'awaitingReview' } }))
  const rate = vi.fn(async () => ({ success: true }))
  const bindings = { APP_ENV: 'development', REPORT_AI_ENABLED: 'true', REPORT_AI: { run: ai }, REPORT_AI_RATE_LIMIT: { limit: rate } }
  const provider = reportExplanationRuntime(bindings, 'development')
  expect(provider).toBeDefined()
  function explain(body: object = input, selected = provider, token = coordinator.token) {
    return handleOrganizationRequest(fixture.ctx, new Request(explanationUrl, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), 'desktop', selected)
  }
  const disabled = reportExplanationRuntime({ ...bindings, REPORT_AI_ENABLED: 'false' }, 'development')
  expect(disabled).toBeUndefined()
  expect(reportExplanationRuntime(bindings, 'production')).toBeUndefined()
  expect(reportExplanationRuntime({ ...bindings, REPORT_AI_RATE_LIMIT: null }, 'development')).toBeUndefined()
  const offline = await handleOrganizationRequest(fixture.ctx, new Request(explanationUrl, {
    method: 'POST', headers: { Authorization: 'Bearer ' + coordinator.token, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }), 'desktop')
  expect(await offline.json()).toEqual({ source: 'rules', priority: 'openCheckouts' })
  expect(ai).not.toHaveBeenCalled()
  expect((await explain({ ...input, name: 'Example Volunteer', contactEmail: 'example@example.test', shiftId: 'private' })).status).toBe(400)
  expect((await explain(input, provider, outside.token)).status).toBe(404)
  expect(rate).not.toHaveBeenCalled()
  expect(ai).not.toHaveBeenCalled()

  expect(await (await explain()).json()).toEqual({ source: 'ai', priority: 'awaitingReview' })
  expect(ai).toHaveBeenCalledTimes(1)
  expect(ai.mock.calls[0][0]).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  expect(ai.mock.calls[0][1].messages.filter(message => message.role === 'user')).toEqual([
    { role: 'user', content: '{"openCheckouts":1,"awaitingReview":1,"noShows":1}' },
  ])
  ai.mockResolvedValueOnce({ response: { priority: 'awaitingReview', extra: 'untrusted provider copy' } })
  expect(await (await explain()).json()).toEqual({ source: 'rules', priority: 'openCheckouts' })
  ai.mockResolvedValueOnce({ response: 'invalid json' })
  expect(await (await explain()).json()).toEqual({ source: 'rules', priority: 'openCheckouts' })
  rate.mockResolvedValueOnce({ success: false })
  expect(await (await explain()).json()).toEqual({ source: 'rules', priority: 'openCheckouts' })
  expect(ai).toHaveBeenCalledTimes(3)
  expect((await (await send(coordinator.token)).json() as typeof body).totals).toEqual(bounded.totals)

  await execute("UPDATE organization_memberships SET state='revoked',version=version+1 WHERE id='md-a'").run()
  expect((await send(coordinator.token)).status).toBe(404)
})
