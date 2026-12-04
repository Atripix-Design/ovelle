import { expect, it, vi } from 'vitest'
import type { SendEmail } from '@cloudflare/workers-types'
import productionWorker from '../../../src/cloudflare/worker-production'
import { issueSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { databaseFixture } from './database'

const origin = 'https://ovelle.org'
const hour = 3_600_000

it('answers through the hosted desktop boundary and reserves at most one provider attempt for a request', async () => {
  const { db, ctx, execute } = await databaseFixture()
  ctx.clock.now = Date.now
  const coordinator = await issueSession(ctx, { accountId: 'd', method: 'passkey' }, 'desktop')
  const outsider = await issueSession(ctx, { accountId: 'b', method: 'passkey' }, 'desktop')
  const start = Date.now() - 2 * hour
  await db.batch([
    execute("INSERT INTO membership_grants(id,membership_id,organization_id,action,scope_kind) VALUES('report-read','md-a','org-a','program.read','organization')"),
    execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','attendance.manage','a1','ax')"),
    execute("INSERT INTO volunteer_occurrences VALUES('shift','org-a','a1','ax','Private program fixture',?,?,2,'published')", start, start + hour),
    execute("INSERT INTO volunteer_role_requirements VALUES('org-a','shift','helper','Private role fixture',2)"),
  ])
  for (const id of ['open', 'pending']) {
    await db.batch([
      execute("INSERT INTO volunteer_people VALUES(?,'org-a','Private name fixture',1)", id),
      execute("INSERT INTO volunteer_readiness VALUES('org-a','shift','helper',?,'ready','a',1)", id),
      execute("INSERT INTO volunteer_assignments VALUES(?,'org-a','shift',?,'helper','confirmed',1)", id, id),
      execute("INSERT INTO volunteer_attendance VALUES('org-a',?,?,?)", id, start, id === 'open' ? null : start + hour),
    ])
  }
  await execute("INSERT INTO volunteer_hours_submissions VALUES('hours','org-a','pending',?,?,0,'pending')", start, start + hour).run()
  const model = vi.fn(async (_model: string, _input: { messages: { role: string; content: string }[] }): Promise<unknown> =>
    ({ response: { priority: 'awaitingReview' } }))
  const rate = vi.fn(async () => ({ success: true }))
  const env = {
    APP_ENV: 'production', DB: db, AUTH_EMAIL: { send: async () => ({ messageId: 'fixture' }) } as unknown as SendEmail,
    AUTH_ORIGIN: origin, AUTH_RP_ID: 'ovelle.org', AUTH_EMAIL_FROM: 'accounts@mail.ovelle.org',
    TURNSTILE_SITE_KEY: 'fixture-site', TURNSTILE_SECRET_KEY: 'fixture-secret',
    AUTH_ADMISSION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).fill(29))).replaceAll('=', ''),
    ASSETS: { fetch: async () => new Response('asset') }, STORAGE: {}, R2_ACCOUNT_ID: 'fixture', R2_BUCKET_NAME: 'fixture',
    PARTICIPATION_ASSISTANT_AI_ENABLED: 'true', PARTICIPATION_ASSISTANT_AI_ORGANIZATIONS: 'org-a', REPORT_AI_ENABLED: 'true',
    REPORT_AI: { run: model }, REPORT_AI_RATE_LIMIT: { limit: rate },
  }
  function send(question: string, key = 'assistant-primary-turn', options: {
    token?: string; programId?: string; browser?: boolean; extra?: object; enabled?: string; organizations?: string; method?: string
  } = {}) {
    const path = `/api/v1${options.browser ? '' : '/native'}/organizations/org-a/volunteer-participation-report/assistant`
    const request = new Request(origin + path, {
      method: options.method ?? 'POST',
      headers: { 'CF-Connecting-IP': '192.0.2.9', Authorization: 'Bearer ' + (options.token ?? coordinator.token),
        'Content-Type': 'application/json', 'Idempotency-Key': key },
      ...(options.method === 'GET' ? {} : {
        body: JSON.stringify({ question, from: start, until: start + 2 * hour, programId: options.programId ?? 'a1',
          locationId: 'ax', ...options.extra }),
      }),
    })
    Object.defineProperty(request, 'cf', { value: { colo: 'TST' } })
    return productionWorker.fetch(request as Parameters<typeof productionWorker.fetch>[0],
      { ...env, PARTICIPATION_ASSISTANT_AI_ENABLED: options.enabled ?? 'true',
        PARTICIPATION_ASSISTANT_AI_ORGANIZATIONS: options.organizations ?? 'org-a' })
  }
  const count = () => execute('SELECT count(*) AS total FROM participation_assistant_turns').first('total')
  const rules = { kind: 'follow-up', source: 'rules', priority: 'openCheckouts' }
  const managed = { kind: 'follow-up', source: 'ai', priority: 'awaitingReview' }
  const canary = await execute('SELECT checked_out_at AS time FROM volunteer_attendance WHERE assignment_id=?', 'pending').first('time')
  expect((await send('prioritize')).status).toBe(404)
  await execute("INSERT INTO volunteer_grants VALUES('md-a','org-a','hours.review','a1','ax')").run()
  expect((await send('prioritize', undefined, { programId: 'a2' })).status).toBe(404)
  expect((await send('prioritize', undefined, { token: outsider.token })).status).toBe(404)
  expect((await send('prioritize', undefined, { browser: true })).status).toBe(404)
  expect((await send('prioritize', undefined, { method: 'GET' })).status).toBe(405)
  expect((await send('approve hours')).status).toBe(400)
  expect((await send('prioritize', 'short')).status).toBe(400)
  expect((await send('prioritize', undefined, { extra: { prompt: 'Private prompt' } })).status).toBe(400)
  expect(rate).not.toHaveBeenCalled()
  expect(model).not.toHaveBeenCalled()
  expect(await count()).toBe(0)

  const answer = await send('attendance')
  expect(answer.headers.get('Cache-Control')).toBe('no-store')
  expect(await answer.json()).toEqual({ kind: 'attendance', shifts: 1, confirmed: 2, attended: 2, approvedMinutes: 0 })
  expect(await (await send('follow-up')).json()).toEqual(rules)
  expect(await (await send('prioritize', undefined, { enabled: 'false' })).json()).toEqual(rules)
  expect(await (await send('prioritize', undefined, { organizations: 'org-b' })).json()).toEqual(rules)
  rate.mockResolvedValueOnce({ success: false })
  expect(await (await send('prioritize', 'assistant-rate-denied')).json()).toEqual(rules)
  expect(model).not.toHaveBeenCalled()
  expect(await count()).toBe(0)

  // The retry uses the same request identity after a provider failure and
  // returns rules without drawing down the monthly allowance again.
  model.mockRejectedValueOnce(new Error('Synthetic provider outage'))
  expect(await (await send('prioritize')).json()).toEqual(rules)
  expect(await (await send('prioritize')).json()).toEqual(rules)
  expect(model).toHaveBeenCalledTimes(1)
  expect(await count()).toBe(1)

  // Older provider responses can be strings. An unsolicited zero-count choice
  // is still rejected if the model does not comply with the requested schema.
  model.mockResolvedValueOnce({ response: '{"priority":"awaitingReview"}' })
  const duplicate = await Promise.all([
    send('prioritize', 'assistant-same-turn'), send('prioritize', 'assistant-same-turn'),
  ])
  expect(await Promise.all(duplicate.map(response => response.json()))).toEqual(expect.arrayContaining([managed, rules]))
  expect(model).toHaveBeenCalledTimes(2)
  expect(await count()).toBe(2)
  expect(model.mock.calls[1][1].messages.filter(message => message.role === 'user')).toEqual([
    { role: 'user', content: '{"openCheckouts":1,"awaitingReview":1,"noShows":0}' },
  ])
  const [selectedModel, input] = model.mock.calls[1]
  expect(selectedModel).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  expect(input).toMatchObject({
    max_tokens: 40,
    temperature: 0,
    response_format: {
      type: 'json_schema',
      json_schema: {
        type: 'object', required: ['priority'], additionalProperties: false,
        properties: { priority: { type: 'string', enum: ['openCheckouts', 'awaitingReview'] } },
      },
    },
  })
  model.mockResolvedValueOnce({ response: { priority: 'noShows' } })
  expect(await (await send('prioritize', 'assistant-unsupported-priority')).json()).toEqual(rules)
  expect(model).toHaveBeenCalledTimes(3)
  expect(await count()).toBe(3)

  const month = new Date().toISOString().slice(0, 7)
  await execute(`WITH RECURSIVE seed(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seed WHERE n<1996)
    INSERT INTO participation_assistant_turns(organization_id,account_id,month_utc,request_key)
    SELECT 'org-a','d',?,'seed-turn-'||n FROM seed`, month).run()
  const finalSlot = await Promise.all(['a', 'b', 'c'].map(suffix => send('prioritize', 'assistant-final-turn-' + suffix)))
  const answers = await Promise.all(finalSlot.map(response => response.json()))
  expect(answers.filter(value => (value as { source: string }).source === 'ai')).toEqual([managed])
  expect(model).toHaveBeenCalledTimes(4)
  expect(await count()).toBe(2000)
  expect(await (await send('prioritize', 'assistant-over-budget')).json()).toEqual(rules)
  expect(model).toHaveBeenCalledTimes(4)
  expect(await execute('SELECT checked_out_at AS time FROM volunteer_attendance WHERE assignment_id=?', 'pending').first('time')).toBe(canary)
  expect(await execute('SELECT count(*) AS total FROM volunteer_hours_decisions').first('total')).toBe(0)
  await execute("UPDATE organization_memberships SET state='revoked',version=version+1 WHERE id='md-a'").run()
  expect((await send('attendance')).status).toBe(404)
})
