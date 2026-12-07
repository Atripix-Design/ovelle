import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import { assertWorkspaceRail } from './assert-workspace-rail.mjs'

const require = createRequire(import.meta.url)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const coverDigest = digest(await readFile(new URL('../apps/desktop/src/renderer/src/assets/demo-pantry-cover.jpg', import.meta.url)))
async function assertSampleCover(image) {
  await image.waitFor()
  const source = await image.evaluate(async element => { await element.decode(); return element.currentSrc })
  assert.ok(source.startsWith('data:image/jpeg;base64,'), 'The photo is loaded offline from the dropped file')
  assert.equal(digest(Buffer.from(source.split(',')[1], 'base64')), coverDigest)
}
const userData = await mkdtemp(join(tmpdir(), 'ovelle-fbla-e2e-'))
// Use the same fixture and scratch profile for both source and packaged apps.
const packagedBinary = process.env.OVELLE_PACKAGED_DESKTOP_BINARY
const app = await _electron.launch({
  executablePath: packagedBinary || require('electron'),
  args: [...(packagedBinary ? [] : [fileURLToPath(new URL('../apps/desktop/out/main/index.js', import.meta.url))]),
    `--user-data-dir=${userData}`, '--disable-dev-shm-usage'],
})
app.process().stderr?.on('data', chunk => process.stderr.write(chunk))
app.process().stdout?.on('data', chunk => process.stdout.write(chunk))
try {
  await app.evaluate(async ({ app, session }) => {
    await app.whenReady()
    const attempts = []
    globalThis.sampleNetworkAttempts = attempts
    // The sample sign-in window opens a new partition. Observe it as well as
    // the primary window, and intercept Node's fetch separately from Electron's.
    const denyRequests = current => current.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*'] },
      ({ url }, respond) => { attempts.push(new URL(url).origin); respond({ cancel: true }) },
    )
    denyRequests(session.defaultSession)
    app.on('session-created', denyRequests)
    globalThis.fetch = async input => {
      attempts.push(new URL(input instanceof Request ? input.url : String(input)).origin)
      throw new Error('sample workspace must run offline')
    }
  })
  const page = await app.firstWindow()
  const toggle = page.getByRole('button', { name: 'Sample workspace', exact: true })
  const account = page.getByRole('button', { name: 'Account menu', exact: true })
  const setup = page.locator('.fbla-setup')
  await page.getByRole('heading', { name: 'Create your organization' }).waitFor()
  await page.getByLabel('Organization name').fill('Keep this draft')
  assert.equal(await account.count(), 0)

  for (const [width, height] of [[1100, 760], [640, 480]]) {
    await page.setViewportSize({ width, height })
    const { x, y, width: buttonWidth, height: buttonHeight } = await toggle.boundingBox()
    assert.ok(x < 16 && height - (y + buttonHeight) < 16)
    assert.ok(buttonWidth > 90 && x + buttonWidth < width)
  }

  await toggle.click()
  const pointer = setup.locator('.ov-demo-pointer')
  const name = setup.getByLabel('Organization name')
  await pointer.waitFor()
  assert.equal(await setup.locator('header').getByText('sample workspace', { exact: true }).count(), 0)
  await setup.locator('header').getByRole('button', { name: 'Exit sample workspace' }).waitFor()
  const cursor = pointer.locator('.ov-demo-pointer__art')
  assert.deepEqual(await cursor.evaluate(async image => {
    await image.decode()
    const bounds = image.getBoundingClientRect()
    const anchor = image.parentElement.getBoundingClientRect()
    return [bounds.width, bounds.height, Math.round(anchor.x - bounds.x), Math.round(anchor.y - bounds.y)]
  }), [36, 36, 7, 7])
  const curve = await (await page.waitForFunction(() => {
    const tip = document.querySelector('.fbla-setup .ov-demo-pointer')
    const flight = tip?.getAnimations().find(animation => animation.playState === 'running')
    const frames = flight?.effect.getKeyframes()
    if (!frames?.length) return false
    const points = frames.map(frame => new DOMMatrixReadOnly(frame.transform))
    const first = points[0], last = points.at(-1), middle = points[Math.floor(points.length / 2)]
    const dx = last.m41 - first.m41, dy = last.m42 - first.m42
    const deviation = Math.abs(dx * (middle.m42 - first.m42) - dy * (middle.m41 - first.m41)) / Math.hypot(dx, dy)
    const box = document.querySelector('.fbla-setup #demo-setup-name').getBoundingClientRect()
    return { deviation, endX: last.m41 - box.left, endY: last.m42 - box.top - box.height / 2 }
  })).jsonValue()
  assert.ok(curve.deviation > 10, 'The first flight visibly arcs away from a straight interpolation')
  assert.ok(Math.abs(curve.endX - 17) < 1 && Math.abs(curve.endY) < 1, 'The arrow lands at the field hotspot')
  await page.waitForFunction(() => document.querySelector('.fbla-setup #demo-setup-name').value.length > 0)
  await name.click()
  await setup.waitFor({ state: 'detached' })
  await toggle.waitFor()
  assert.equal(await page.getByLabel('Organization name').inputValue(), 'Keep this draft')
  await page.setViewportSize({ width: 1100, height: 760 })
  await toggle.click()
  await setup.locator('header').click()
  await setup.waitFor({ state: 'detached' })
  await toggle.waitFor()

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await toggle.click()
  await page.waitForFunction(() => document.querySelector('.fbla-setup #demo-setup-name').value.length > 0)
  assert.equal(await pointer.evaluate(tip => tip.getAnimations().length), 0)
  assert.equal(await cursor.evaluate(image => getComputedStyle(image).transform), 'none')
  await name.click()
  await setup.waitFor({ state: 'detached' })
  await toggle.waitFor()
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  await page.setViewportSize({ width: 640, height: 480 })
  await page.evaluate(() => {
    window.demoCoverDropCount = 0
    window.demoCoverHighlightedWithPreview = false
    window.addEventListener('drop', () => { window.demoCoverDropCount++ }, { once: true })
    const observeHover = new MutationObserver(records => {
      if (records.some(({ target }) => target.matches('[data-demo-cover] .ov-file-upload[data-dragging]')) &&
          document.querySelector('.fbla-setup .ov-demo-pointer__drag')) {
        window.demoCoverHighlightedWithPreview = true
        observeHover.disconnect()
      }
    })
    observeHover.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-dragging'] })
  })
  await toggle.click()
  const dragged = pointer.locator('.ov-demo-pointer__drag')
  // Capture dimensions and paint state together while the short drag is in flight.
  const carrying = await (await page.waitForFunction(() => {
    const tip = document.querySelector('.ov-demo-pointer:has(.ov-demo-pointer__drag)')
    if (!tip?.getAnimations().some(animation => animation.playState === 'running')) return false
    const size = node => { const { width, height } = node.getBoundingClientRect(); return [Math.round(width), Math.round(height)] }
    return { thumbnail: size(tip.querySelector('.ov-demo-pointer__drag img')), badge: size(tip.querySelector('svg')),
      outline: tip.querySelector('svg circle').getAttribute('stroke'), mark: tip.querySelector('svg path').getAttribute('stroke') }
  })).jsonValue()
  await page.mouse.click(26, 22)
  assert.deepEqual(carrying, { thumbnail: [52, 34], badge: [16, 16], outline: 'white', mark: 'white' })
  await setup.waitFor({ state: 'detached' })
  await toggle.waitFor()
  assert.equal(await page.evaluate(() => window.demoCoverDropCount), 0, 'A real click mid-drag prevents the drop')
  assert.equal(await page.getByLabel('Organization name').inputValue(), 'Keep this draft')

  await page.setViewportSize({ width: 1100, height: 760 })
  const authOpened = app.waitForEvent('window', { timeout: 30_000 })
  await toggle.click()
  await setup.getByText('Step 2 of 3 / Event').waitFor()
  assert.equal(await setup.getByLabel('Organization name').count(), 0)
  await page.waitForFunction(() => window.demoCoverHighlightedWithPreview)
  await setup.getByText('Pantry volunteers.jpg', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.demoCoverDropCount), 1, 'The real upload surface received a drop event')
  await assertSampleCover(setup.locator('.organization-setup__preview-image img'))
  await dragged.waitFor({ state: 'detached' })
  await setup.getByText('Step 3 of 3 / Account').waitFor()
  const auth = await authOpened
  await auth.getByRole('heading', { name: 'Sign in to the sample workspace' }).waitFor()
  const nativeWindow = await app.browserWindow(auth)
  const layout = await nativeWindow.evaluate(win => ({ bounds: win.getBounds(), parent: win.getParentWindow().getBounds(), modal: win.isModal() }))
  assert.ok(layout.modal && layout.bounds.height > layout.bounds.width && layout.bounds.width <= 460)
  assert.ok(Math.abs(layout.bounds.x + layout.bounds.width / 2 - (layout.parent.x + layout.parent.width / 2)) < 3)
  assert.equal(await auth.evaluate(() => typeof window.ovelleWorkflow), 'undefined')
  assert.equal(await auth.evaluate(() => window.ovelleDemoAuth.authorize('somebody-else')), false)
  const username = auth.getByLabel('Sample username')
  const authClosed = auth.waitForEvent('close')
  await username.click().catch(error => { if (!auth.isClosed()) throw error })
  await authClosed
  await setup.waitFor({ state: 'detached' })
  await toggle.waitFor()
  assert.equal(await page.getByLabel('Organization name').inputValue(), 'Keep this draft')

  const resumed = app.waitForEvent('window', { timeout: 30_000 })
  await toggle.click()
  const newAuth = await resumed
  await newAuth.getByRole('heading', { name: 'Sign in to the sample workspace' }).waitFor()
  const workspace = page.locator('[data-fbla-demo]')
  try { await workspace.getByRole('heading', { name: 'Today' }).waitFor() } catch (error) {
    console.error('AUDIT MAIN:', (await page.locator('body').innerText()).slice(0, 6000))
    console.error('AUDIT AUTH CLOSED:', newAuth.isClosed())
    if (!newAuth.isClosed()) console.error('AUDIT AUTH:', (await newAuth.locator('body').innerText()).slice(0, 4000))
    const failureDirectory = process.env.OVELLE_AUDIT_FAILURE_DIR
    if (failureDirectory && isAbsolute(failureDirectory)) {
      const prefix = basename(userData)
      await page.screenshot({ path: join(failureDirectory, `${prefix}-main.png`) }).catch(error => console.error('Could not save main failure screenshot:', error.message))
      if (!newAuth.isClosed()) await newAuth.screenshot({ path: join(failureDirectory, `${prefix}-auth.png`) }).catch(error => console.error('Could not save auth failure screenshot:', error.message))
    }
    throw error
  }
  await assertWorkspaceRail(page, workspace)
  assert.equal(await workspace.getByText('sample workspace · Sample data', { exact: true }).count(), 0)
  assert.equal(await account.count(), 0)
  await workspace.locator('.workspace-event-feature h2').waitFor()
  const eventCover = workspace.locator('.workspace-event-feature img')
  await eventCover.waitFor()
  assert.ok(await workspace.getByRole('list', { name: 'Scheduled shifts' }).getByRole('button').count() >= 2)
  await workspace.getByRole('button', { name: /Review [5-9] submissions/ }).waitFor()
  const seeded = await page.evaluate(async () => {
    const request = window.ovelleDemo.request
    const { organizations } = await request({ operation: 'organizations' })
    const organizationId = organizations[0].id
    const { programs } = await request({ operation: 'programs', organizationId })
    const programId = programs[0].id
    const { locations } = await request({ operation: 'locations', organizationId, programId })
    const scope = { organizationId, programId, locationId: locations[0].id }
    const { volunteers } = await request({ operation: 'volunteers', ...scope })
    const { submissions } = await request({ operation: 'hours', ...scope })
    const histories = await Promise.all(volunteers.map(person => request({ operation: 'serviceHistory', ...scope, personId: person.id })))
    const now = new Date()
    const from = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime()
    const until = new Date(now.getFullYear(), now.getMonth() + 2, 1).getTime()
    const { occurrences } = await request({ operation: 'schedule', ...scope, from, until })
    const onboarding = occurrences.find(item => item.title === 'Community Pantry Distribution' && new Date(item.startsAt).getMonth() === now.getMonth())
    const details = onboarding ? await request({ operation: 'occurrence', ...scope, occurrenceId: onboarding.id }) : null
    return { volunteers, submissions, histories, occurrences, onboardingId: onboarding?.id, nextId: occurrences.find(item => item.status === 'published' && item.endsAt >= Date.now())?.id, onboardingBanner: details?.occurrence?.eventBanner }
  })
  assert.ok(seeded.onboardingBanner?.startsWith('data:image/jpeg;base64,'), 'Onboarding event retains its uploaded photo')
  assert.equal(digest(Buffer.from(seeded.onboardingBanner.split(',')[1], 'base64')), coverDigest)
  if (seeded.nextId === seeded.onboardingId) await assertSampleCover(eventCover)
  assert.equal(seeded.volunteers.length, 73)
  assert.ok(seeded.occurrences.length > 0 && seeded.occurrences.every(item => item.assigned > 0), 'Every seeded shift has assigned volunteers')
  for (const [index, person] of seeded.volunteers.entries()) {
    assert.ok(seeded.histories[index].records.some(record => record.personId === person.id), `${person.displayName} has linked approved service`)
  }
  for (const state of ['pending', 'approved', 'clarification', 'rejected']) {
    assert.ok(seeded.submissions.filter(record => record.state === state).length >= 5, `Multiple ${state} submissions`)
  }
  assert.ok(seeded.submissions.every(record => seeded.volunteers.some(person => person.id === record.personId) && record.occurrenceId), 'All hours link to a seeded volunteer and shift')
  assert.equal(seeded.submissions.length, 93, 'Attendance validation covers all 73 history and 20 review examples')
  for (const record of seeded.submissions) {
    assert.equal(record.checkedInAt, record.occurrenceStart, `${record.name}'s attendance starts at the recorded shift`)
    assert.equal(record.checkedOutAt - record.checkedInAt, 180 * 60_000, `${record.name}'s attendance spans three hours`)
    assert.deepEqual([record.startAt, record.endAt], [record.checkedInAt, record.checkedOutAt], 'Reported hours use the historical attendance interval')
  }
  const historical = seeded.submissions.find(record => record.name === 'Amara Brooks' && record.title === 'Donation Intake' && record.state === 'approved')
  assert.ok(historical && historical.checkedOutAt < Date.now(), 'Amara Brooks has an approved historical shift')
  const approval = seeded.histories.flatMap(history => history.records).find(record => record.submissionId === historical.id)
  assert.equal(approval?.approvedMinutes, 165)
  assert.equal(approval.correctionPending, false)
  assert.equal((historical.checkedOutAt - historical.checkedInAt) / 60_000 - historical.breakMinutes, approval.approvedMinutes)
  const nav = workspace.getByRole('navigation', { name: 'Workspace' })
  await nav.getByRole('button', { name: 'Schedule', exact: true }).click()
  const grid = workspace.getByRole('region', { name: 'Monthly schedule' })
  const activeDays = grid.locator('td:has(.schedule-entry)')
  const today = new Date()
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()
  await activeDays.first().waitFor()
  assert.equal(await grid.getByRole('columnheader').count(), 7)
  assert.equal(await grid.locator('td:not([data-outside])').count(), daysInMonth)
  assert.ok(await activeDays.count() >= Math.ceil(daysInMonth / 2), 'Demo includes shifts across at least half the month')
  assert.equal(await grid.locator('time[aria-current="date"]').count(), 1)
  await workspace.getByRole('button', { name: 'Next month', exact: true }).click()
  const next = new Date(today.getFullYear(), today.getMonth() + 1, 1)
  const format = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
  await grid.getByRole('table', { name: format.format(next) }).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Monthly schedule"] td:not([data-outside]):has(.schedule-entry)').length >= 14)
  await workspace.getByRole('button', { name: 'Previous month', exact: true }).click()
  await workspace.getByRole('button', { name: 'Previous month', exact: true }).click()
  const previous = new Date(today.getFullYear(), today.getMonth() - 1, 1)
  await grid.getByRole('table', { name: format.format(previous) }).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Monthly schedule"] td:not([data-outside]):has(.schedule-entry)').length >= 14)
  await workspace.locator('.schedule-month-toolbar').getByRole('button', { name: 'Today', exact: true }).click()
  await grid.getByRole('table', { name: format.format(today) }).waitFor()

  await page.setViewportSize({ width: 1920, height: 1080 })
  const toolbar = workspace.locator('.schedule-month-toolbar')
  const [monthRect, gridRect, todayRect, prevRect, nextRect, scopeRect, newShiftRect] = await Promise.all([
    toolbar.getByRole('heading').boundingBox(), grid.boundingBox(),
    toolbar.getByRole('button', { name: 'Today', exact: true }).boundingBox(),
    toolbar.getByRole('button', { name: 'Previous month' }).boundingBox(),
    toolbar.getByRole('button', { name: 'Next month' }).boundingBox(),
    workspace.getByRole('group', { name: 'Program and service location' }).boundingBox(),
    workspace.getByRole('button', { name: 'New shift', exact: true }).boundingBox(),
  ])
  assert.ok(Math.abs(monthRect.x + monthRect.width / 2 - gridRect.x - gridRect.width / 2) <= 2, 'Month centered over grid')
  assert.ok(todayRect.x < prevRect.x && prevRect.x < monthRect.x && monthRect.x < nextRect.x)
  assert.ok(scopeRect.x + scopeRect.width <= newShiftRect.x && Math.abs(scopeRect.y + scopeRect.height / 2 - newShiftRect.y - newShiftRect.height / 2) <= 2)
  const sample = grid.locator('tbody tr').nth(2).locator('button.schedule-entry').first()
  await sample.waitFor()
  const captures = process.env.OVELLE_DEMO_CALENDAR_ARTIFACTS
  if (captures) await page.screenshot({ path: join(captures, 'calendar-electron.png') })
  await sample.focus()
  await sample.press('Enter')
  const editor = page.getByRole('dialog', { name: 'Edit shift' })
  const title = editor.getByLabel('Shift title')
  await title.waitFor()
  assert.equal(await title.evaluate(node => document.activeElement === node), true)
  assert.equal(await sample.getAttribute('aria-expanded'), 'true')
  const panel = page.locator('.schedule-editor-popover')
  const hasMotion = await panel.evaluate(node => getComputedStyle(node).transitionDuration !== '0s')
  assert.equal(hasMotion, true, 'The open dialog has an anchored transition')
  await title.fill('Temporary edit during transition')
  await panel.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)))
  const animatedExit = await sample.evaluate(button => {
    button.click()
    const dialog = document.querySelector('.schedule-editor-popover')
    const closing = dialog.inert && !dialog.matches(':popover-open') &&
      dialog.getAnimations().some(animation => animation.transitionProperty === 'opacity')
    button.click()
    return closing
  })
  assert.equal(animatedExit, true, 'Closing takes the panel out of interaction while retaining its exit animation')
  assert.equal(await title.inputValue(), 'Temporary edit during transition', 'Reopening keeps unsaved edits in the same panel')
  await page.keyboard.press('Escape')
  await editor.waitFor({ state: 'detached' })
  assert.equal(await sample.evaluate(node => document.activeElement === node), true)
  await sample.click()
  await workspace.getByRole('heading', { name: format.format(today), exact: true }).click()
  await editor.waitFor({ state: 'detached' })
  await sample.click()
  if (captures) await page.screenshot({ path: join(captures, 'quick-edit-electron.png'), animations: 'disabled' })
  const savedTitle = 'FBLA calendar verification shift'
  const start = editor.getByLabel('Starts time', { exact: true })
  const end = editor.getByLabel('Ends time', { exact: true })
  const changeTimes = await start.evaluate(node => !node.readOnly)
  let newStart
  if (changeTimes) {
    const dateTrigger = editor.getByRole('button', { name: /^Starts date / })
    await dateTrigger.click()
    const calendar = editor.getByRole('dialog', { name: 'Starts date: choose a date' })
    await calendar.getByRole('grid').waitFor()
    assert.equal(await calendar.getByRole('columnheader').first().textContent(), 'Mo')
    const selected = calendar.locator('td[aria-selected="true"] button')
    await selected.press('ArrowRight')
    assert.equal(await selected.evaluate(node => node !== document.activeElement), true)
    if (captures) await page.screenshot({ path: join(captures, 'custom-calendar-electron.png'), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await calendar.waitFor({ state: 'detached' })
    assert.equal(await dateTrigger.evaluate(node => node === document.activeElement), true)
    assert.equal(await editor.isVisible(), true, 'Escape closes only the nested Ovelle calendar')
    assert.equal(await editor.locator('input[type="datetime-local"],input[type="date"],input[type="time"]').count(), 0)
    const originalEnd = await end.inputValue()
    await end.fill('24:00')
    assert.equal(await end.getAttribute('aria-invalid'), 'true')
    const timeFormatError = editor.getByText('Choose a valid end date and time, such as 17:00.', { exact: true })
    assert.ok((await end.getAttribute('aria-describedby')).split(' ').includes(await timeFormatError.getAttribute('id')))
    await end.fill(await start.inputValue())
    assert.equal(await end.getAttribute('aria-invalid'), 'true')
    const timeOrderError = editor.getByText('End must be after the start.', { exact: true })
    assert.ok((await end.getAttribute('aria-describedby')).split(' ').includes(await timeOrderError.getAttribute('id')))
    assert.equal(await editor.getByRole('button', { name: 'Save changes', exact: true }).isDisabled(), true)
    await end.fill(originalEnd)
    const fifteenMinutesLater = value => {
      const date = new Date(new Date(`2026-01-01T${value}`).getTime() + 15 * 60000)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(11, 16)
    }
    newStart = fifteenMinutesLater(await start.inputValue())
    await start.fill(newStart)
    await end.fill(fifteenMinutesLater(await end.inputValue()))
  }
  await title.fill(savedTitle)
  await editor.getByRole('button', { name: 'Save changes', exact: true }).click()
  await grid.getByRole('button', { name: new RegExp(savedTitle) }).waitFor()
  await page.getByText('Shift updated', { exact: true }).waitFor()

  const newEditor = page.getByRole('dialog', { name: 'New shift', exact: true })
  const newTitle = newEditor.getByLabel('Shift title')
  const create = newEditor.getByRole('button', { name: 'Create draft', exact: true })
  const emptyDay = grid.locator('td:not([data-outside]):not(:has(.schedule-entry))').first()
  const emptyDayAdd = emptyDay.getByRole('button', { name: /^Add shift on / })
  await emptyDayAdd.click()
  await newTitle.waitFor()
  assert.equal(await newTitle.evaluate(node => node === document.activeElement), true)
  assert.equal(await newTitle.getAttribute('aria-required'), 'true')
  const requiredTitle = newEditor.getByText('A title is required.', { exact: true })
  await requiredTitle.waitFor()
  await newTitle.press('Tab')
  assert.equal(await newTitle.getAttribute('aria-invalid'), 'true')
  assert.equal(await newTitle.getAttribute('aria-describedby'), await requiredTitle.getAttribute('id'))
  assert.equal(await create.isDisabled(), true)
  await newTitle.fill('Cancelled calendar draft')
  assert.equal(await newTitle.getAttribute('aria-invalid'), null)
  assert.equal(await create.isEnabled(), true)
  await page.keyboard.press('Escape')
  await newEditor.waitFor({ state: 'detached' })
  assert.equal(await emptyDayAdd.evaluate(node => node === document.activeElement), true)
  assert.equal(await grid.getByRole('button', { name: /Cancelled calendar draft/ }).count(), 0)

  // Use fixed dates for lookup after the previously empty cell gets its first chip.
  const emptyDate = await emptyDay.locator('time').getAttribute('datetime')
  const filledDate = await grid.locator('td:has(.schedule-entry)').filter({
    has: page.getByRole('button', { name: new RegExp(savedTitle) }),
  }).locator('time').getAttribute('datetime')
  const localDateLabel = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })
  for (const [date, newName, expectedOriginal] of [
    [emptyDate, 'Draft from empty day', false],
    [filledDate, 'Draft from filled day', true],
  ]) {
    const cell = grid.locator(`td:has(time[datetime="${date}"])`)
    const add = cell.getByRole('button', { name: /^Add shift on / })
    await add.click({ position: { x: 12, y: 12 } })
    await newTitle.waitFor()
    assert.equal(await newTitle.inputValue(), '')
    const label = localDateLabel.format(new Date(`${date}T12:00`))
    for (const field of ['Starts', 'Ends']) {
      const trigger = newEditor.getByRole('button', { name: new RegExp(`^${field} date `) })
      assert.ok((await trigger.textContent()).includes(label), `Prefilled ${field.toLowerCase()} on the selected date`)
    }
    assert.equal(await newEditor.getByLabel('Starts time', { exact: true }).inputValue(), '09:00')
    assert.equal(await newEditor.getByLabel('Ends time', { exact: true }).inputValue(), '10:00')
    assert.equal(await newEditor.getByLabel('Volunteer capacity').inputValue(), '1')
    if (captures) await page.screenshot({ path: join(captures, expectedOriginal ? 'new-shift-filled-electron.png' : 'new-shift-empty-electron.png'), animations: 'disabled' })
    await newTitle.fill(newName)
    await create.click()
    await newEditor.waitFor({ state: 'detached' })
    const draftChip = cell.getByRole('button', { name: new RegExp(newName) })
    await draftChip.waitFor()
    assert.equal(await draftChip.getAttribute('data-status'), 'draft')
    assert.equal(await cell.getByRole('button', { name: new RegExp(savedTitle) }).count(), expectedOriginal ? 1 : 0)
    await page.getByText('Shift draft created', { exact: true }).waitFor()
    await draftChip.click()
    await editor.getByRole('button', { name: 'Roles', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await editor.waitFor({ state: 'detached' })
  }

  await page.setViewportSize({ width: 360, height: 640 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await workspace.getByRole('button', { name: 'Agenda', exact: true }).click()
  await workspace.getByRole('button', { name: savedTitle, exact: true }).click()
  assert.equal(await panel.evaluate(node => getComputedStyle(node).transitionDuration), '0s')
  assert.equal(await title.inputValue(), savedTitle, 'The saved edit is returned by the local workflow and visible in Agenda')
  if (newStart) assert.equal(await start.inputValue(), newStart, 'The edited start time is persisted')
  const popoverBounds = await editor.boundingBox()
  assert.ok(popoverBounds.x >= 0 && popoverBounds.x + popoverBounds.width <= 360)
  assert.ok(popoverBounds.y >= 0 && popoverBounds.y + popoverBounds.height <= 640)
  if (captures) await page.screenshot({ path: join(captures, 'quick-edit-compact-electron.png'), animations: 'disabled' })
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.setViewportSize({ width: 1100, height: 760 })
  await workspace.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Giving', exact: true }).click()
  await workspace.getByRole('heading', { name: 'Funds', exact: true }).waitFor()
  assert.equal(await workspace.getByRole('list', { name: 'Funds', exact: true }).getByRole('listitem').count(), 2)
  if (captures) await page.screenshot({ path: join(captures, 'giving-electron.png'), animations: 'disabled' })
  const gifts = workspace.getByRole('list', { name: 'Donations', exact: true })
  assert.equal(await gifts.getByRole('listitem').count(), 4)
  const giftFilters = workspace.getByRole('group', { name: 'Filter donations' })
  await giftFilters.getByRole('button', { name: 'Pledged', exact: true }).click()
  assert.equal(await gifts.getByRole('listitem').count(), 1)
  assert.equal(await gifts.getByText('Riverbend Book Club', { exact: true }).count(), 1)
  await giftFilters.getByRole('button', { name: 'All', exact: true }).click()
  await workspace.getByRole('button', { name: 'Add donation' }).click()
  const donation = page.getByRole('dialog', { name: 'Add donation' })
  const amountBounds = await donation.getByLabel('Amount (USD)').locator('..').boundingBox()
  const dateBounds = await donation.getByRole('button', { name: /Gift date/ }).boundingBox()
  assert.ok(amountBounds && dateBounds && Math.abs(amountBounds.y - dateBounds.y) <= 2, 'Donation amount and date controls align')
  if (captures) await page.screenshot({ path: join(captures, 'giving-dialog-electron.png'), animations: 'disabled' })
  await donation.getByLabel('Donor or organization').fill('Test donor')
  await donation.getByLabel('Fund', { exact: true }).fill('Community Pantry')
  await donation.getByLabel('Amount (USD)').fill('42.50')
  await donation.getByRole('combobox', { name: 'Frequency' }).click()
  await donation.getByRole('option', { name: 'Custom schedule' }).click()
  await donation.getByLabel('Repeat every').fill('3')
  await donation.getByRole('combobox', { name: 'Interval' }).click()
  await donation.getByRole('option', { name: 'Months' }).click()
  await donation.getByRole('button', { name: 'Save donation' }).click()
  await donation.waitFor({ state: 'detached' })
  await gifts.getByText('Test donor', { exact: true }).waitFor()
  assert.match(await gifts.innerText(), /Every 3 months/)
  assert.equal(await workspace.getByText('$225.00', { exact: true }).count(), 1, 'Future schedules do not increase received totals')
  await gifts.getByRole('listitem').filter({hasText:'Test donor'}).getByRole('button',{name:'End schedule'}).click()
  const endSchedule=page.getByRole('dialog',{name:'End schedule'})
  await endSchedule.getByText(/does not cancel a payment at an external provider/).waitFor()
  await endSchedule.getByRole('button',{name:'End schedule',exact:true}).click()
  await endSchedule.waitFor({state:'detached'})
  await gifts.getByRole('listitem').filter({hasText:'Test donor'}).getByText('ended',{exact:true}).waitFor()
  assert.match(await gifts.getByRole('listitem').filter({hasText:'Test donor'}).innerText(),/Ended/)
  await workspace.getByRole('button', { name: 'Add donation' }).click()
  const monthly = page.getByRole('dialog', { name: 'Add donation' })
  await monthly.getByLabel('Donor or organization').fill('Monthly donor')
  await monthly.getByLabel('Fund', { exact: true }).fill('Community Pantry')
  await monthly.getByLabel('Amount (USD)').fill('25.00')
  await monthly.getByRole('combobox', { name: 'Frequency' }).click()
  await monthly.getByRole('option', { name: 'Monthly', exact: true }).click()
  await monthly.getByText(/Ovelle will not charge a payment method/).waitFor()
  await monthly.getByRole('button', { name: 'Save donation' }).click()
  await monthly.waitFor({ state: 'detached' })
  const monthlyRow = gifts.getByRole('listitem').filter({ hasText: 'Monthly donor' })
  await monthlyRow.waitFor()
  assert.match(await monthlyRow.innerText(), /Monthly/)
  assert.equal(await workspace.getByText('$225.00', { exact: true }).count(), 1, 'Monthly commitments do not increase received totals')
  await giftFilters.getByRole('button', { name: 'Received', exact: true }).click()
  assert.equal(await gifts.getByText('Monthly donor', { exact: true }).count(), 0)
  await giftFilters.getByRole('button', { name: 'Scheduled', exact: true }).click()
  await gifts.getByText('Monthly donor', { exact: true }).waitFor()
  await giftFilters.getByRole('button', { name: 'All', exact: true }).click()
  await workspace.getByRole('button', { name: 'External connections', exact: true }).click()
  await workspace.getByText('Square (test authenticated)', { exact: true }).waitFor()
  await workspace.getByText('Stripe', { exact: true }).waitFor()
  assert.equal(await workspace.getByText('JustGiving', { exact: true }).count(), 0)
  if (captures) await page.screenshot({ path: join(captures, 'giving-sources-electron.png'), animations: 'disabled' })
  await workspace.getByRole('listitem').filter({ hasText: 'Square' }).getByRole('button', { name: 'Review connection' }).click()
  const connection = page.getByRole('dialog', { name: 'Connect Square' })
  if (captures) await page.screenshot({ path: join(captures, 'giving-connections-electron.png'), animations: 'disabled' })
  await connection.getByText('Information requested').waitFor()
  await connection.getByText('This is a sample connection. No Square account is connected.').waitFor()
  assert.equal(await connection.getByRole('button', { name: 'Connect', exact: true }).count(), 0)
  await connection.getByRole('button', { name: 'Close', exact: true }).last().click()
  await workspace.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Volunteers', exact: true }).click()
  const directory = workspace.getByRole('list', { name: 'Volunteer directory' })
  for (const person of ['Amara Brooks', 'Mateo Rivera', 'Priya Shah', 'Jordan Ellis', 'Sofia Nguyen', 'Noah Williams']) {
    await directory.getByText(person, { exact: true }).waitFor()
  }
  assert.equal(await directory.getByRole('listitem').count(), 73, 'Demo directory has 73 volunteers')
  assert.equal(await workspace.getByRole('navigation', { name: 'Volunteers views' }).count(), 0)
  assert.equal(await workspace.getByRole('button', { name: /Readiness for/ }).count(), 0)
  await workspace.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Service hours' }).click()
  const reports = workspace.getByRole('button', { name: 'Reports', exact: true })
  await reports.focus()
  await reports.press('Enter')
  await workspace.getByRole('heading', { name: 'Participation summary' }).waitFor()
  await page.setViewportSize({ width: 1100, height: 760 })
  const sampleExit = workspace.locator('header.workflow-topbar').getByRole('button', { name: 'Exit sample workspace' })
  const questions = workspace.getByRole('region', { name: 'Participation questions' })
  const summarize = questions.getByRole('button', { name: 'Summarize attendance' })
  await summarize.focus()
  // Put the focused question at the fold so the answer starts out below it.
  await summarize.evaluate(button => scrollBy(0, button.getBoundingClientRect().bottom - innerHeight + 5))
  await page.keyboard.press('Enter')
  const answer = questions.getByRole('status', { name: 'Participation answer' })
  await answer.getByText(/confirmed assignments attended across .* published shifts/).waitFor()
  assert.ok(await answer.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    return bounds.top >= 0 && bounds.bottom <= innerHeight + 1
  }),
    'The keyboard-triggered report answer is fully revealed at 1100×760')
  assert.equal(await summarize.evaluate(button => button === document.activeElement), true, 'Revealing the answer keeps focus on its question')
  const [exitBounds, questionBounds] = await Promise.all([sampleExit.boundingBox(), summarize.boundingBox()])
  assert.ok(exitBounds && questionBounds && exitBounds.y + exitBounds.height <= questionBounds.y,
    'The sample Exit stays above the focused report question at the fold')
  const totals = workspace.getByRole('term').filter({ hasText: 'Attendance' })
  const attendance = await totals.evaluate(node => node.nextElementSibling?.textContent)
  assert.ok(attendance && (await answer.textContent()).includes(attendance), 'The offline answer agrees with displayed report attendance')
  await answer.evaluate(element => element.scrollIntoView({ block: 'center' }))
  const followUpQuestion = questions.getByRole('button', { name: 'Explain follow-up' })
  await followUpQuestion.focus()
  const answerScroll = await page.evaluate(() => scrollY)
  await page.keyboard.press('Enter')
  await answer.getByText(/^(Start with |No follow-up is flagged)/).waitFor()
  assert.equal(await page.evaluate(() => scrollY), answerScroll, 'An already-visible answer does not move the viewport')
  assert.equal(await questions.getByRole('button', { name: 'Ask AI to prioritize' }).count(), 0)
  const table = workspace.getByRole('table', { name: 'Participation by shift' })
  assert.ok(await table.getByRole('row').count() > 1, 'The sample report displays saved shift totals')
  const dayPicker = workspace.getByRole('button', { name: /^From/ })
  await dayPicker.focus()
  await dayPicker.press('Enter')
  const calendar = workspace.getByRole('dialog', { name: 'From: choose a date' })
  await calendar.waitFor()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await calendar.waitFor({ state: 'detached' })
  assert.equal(await dayPicker.evaluate(control => document.activeElement === control), true, 'Date selection returns focus')
  const attention = workspace.getByRole('button', { name: /attention/i })
  for (const [width, height] of [[1100, 760], [640, 480]]) {
    await page.setViewportSize({ width, height })
    await attention.scrollIntoViewIfNeeded()
    assert.ok(await sampleExit.evaluate(button => {
      const bounds = button.getBoundingClientRect()
      const header = button.closest('header').getBoundingClientRect()
      return bounds.top >= header.top && bounds.bottom <= header.bottom && bounds.left >= 0 && bounds.right <= innerWidth
    }), `The sample Exit stays inside the visible header at ${width}×${height}`)
    await attention.focus()
    const textFits = await attention.evaluate(button => {
      const surface = button.firstElementChild
      const label = surface.lastElementChild
      const range = document.createRange()
      range.selectNodeContents(label)
      const lines = [...range.getClientRects()]
      const bounds = surface.getBoundingClientRect()
      return button === document.activeElement && lines.length === 1 && lines.every(line =>
        line.top >= bounds.top && line.bottom <= bounds.bottom &&
        line.left >= bounds.left && line.right <= bounds.right)
    })
    assert.ok(textFits, `The focused attention filter fits inside its button at ${width}×${height}`)
    if (captures) await page.screenshot({ path: join(captures, `report-filter-${width}x${height}-electron.png`), animations: 'disabled' })
  }
  await attention.press('Enter')
  await workspace.getByRole('heading', { name: 'Shifts needing attention' }).waitFor()
  await page.setViewportSize({ width: 1100, height: 760 })
  for (const row of (await table.getByRole('row').all()).slice(1)) {
    assert.notEqual(await row.getByRole('cell').last().textContent(), 'None', 'Follow-up rows have a recorded condition')
  }
  const reportCsv = join(userData, 'sample-participation.csv')
  await app.evaluate(({ session }, path) => {
    session.defaultSession.once('will-download', (_event, item) => {
      item.setSavePath(path)
      item.once('done', (_finished, state) => { globalThis.reportDownloadState = state })
    })
  }, reportCsv)
  await workspace.getByRole('button', { name: 'Download CSV' }).press('Enter')
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && !await app.evaluate(() => globalThis.reportDownloadState)) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(await app.evaluate(() => globalThis.reportDownloadState), 'completed')
  const csv = await readFile(reportCsv, 'utf8')
  assert.match(csv, /"Needs attention"/)
  assert.match(csv, /"Date range totals"/)
  assert.doesNotMatch(csv, /Aaliyah Carter/, 'Exports contain shift totals without volunteer names')
  await workspace.getByRole('button', { name: 'Follow-up', exact: true }).click()
  await workspace.getByRole('heading', { name: 'Awaiting clarification' }).waitFor()
  await workspace.getByRole('listitem').nth(4).waitFor()
  await workspace.getByRole('button', { name: 'Pending', exact: true }).click()
  const pending = seeded.submissions.find(record => record.name === 'Aaliyah Carter' && record.title === 'Pantry Packing' && record.state === 'pending')
  assert.ok(pending, 'Aaliyah Carter has a pending Pantry Packing submission')
  const detail = workspace.locator('.workspace-hours-detail')
  const fact = label => detail.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) })
  const attendanceText = ({ startAt, endAt }) => page.evaluate(({ startAt, endAt }) =>
    `${new Date(startAt).toLocaleString()} – ${new Date(endAt).toLocaleString()}`, { startAt, endAt })
  const pendingAttendance = await attendanceText(pending)
  await workspace.locator('.workspace-record-list').getByRole('button', { name: 'Aaliyah Carter', exact: true }).click()
  await detail.getByRole('button', { name: 'Pantry Packing', exact: true }).waitFor()
  await fact('Recorded attendance').getByText(pendingAttendance, { exact: true }).waitFor()
  await fact('Reported interval').getByText(pendingAttendance, { exact: true }).waitFor()
  await fact('Unpaid break').getByText('15 min', { exact: true }).waitFor()
  await fact('Submitted').getByText('2 h 45 min', { exact: true }).waitFor()
  await fact('Approved').getByText('—', { exact: true }).waitFor()
  await detail.getByRole('button', { name: 'Approve hours', exact: true }).click()
  await workspace.getByRole('button', { name: 'Confirm approval', exact: true }).click()
  await workspace.getByRole('heading', { name: 'Approved submissions' }).waitFor()
  await detail.getByRole('button', { name: 'Pantry Packing', exact: true }).waitFor()
  await fact('Recorded attendance').getByText(pendingAttendance, { exact: true }).waitFor()
  await fact('Approved').getByText('2 h 45 min', { exact: true }).waitFor()
  await detail.getByRole('button', { name: 'Aaliyah Carter', exact: true }).click()
  await workspace.getByRole('heading', { name: 'Approved service history' }).waitFor()
  const approvedRow = workspace.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Pantry Packing', exact: true }) })
  await approvedRow.getByText('2 h 45 min', { exact: true }).waitFor()
  await approvedRow.getByRole('button', { name: 'Open hours', exact: true }).click()
  await workspace.getByRole('button', { name: 'Approved', exact: true }).click()
  await workspace.locator('.workspace-record-list').getByRole('button', { name: 'Amara Brooks', exact: true }).click()
  await fact('Recorded attendance').getByText(await attendanceText(historical), { exact: true }).waitFor()
  await fact('Approved').getByText('2 h 45 min', { exact: true }).waitFor()
  await workspace.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Schedule', exact: true }).click()
  await workspace.getByRole('button', { name: 'Month', exact: true }).click()
  await workspace.locator('.schedule-month-toolbar').getByRole('button', { name: 'Today', exact: true }).click()
  await workspace.getByRole('button', { name: 'Next month', exact: true }).click()
  await grid.locator('td:not([data-outside])').first().getByRole('button', { name: /^Add shift on / }).click({ position: { x: 12, y: 12 } })
  await newTitle.fill('Weekly calendar shift')
  await newEditor.getByLabel('Weekly occurrences').fill('3')
  await newEditor.getByRole('button', { name: 'Create weekly drafts', exact: true }).click()
  await workspace.getByText('3 weekly drafts created', { exact: true }).waitFor()
  const repeating = grid.getByRole('button', { name: /Weekly calendar shift/ })
  await repeating.nth(2).waitFor()
  assert.equal(await repeating.count(), 3)
  await repeating.nth(1).click()
  await editor.getByLabel('Starts time', { exact: true }).fill('09:30')
  await editor.getByLabel('Ends time', { exact: true }).fill('10:30')
  await editor.getByRole('button', { name: 'Save times for this and later drafts', exact: true }).click()
  await workspace.getByText('2 weekly drafts updated', { exact: true }).waitFor()
  for (const [index, expectedStart] of [[0, '09:00'], [1, '09:30'], [2, '09:30']]) {
    await repeating.nth(index).click()
    assert.equal(await editor.getByLabel('Starts time', { exact: true }).inputValue(), expectedStart)
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  }
  await sampleExit.focus()
  await page.keyboard.press('Enter')
  await toggle.waitFor()
  assert.equal(await page.getByLabel('Organization name').inputValue(), 'Keep this draft')
  await assert.rejects(page.evaluate(() => window.ovelleDemo.request({ operation: 'organizations' })), /Sample workspace is closed/)
  const realStatus = await page.evaluate(() => window.ovelleWorkflow.status())
  assert.equal(realStatus.signedIn, false)
  assert.equal(realStatus.guestAvailable, false)
  await assert.rejects(access(join(userData, 'guest-workspace.sqlite')), { code: 'ENOENT' })
  assert.deepEqual(await app.evaluate(() => globalThis.sampleNetworkAttempts), [],
    'The sample journey, including the isolated sign-in window, attempts no HTTP(S) requests')
  console.log('sample workspace passed in Electron: paced setup, cancelable cover drag and saved image, click cancellation, centered username dialog, 93 historical attendance intervals, pending approval and service history, populated views, month navigation, keyboard quick-edit, saved shifts in Calendar and Agenda, single and weekly draft creation, future series reschedule, offline data isolation, and zero observed HTTP(S) attempts.')
} finally {
  await app.close()
  await rm(userData, { recursive: true, force: true })
}
