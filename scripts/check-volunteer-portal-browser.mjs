import assert from 'node:assert/strict'
import { createBrowserHarness } from './stage0-browser-harness.mjs'

const harness = await createBrowserHarness('chromium', { worker: 'tests/worker/stage0/volunteer-portal-browser-worker.ts' })
const { origin, db, controlRequest, newContext } = harness
const scoped = { programId: 'outreach', locationId: 'pantry' }
const now = Date.now()
const execute = (sql, ...values) => db.prepare(sql).bind(...values)
try {
  await db.batch([
    execute("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('owner','staff@example.test','Coordinator',?,?)", now, now),
    execute("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('participant','volunteer@example.test','Volunteer',?,?)", now, now),
    execute("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('food-bank','Community Food Bank','owner','owner',?)", now),
    execute("INSERT INTO programs(id,organization_id,name) VALUES('outreach','food-bank','Outreach')"),
    execute("INSERT INTO locations(id,organization_id,name) VALUES('pantry','food-bank','Pantry')"),
    execute("INSERT INTO volunteer_people VALUES('person','food-bank','Volunteer',?)", now),
    execute("INSERT INTO volunteer_occurrences VALUES('shift','food-bank','outreach','pantry','Food sorting',?,?,1,'published')", now + 15 * 60_000, now + 3_600_000),
    execute("INSERT INTO volunteer_role_requirements VALUES('food-bank','shift','sorting','Sorter',1)"),
    execute("INSERT INTO volunteer_readiness VALUES('food-bank','shift','sorting','person','ready','owner',?)", now),
  ])
  const { secret } = await (await controlRequest('staff')).json()
  const staff = async (route, data) => controlRequest('native', { route, secret, data })
  const invitation = await staff('volunteer-invitations', {
    ...scoped, occurrenceId: 'shift', personId: 'person', roleId: 'sorting', email: 'volunteer@example.test',
  })
  assert.equal(invitation.status, 201)
  const { hash } = new URL((await invitation.json()).url)
  const bootstrap = await controlRequest('volunteer')
  assert.equal(bootstrap.status, 204)
  const cookie = /^__Host-ovelle_session=([^;]+)/.exec(bootstrap.headers.get('Set-Cookie'))
  assert.ok(cookie)
  const app = new URL('../apps/web/dist/', import.meta.url)
  async function pageAt(viewport) {
    const context = await newContext()
    await context.addCookies([{
      name: '__Host-ovelle_session', value: cookie[1], url: origin, httpOnly: true, secure: true, sameSite: 'Strict',
    }])
    await context.route(origin + '/volunteer', route => route.fulfill({ path: new URL('index.html', app).pathname }))
    await context.route(origin + '/assets/*', route => route.fulfill({
      path: new URL(new URL(route.request().url()).pathname.slice(1), app).pathname,
    }))
    const page = await context.newPage()
    await page.setViewportSize(viewport)
    return { context, page }
  }

  // Mobile opens the private invitation and submits to real isolated D1 routes.
  const { context: mobile, page } = await pageAt({ width: 390, height: 844 })
  await page.goto(origin + '/volunteer' + hash)
  const button = page.getByRole('button', { name: 'Confirm shift' })
  await button.focus()
  await page.keyboard.press('Enter')
  await page.getByText('Shift confirmed.', { exact: true }).waitFor()
  assert.equal(new URL(page.url()).hash, '')
  const assignment = await execute("SELECT id FROM volunteer_assignments WHERE organization_id='food-bank'").first('id')
  assert.equal((await controlRequest('advance', {})).status, 204)
  assert.equal((await staff(`volunteer-assignments/${assignment}/check-in`, scoped)).status, 200)
  assert.equal((await controlRequest('advance', {})).status, 204)
  assert.equal((await staff(`volunteer-assignments/${assignment}/check-out`, scoped)).status, 200)
  await page.getByRole('button', { name: 'Refresh shifts' }).click()
  const breaks = page.getByRole('textbox', { name: 'Unpaid break minutes' })
  await breaks.fill('80')
  await page.getByRole('button', { name: 'Submit hours' }).click()
  await page.getByRole('alert').filter({ hasText: 'Enter whole break minutes' }).waitFor()
  await breaks.fill('10')
  await page.getByRole('button', { name: 'Submit hours' }).click()
  await page.getByText('Hours awaiting review').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await mobile.close()
  const submission = await execute("SELECT id FROM volunteer_hours_submissions WHERE organization_id='food-bank'").first('id')
  assert.equal((await staff(`volunteer-hours/${submission}/review`, {
    ...scoped, decision: 'approve', approvedMinutes: 50, reason: null,
  })).status, 200)

  // A separate desktop context shows the same decision without the invite secret.
  const { context: desktop, page: wide } = await pageAt({ width: 1280, height: 900 })
  await wide.goto(origin + '/volunteer')
  await wide.getByText('Hours approved · 50 minutes').waitFor()
  assert.ok(await wide.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await desktop.close()
  assert.equal(harness.urlContains(hash.slice(1)), false, 'Invitation secret never enters the request URL')
  assert.equal(harness.workerNetwork(), 0)
  assert.deepEqual(harness.failures, [])
  console.log('Volunteer portal browser acceptance passed at 390 px and 1280 px.')
} finally {
  await harness.close()
}
