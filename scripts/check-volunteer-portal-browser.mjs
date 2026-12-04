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
    execute("INSERT INTO passkey_users(account_id,user_handle) VALUES('owner','ooooooooooooooooooooooooooooooooooooooooooo')"),
    execute("INSERT INTO passkey_credentials(id,account_id,public_key,counter,device_type,backed_up,transports,name,created_at) VALUES('owner-key','owner','AA',0,'singleDevice',0,'[]','Fixture',?)",now),
    execute("INSERT INTO accounts(id,email,display_name,email_verified_at,created_at) VALUES('participant','volunteer@example.test','Volunteer',?,?)", now, now),
    execute("INSERT INTO organizations(id,name,owner_account_id,created_by_account_id,created_at) VALUES('food-bank','Community Food Bank','owner','owner',?)", now),
    execute("INSERT INTO programs(id,organization_id,name) VALUES('outreach','food-bank','Outreach')"),
    execute("INSERT INTO locations(id,organization_id,name) VALUES('pantry','food-bank','Pantry')"),
    execute("INSERT INTO volunteer_occurrences VALUES('shift','food-bank','outreach','pantry','Food sorting',?,?,1,'published')", now + 15 * 60_000, now + 3_600_000),
    execute("INSERT INTO volunteer_role_requirements VALUES('food-bank','shift','sorting','Sorter',1)"),
  ])
  const { secret } = await (await controlRequest('staff')).json()
  const staff = async (route, data) => controlRequest('native', { route, secret, data })
  assert.equal((await staff('volunteer-recruitment/shift/listing', { ...scoped, listed: true })).status, 200)
  const intakeFields = [
    { label: 'Which tasks interest you?', instructions: 'Use one short sentence.', kind: 'text', required: true },
    { label: 'Can you attend orientation?', instructions: '', kind: 'yes_no', required: true },
  ]
  const formRoute = 'volunteer-recruitment/shift/form'
  assert.equal((await staff(formRoute, { ...scoped, version: 0, fields: intakeFields })).status, 200)
  const bootstrap = await controlRequest('volunteer')
  assert.equal(bootstrap.status, 204)
  const cookie = /^__Host-ovelle_session=([^;]+)/.exec(bootstrap.headers.get('Set-Cookie'))
  assert.ok(cookie)
  const app = new URL('../apps/web/dist/', import.meta.url)
  async function pageAt(viewport, authenticated = true) {
    const context = await newContext()
    async function signIn() { await context.addCookies([{
      name: '__Host-ovelle_session', value: cookie[1], url: origin, httpOnly: true, secure: true, sameSite: 'Strict',
    }]) }
    if (authenticated) await signIn()
    await context.route(url => url.origin === origin && ['/volunteer', '/volunteer/opportunities'].includes(url.pathname), route => route.fulfill({ path: new URL('index.html', app).pathname }))
    await context.route(origin + '/assets/*', route => route.fulfill({
      path: new URL(new URL(route.request().url()).pathname.slice(1), app).pathname,
    }))
    const page = await context.newPage()
    await page.setViewportSize(viewport)
    return { context, page, signIn }
  }

  async function show(page, name) {
    const option = page.getByRole('radio', { name, exact: true })
    await option.click()
    assert.ok(await option.isChecked())
  }

  // Mobile discovers an opted-in opportunity before it has a roster record.
  const { context: mobile, page, signIn } = await pageAt({ width: 390, height: 844 }, false)
  await page.goto(origin + '/volunteer/opportunities')
  await page.getByRole('button', { name: 'Apply to volunteer' }).click()
  await page.getByText('Your name and verified email', { exact: false }).waitFor()
  await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor()
  await signIn()
  await page.getByRole('button', { name: 'Check sign-in' }).click()
  await page.getByRole('button', { name: 'Submit application' }).click()
  await page.getByText('Answer this question to continue.', { exact: true }).first().waitFor()
  const formUpdated = [{ ...intakeFields[0], label: 'Which sorting tasks interest you?' }, intakeFields[1]]
  assert.equal((await staff(formRoute, { ...scoped, version: 1, fields: formUpdated })).status, 200)
  async function fillIntake(textLabel) {
    await page.getByRole('textbox', { name: textLabel }).fill('Sort produce and inventory boxes')
    const orientation = page.getByRole('combobox', { name: 'Can you attend orientation?' })
    await orientation.press('Enter')
    await orientation.press('End')
    await orientation.press('Enter')
    await page.getByRole('button', { name: 'Submit application' }).press('Enter')
  }
  await fillIntake(intakeFields[0].label)
  await page.getByRole('alert').filter({ hasText: 'The application questions may have changed' }).waitFor()
  assert.equal(await execute("SELECT count(*) AS total FROM volunteer_recruitment_applications").first('total'), 0)
  await page.getByRole('button', { name: 'Apply to volunteer' }).press('Enter')
  await fillIntake(formUpdated[0].label)
  await page.getByText('Awaiting coordinator review', { exact: false }).waitFor()
  assert.equal((await staff(formRoute, { ...scoped, version: 2, fields: [] })).status, 200)
  assert.equal(await execute("SELECT count(*) AS total FROM volunteer_people").first('total'), 0)
  const review = await staff('volunteer-recruitment/shift/overview', scoped)
  assert.equal(review.status, 200)
  const { applicants } = await review.json()
  assert.equal(applicants[0].email, 'volunteer@example.test')
  assert.deepEqual(applicants[0].intake, { version: 2, responses: [
    { label: formUpdated[0].label, answer: 'Sort produce and inventory boxes' },
    { label: intakeFields[1].label, answer: false },
  ] })
  assert.equal(await page.getByText('Sort produce and inventory boxes', { exact: true }).count(), 0)

  // Staff uses the same normal workflow to create the person, review readiness and invite.
  const person = await staff('volunteers', { ...scoped, displayName: applicants[0].name })
  assert.equal(person.status, 201)
  const { id: personId } = await person.json()
  const slot = { ...scoped, occurrenceId: 'shift', personId, roleId: 'sorting' }
  assert.equal((await staff('volunteer-readiness', slot)).status, 201)
  assert.equal((await staff('volunteer-readiness/decision', { ...slot, state: 'ready', evidenceNote: 'Reviewed for this task' })).status, 200)
  const invitation = await staff('volunteer-invitations', { ...slot, email: applicants[0].email })
  assert.equal(invitation.status, 201)
  const { hash } = new URL((await invitation.json()).url)
  await page.goto(origin + '/volunteer' + hash)
  await page.getByRole('heading', { name: 'Upcoming shifts' }).waitFor()
  assert.equal(await page.getByRole('region', { name: 'Email updates' }).count(), 0)
  await show(page, 'Settings')
  const emailSettings = page.getByRole('region', { name: 'Email updates' })
  await emailSettings.getByRole('button', { name: 'Enable email updates' }).click()
  await emailSettings.getByRole('button', { name: 'Turn off email updates' }).waitFor()
  const appreciation = page.getByRole('region', { name: 'Appreciation email' })
  await appreciation.getByRole('button', { name: 'Enable appreciation email' }).focus()
  await page.keyboard.press('Enter')
  await appreciation.getByRole('button', { name: 'Turn off appreciation email' }).waitFor()
  await emailSettings.getByRole('button', { name: 'Turn off email updates' }).waitFor()
  assert.equal(await execute("SELECT account_id FROM volunteer_recognition_preferences").first('account_id'), 'participant')
  await show(page, 'Dashboard')
  const button = page.getByRole('button', { name: 'Confirm shift' })
  await button.focus()
  await page.keyboard.press('Enter')
  await page.getByText('Shift confirmed.', { exact: true }).waitFor()
  const support = page.getByRole('region', { name: 'Volunteer support' })
  await support.getByRole('button', { name: 'Manage support requests' }).press('Enter')
  await support.getByRole('textbox', { name: 'What do you need help with?' }).fill('Where do I pick up supplies?')
  await support.getByRole('button', { name: 'Submit support request' }).press('Enter')
  await support.getByText('Your support request was submitted.', { exact: true }).waitFor()
  const requestId = await execute('SELECT id FROM volunteer_support_requests').first('id')
  const triage = await staff('volunteer-support/' + requestId, {
    ...scoped, expectedVersion: 1, state: 'awaiting_volunteer', assigneeId: 'owner:food-bank',
    dueAt: Date.now() + 86400000, nextAction: 'Prepare the welcome packet',
    message: 'Which supplies are you collecting?', internalNote: 'Private fixture note for staff',
  })
  assert.equal(triage.status, 200)
  await support.getByRole('button', { name: 'Refresh conversation' }).press('Enter')
  await support.getByText('Which supplies are you collecting?', { exact: true }).waitFor()
  assert.equal(await support.getByText('Private fixture note for staff', { exact: true }).count(), 0)
  await support.getByRole('textbox', { name: 'Your reply' }).fill('The sorting apron, please.')
  await support.getByRole('button', { name: 'Send reply' }).press('Enter')
  await support.getByText('Your reply was added.', { exact: true }).waitFor()
  assert.equal(await execute("SELECT state FROM volunteer_support_updates WHERE actor_kind='volunteer'").first('state'), 'in_progress')
  console.log('Volunteer portal support created and replied through real browser controls; staff notes stayed private.')
  await show(page, 'Settings')
  const availability = page.getByRole('region', { name: 'Availability', exact: true })
  await availability.getByRole('button', { name: 'Manage availability' }).press('Enter')
  await availability.getByText('Community Food Bank', { exact: true }).waitFor()
  await availability.getByLabel('Availability time zone').fill('America/New_York')
  await availability.getByRole('button', { name: 'Add weekly window' }).press('Enter')
  await availability.getByRole('button', { name: 'Add date exception' }).press('Enter')
  await availability.getByRole('button', { name: 'Save availability' }).press('Enter')
  await availability.getByRole('alert').filter({ hasText: 'Choose a date for every exception' }).waitFor()
  await availability.getByRole('button', { name: /Exception date 1/ }).press('Enter')
  const day = availability.getByRole('dialog', { name: 'Exception date 1: choose a date' }).locator('[aria-current="date"]')
  const date = await day.getAttribute('data-date')
  await day.press('Enter')
  await availability.getByRole('button', { name: 'Save availability' }).press('Enter')
  await availability.getByText('Availability saved.').waitFor()
  const savedAvailability = await execute("SELECT settings FROM volunteer_availability WHERE account_id='participant'").first('settings')
  assert.deepEqual(JSON.parse(savedAvailability), {
    timeZone: 'America/New_York', weekly: [{ weekday: 1, start: 540, end: 1020 }], overrides: [{ date, hours: null }],
  })
  assert.equal((await staff('incidents/reviewer', { membershipId:'owner:food-bank', expectedVersion:0 })).status, 200)
  await show(page, 'Dashboard')
  const reporting=page.getByRole('region',{name:'Incident reporting'})
  await reporting.getByRole('button',{name:'Report a concern'}).press('Enter')
  await reporting.getByText(/no real-time monitoring/).waitFor()
  await reporting.getByRole('button',{name:'Send report'}).press('Enter')
  await reporting.getByRole('alert').filter({hasText:'enter what happened'}).waitFor()
  const privateFacts='Fictional incident report for the reviewer'
  await reporting.getByRole('textbox',{name:'What happened?'}).fill(privateFacts)
  await reporting.getByRole('button',{name:'Send report'}).press('Enter')
  await reporting.getByRole('status').filter({hasText:'received your report'}).waitFor()
  assert.equal(await execute("SELECT facts FROM incident_reports WHERE organization_id='food-bank'").first('facts'),privateFacts)
  assert.equal(await page.getByText(privateFacts).count(),0)
  assert.equal((await staff('accommodations/reviewer', { membershipId: 'owner:food-bank', expectedVersion: 0 })).status, 200)
  await show(page, 'Settings')
  const adjustments = page.getByRole('region', { name: 'Volunteer adjustments' })
  await adjustments.getByRole('button', { name: 'Volunteer adjustments' }).press('Enter')
  const adjustment = 'A seated sorting station would help me take part'
  const plan = 'A seated station will be available at the start of the shift'
  await adjustments.getByRole('textbox', { name: 'Practical adjustment' }).fill(adjustment)
  await adjustments.getByRole('button', { name: 'Send adjustment request' }).press('Enter')
  await adjustments.getByText('Your organization received your request.').waitFor()
  await adjustments.getByRole('heading', { name: /Awaiting review/ }).waitFor()
  const adjustmentId = await execute("SELECT id FROM accommodation_requests WHERE organization_id='food-bank'").first('id')
  assert.equal((await staff(`accommodations/${adjustmentId}/respond`, { expectedVersion: 0, decision: 'agreed', plan })).status, 200)
  await adjustments.getByRole('button', { name: 'Refresh adjustment requests' }).press('Enter')
  await adjustments.getByRole('heading', { name: /Agreed/ }).waitFor()
  await adjustments.getByText(plan, { exact: true }).waitFor()
  assert.equal(await support.getByText(adjustment, { exact: true }).count(), 0)
  assert.equal(await adjustments.getByText('Where do I pick up supplies?', { exact: true }).count(), 0)
  console.log('Volunteer browser submitted a private practical adjustment and loaded its outcome.')
  await show(page, 'Dashboard')
  const updates = page.getByRole('region', { name: 'Shift updates' })
  await updates.getByText('Shift confirmed', { exact: true }).waitFor()
  await show(page, 'Settings')
  await emailSettings.getByText('Queued', { exact: true }).waitFor()
  assert.equal((await controlRequest('dispatch-email', {})).status, 204)
  await show(page, 'Dashboard')
  await page.getByRole('button', { name: 'Refresh shifts' }).click()
  await show(page, 'Settings')
  await emailSettings.getByText('Accepted by email service', { exact: true }).waitFor()
  await show(page, 'Dashboard')
  const calendarDownload = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download calendar event' }).click()
  const calendarFile = await calendarDownload
  assert.equal(calendarFile.suggestedFilename(), 'ovelle-shift.ics')
  const stream = await calendarFile.createReadStream()
  let calendar = ''
  for await (const chunk of stream) calendar += chunk.toString()
  assert.match(calendar, /BEGIN:VCALENDAR\r\n/)
  assert.match(calendar, /STATUS:CONFIRMED\r\nSUMMARY:Food sorting\r\n/)
  await show(page, 'Settings')
  const subscription = page.getByRole('region', { name: 'Calendar subscription' })
  await subscription.getByRole('button', { name: 'Create calendar link' }).press('Enter')
  const calendarLink = subscription.getByRole('textbox', { name: 'Private calendar link' })
  await calendarLink.waitFor()
  const privateUrl = new URL(await calendarLink.inputValue())
  assert.equal(privateUrl.origin, 'https://dev.ovelle.org')
  assert.match(privateUrl.pathname, /calendar-subscription\/[A-Za-z0-9_-]{43}\.ics$/)

  const guest = await pageAt({ width: 390, height: 844 }, false)
  await guest.page.goto(origin + '/volunteer')
  const fetchCalendar = (path) => guest.page.evaluate(async pathname => {
    const response = await fetch(pathname, { credentials: 'omit' })
    return { status: response.status, calendar: await response.text() }
  }, path)
  const subscribed = await fetchCalendar(privateUrl.pathname)
  assert.equal(subscribed.status, 200)
  assert.equal(subscribed.calendar, calendar)
  assert.equal((await fetchCalendar(privateUrl.pathname.replace(/[^/]+\.ics$/, `${'Z'.repeat(43)}.ics`))).status, 404)

  await page.reload()
  await subscription.getByText('Your subscription is active.', { exact: false }).waitFor()
  assert.equal(await calendarLink.count(), 0)
  await subscription.getByRole('button', { name: 'Revoke calendar link' }).press('Enter')
  await subscription.getByRole('status').getByText('Calendar link revoked.').waitFor()
  assert.equal((await fetchCalendar(privateUrl.pathname)).status, 404)
  await guest.context.close()
  console.log('Volunteer browser created a private calendar link, matched the event download, and revoked an anonymous subscription.')
  assert.equal(new URL(page.url()).hash, '')
  const assignment = await execute("SELECT id FROM volunteer_assignments WHERE organization_id='food-bank'").first('id')
  assert.equal((await controlRequest('advance', {})).status, 204)
  assert.equal((await staff(`volunteer-assignments/${assignment}/check-in`, scoped)).status, 200)
  assert.equal((await controlRequest('advance', {})).status, 204)
  assert.equal((await staff(`volunteer-assignments/${assignment}/check-out`, scoped)).status, 200)
  await show(page, 'Dashboard')
  await page.getByRole('button', { name: 'Refresh shifts' }).click()
  const breaks = page.getByRole('textbox', { name: 'Unpaid break minutes' })
  await breaks.fill('80')
  await page.getByRole('button', { name: 'Submit hours' }).click()
  await page.getByRole('alert').filter({ hasText: 'Enter whole break minutes' }).waitFor()
  await breaks.fill('10')
  await page.getByRole('button', { name: 'Submit hours' }).click()
  await page.getByText('Hours awaiting review').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.OVELLE_PORTAL_CAPTURES) {
    await page.screenshot({ path: process.env.OVELLE_PORTAL_CAPTURES + '/mobile-dashboard.png', fullPage: true })
    await show(page, 'Settings')
    await page.screenshot({ path: process.env.OVELLE_PORTAL_CAPTURES + '/mobile-settings.png', fullPage: true })
  }
  await mobile.close()
  const submission = await execute("SELECT id FROM volunteer_hours_submissions WHERE organization_id='food-bank'").first('id')
  assert.equal((await staff(`volunteer-hours/${submission}/review`, {
    ...scoped, decision: 'approve', approvedMinutes: 50, reason: null,
  })).status, 200)

  const { context: availabilityContext, page: availabilityPage } = await pageAt({ width: 1280, height: 900 })
  await availabilityPage.goto(origin + '/volunteer?view=settings')
  const desktopAvailability = availabilityPage.getByRole('region', { name: 'Availability', exact: true })
  await desktopAvailability.getByRole('button', { name: 'Manage availability' }).press('Enter')
  assert.equal(await desktopAvailability.getByLabel('Availability time zone').inputValue(), 'America/New_York')
  await desktopAvailability.getByRole('button', { name: 'Stop sharing availability' }).press('Enter')
  await desktopAvailability.getByText('Availability is no longer shared.').waitFor()
  await availabilityContext.close()

  // A booking leader can view their assigned participants without staff access.
  await db.batch([
    execute("INSERT INTO volunteer_occurrences VALUES('group-shift','food-bank','outreach','pantry','Group food sorting',?,?,5,'published')", now + 4 * 3_600_000, now + 5 * 3_600_000),
    execute("INSERT INTO volunteer_role_requirements VALUES('food-bank','group-shift','sorting','Sorter',5)"),
  ])
  const groupMember = await staff('volunteers', { ...scoped, displayName: 'Group participant' })
  assert.equal(groupMember.status, 201)
  const { id: groupPerson } = await groupMember.json()
  const groupSlot = { ...scoped, occurrenceId: 'group-shift', personId: groupPerson, roleId: 'sorting' }
  assert.equal((await staff('volunteer-readiness', groupSlot)).status, 201)
  assert.equal((await staff('volunteer-readiness/decision', { ...groupSlot, state: 'ready', evidenceNote: 'Private intake review' })).status, 200)
  const reserve = await staff('volunteer-groups/group-shift', { ...scoped, roleId: 'sorting', name: 'Neighborhood crew', places: 3 })
  assert.equal(reserve.status, 201)
  const { id: bookingId } = await reserve.json()
  const groupPath = `volunteer-groups/group-shift/${bookingId}`
  assert.equal((await staff(groupPath + '/assign', { ...scoped, personId: groupPerson })).status, 201)
  const token = 'G'.repeat(43)
  const signupLink = await staff(groupPath + '/signup-link', { ...scoped, token })
  assert.equal(signupLink.status, 201)
  const groupHash = new URL((await signupLink.json()).url).hash
  const { context: applicantContext, page: prospect, signIn: signInProspect } = await pageAt({ width: 390, height: 844 }, false)
  await prospect.goto(origin + '/volunteer' + groupHash)
  assert.equal(new URL(prospect.url()).hash, '')
  await prospect.getByRole('link', { name: 'Sign in', exact: true }).waitFor()
  assert.equal(await prospect.getByText('Group food sorting', { exact: true }).count(), 0)
  await signInProspect()
  await prospect.getByRole('button', { name: 'Check sign-in' }).click()
  const signup = prospect.getByRole('region', { name: 'Group signup' })
  await signup.getByText('Group food sorting', { exact: true }).waitFor()
  await signup.getByText('Sign up by', { exact: false }).waitFor()
  assert.equal(await prospect.getByText(/Neighborhood crew|Group participant|Private intake review/).count(), 0)
  await signup.getByRole('button', { name: 'Request a place' }).click()
  await signup.getByText('Request sent.', { exact: false }).waitFor()
  assert.equal(await execute("SELECT held_places FROM volunteer_group_bookings WHERE id=?", bookingId).first('held_places'), 2)
  const applicant = await staff('volunteers', { ...scoped, displayName: 'Group applicant' })
  assert.equal(applicant.status, 201)
  const { id: applicantPerson } = await applicant.json()
  const applicantSlot = { ...groupSlot, personId: applicantPerson }
  assert.equal((await staff('volunteer-readiness', applicantSlot)).status, 201)
  assert.equal((await staff('volunteer-readiness/decision', { ...applicantSlot, state: 'ready', evidenceNote: 'Reviewed eligibility' })).status, 200)
  const applicantId = await execute("SELECT id FROM volunteer_group_signup_requests WHERE booking_id=?", bookingId).first('id')
  assert.equal((await staff(groupPath + '/admit', { ...scoped, personId: applicantPerson, applicantId })).status, 201)
  await prospect.getByRole('button', { name: 'Refresh shifts' }).click()
  await signup.getByText('The coordinator confirmed your group place.').waitFor()
  await prospect.getByRole('region', { name: 'Group food sorting' }).getByRole('link', { name: 'Download calendar event' }).waitFor()
  assert.ok(await prospect.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await applicantContext.close()
  assert.equal((await staff(groupPath + '/leader', { ...scoped, email: 'volunteer@example.test' })).status, 200)

  // A separate desktop context shows the same decision without the invite secret.
  const { context: desktop, page: wide } = await pageAt({ width: 1280, height: 900 })
  await wide.goto(origin + '/volunteer')
  await wide.getByRole('dialog', { name: 'Verify with a passkey' }).getByRole('button', { name: 'Not now' }).click()
  await wide.getByText('Hours approved · 50 minutes').waitFor()
  if (process.env.OVELLE_PORTAL_CAPTURES) await wide.screenshot({ path: process.env.OVELLE_PORTAL_CAPTURES + '/desktop-dashboard.png', fullPage: true })
  await show(wide, 'Settings')
  if (process.env.OVELLE_PORTAL_CAPTURES) await wide.screenshot({ path: process.env.OVELLE_PORTAL_CAPTURES + '/desktop-settings.png', fullPage: true })
  const wideAppreciation = wide.getByRole('region', { name: 'Appreciation email' })
  await wideAppreciation.getByRole('button', { name: 'Turn off appreciation email' }).click()
  await wideAppreciation.getByRole('button', { name: 'Enable appreciation email' }).waitFor()
  await wide.getByRole('button', { name: 'Turn off email updates' }).waitFor()
  assert.equal(await execute("SELECT count(*) AS total FROM volunteer_recognition_preferences").first('total'), 0)
  await show(wide, 'Dashboard')
  const group = wide.getByRole('region', { name: 'Neighborhood crew', exact: true })
  await group.getByText('Group participant · Ready', { exact: true }).waitFor()
  assert.equal(await group.getByText('Private intake review').count(), 0)
  const askForIncrease = async places => {
    await group.getByRole('button', { name: 'Ask for more places' }).click()
    await group.getByRole('textbox', { name: 'Additional group places' }).fill(String(places))
    await group.getByRole('button', { name: 'Send capacity increase request' }).click()
    await group.getByText('Capacity increase requested', { exact: false }).waitFor()
    return execute("SELECT id FROM volunteer_group_booking_changes WHERE booking_id=? AND outcome='pending'", bookingId).first('id')
  }
  const deniedIncrease = await askForIncrease(2)
  assert.equal((await staff(groupPath + '/increase-decision', { ...scoped, changeId: deniedIncrease, decision: 'declined' })).status, 200)
  await wide.getByRole('button', { name: 'Refresh shifts' }).click()
  await group.getByText('Capacity increase declined by the coordinator.').waitFor()
  const approvedIncrease = await askForIncrease(1)
  assert.equal((await staff(groupPath + '/increase-decision', { ...scoped, changeId: approvedIncrease, decision: 'approved' })).status, 200)
  await wide.getByRole('button', { name: 'Refresh shifts' }).click()
  await group.getByText('Capacity increase approved.', { exact: false }).waitFor()
  await group.getByText('4 reserved · 2 confirmed · 2 held', { exact: true }).waitFor()
  await group.getByRole('button', { name: 'Ask to release unused places' }).click()
  await group.getByText('Release requested for 2 places', { exact: false }).waitFor()
  assert.equal(await execute("SELECT held_places FROM volunteer_group_bookings WHERE id=?", bookingId).first('held_places'), 2)
  const change = await execute("SELECT id FROM volunteer_group_booking_changes WHERE booking_id=? AND outcome='pending'", bookingId).first('id')
  assert.equal((await staff(groupPath + '/release-decision', { ...scoped, changeId: change, decision: 'declined' })).status, 200)
  await wide.getByRole('button', { name: 'Refresh shifts' }).click()
  await group.getByText('Release declined by the coordinator.').waitFor()
  await group.getByRole('button', { name: 'Ask to release unused places' }).click()
  await group.getByText('Release requested for 2 places', { exact: false }).waitFor()
  const followup = await execute("SELECT id FROM volunteer_group_booking_changes WHERE booking_id=? AND outcome='pending'", bookingId).first('id')
  assert.equal((await staff(groupPath + '/release-decision', { ...scoped, changeId: followup, decision: 'approved' })).status, 200)
  await wide.getByRole('button', { name: 'Refresh shifts' }).click()
  await group.getByText('Release approved.', { exact: false }).waitFor()
  assert.equal(await execute("SELECT held_places FROM volunteer_group_bookings WHERE id=?", bookingId).first('held_places'), 0)
  assert.equal((await staff(groupPath + '/leader', { ...scoped, email: null })).status, 200)
  await wide.getByRole('button', { name: 'Refresh shifts' }).click()
  await group.waitFor({ state: 'hidden' })
  assert.ok(await wide.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const destinationTime = now + 24 * 3_600_000
  await db.batch([
    execute("INSERT INTO volunteer_occurrences VALUES('moved-group','food-bank','outreach','pantry','Next day delivery',?,?,2,'published')",
      destinationTime, destinationTime + 3_600_000),
    execute("INSERT INTO volunteer_role_requirements VALUES('food-bank','moved-group','delivery','Box loader',2)"),
  ])
  const moveBooking = await staff('volunteer-groups/group-shift', { ...scoped, roleId: 'sorting', name: 'Saturday group', places: 1 })
  assert.equal(moveBooking.status, 201)
  const { id: moveBookingId } = await moveBooking.json()
  const movePath = `volunteer-groups/group-shift/${moveBookingId}`
  assert.equal((await staff(movePath + '/leader', { ...scoped, email: 'volunteer@example.test' })).status, 200)
  await wide.getByRole('button', { name: 'Refresh shifts' }).click()
  const moving = wide.getByRole('region', { name: 'Saturday group', exact: true })
  await moving.getByRole('button', { name: 'Ask to change date or role' }).click()
  await moving.getByRole('button', { name: /^Preferred shift date/ }).click()
  const dateDialog = wide.getByRole('dialog', { name: 'Preferred shift date: choose a date', exact: true })
  const requestedDate = new Date(destinationTime).toISOString().slice(0, 10)
  const toMonth = date => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7))
  const currentDay = dateDialog.locator('button[data-date][tabindex="0"]')
  const shownMonth = toMonth(await currentDay.getAttribute('data-date'))
  if (shownMonth !== toMonth(requestedDate)) await dateDialog.getByRole('button', { name: 'Next month' }).click()
  await dateDialog.locator(`button[data-date="${requestedDate}"]`).click()
  await moving.getByRole('textbox', { name: 'Preferred role name' }).fill('Box loader')
  await moving.getByRole('button', { name: 'Send group move request' }).click()
  await moving.getByText('Group move requested.', { exact: false }).waitFor()
  assert.equal(await execute("SELECT held_places FROM volunteer_group_bookings WHERE id=?", moveBookingId).first('held_places'), 1)
  const requestedMove = await execute("SELECT id FROM volunteer_group_moves WHERE source_booking_id=?", moveBookingId).first('id')
  assert.equal((await staff(movePath + '/move-decision', { ...scoped, changeId: requestedMove, decision: 'approved',
    targetOccurrenceId: 'moved-group', targetRoleId: 'delivery' })).status, 200)
  await wide.getByRole('button', { name: 'Refresh shifts' }).click()
  await wide.getByText('Group move approved.', { exact: false }).waitFor()
  await wide.getByRole('region', { name: 'Saturday group', exact: true }).filter({ hasText: 'Next day delivery · Box loader' })
    .getByText('1 reserved · 0 confirmed · 1 held', { exact: true }).waitFor()
  const replacementShift = 'replacement-shift'
  await db.batch([
    execute("INSERT INTO volunteer_occurrences VALUES(?,'food-bank','outreach','pantry','Replacement food sorting',?,?,1,'published')",
      replacementShift, now + 6 * 3_600_000, now + 7 * 3_600_000),
    execute("INSERT INTO volunteer_role_requirements VALUES('food-bank',?,'sorting','Sorter',1)", replacementShift),
  ])
  for (const candidateId of [groupPerson, applicantPerson]) {
    const candidateSlot = { ...scoped, personId: candidateId, occurrenceId: replacementShift, roleId: 'sorting' }
    assert.equal((await staff('volunteer-readiness', candidateSlot)).status, 201)
    assert.equal((await staff('volunteer-readiness/decision', { ...candidateSlot, state: 'ready', evidenceNote: 'Reviewed' })).status, 200)
  }
  const original = await staff('volunteer-assignments', { ...scoped, personId: groupPerson, occurrenceId: replacementShift, roleId: 'sorting' })
  assert.equal(original.status, 201)
  const { id: originalId } = await original.json()
  const queued = await staff(`volunteer-occurrences/${replacementShift}/waitlist`, { ...scoped, personId: applicantPerson, roleId: 'sorting' })
  assert.equal(queued.status, 201)
  const { id: waitlistId } = await queued.json()
  assert.equal((await staff(`volunteer-assignments/${originalId}/cancel`, { ...scoped, reason: 'Unavailable' })).status, 200)
  const offer = await staff(`volunteer-waitlist/${waitlistId}/offers`, { ...scoped, expiresAt: now + 5 * 3_600_000 })
  assert.equal(offer.status, 201)
  const { id: offerId } = await offer.json()
  const replace = await staff('volunteer-invitations', { ...scoped, personId: applicantPerson, occurrenceId: replacementShift,
    roleId: 'sorting', email: 'volunteer@example.test', offerId })
  assert.equal(replace.status, 201)
  const replacementHash = new URL((await replace.json()).url).hash
  await wide.goto(origin + '/volunteer' + replacementHash)
  await wide.getByRole('button', { name: 'Accept replacement offer' }).press('Enter')
  await wide.getByText('Shift confirmed.', { exact: true }).waitFor()
  await wide.getByRole('region', { name: 'Replacement food sorting' }).getByRole('link', { name: 'Download calendar event' }).waitFor()
  assert.equal(await execute("SELECT state FROM volunteer_offers WHERE id=?", offerId).first('state'), 'accepted')
  assert.equal(await execute("SELECT status FROM volunteer_assignments WHERE id=?", originalId).first('status'), 'canceled')
  assert.equal(harness.urlContains(replacementHash.slice(1)), false, 'Replacement secret never enters the request URL')
  await desktop.close()
  assert.equal(harness.urlContains(hash.slice(1)), false, 'Invitation secret never enters the request URL')
  assert.equal(harness.urlContains(token), false, 'Group signup secret never enters the request URL')
  assert.equal(harness.workerNetwork(), 0)
  assert.deepEqual(harness.failures, [])
  console.log('Volunteer portal browser acceptance passed at 390 px and 1280 px.')
} finally {
  await harness.close()
}
