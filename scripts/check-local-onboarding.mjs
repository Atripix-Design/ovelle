import assert from 'node:assert/strict'
import { access, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { _electron } from 'playwright'

const packagedBinary = process.env.OVELLE_PACKAGED_DESKTOP_BINARY
const binary = packagedBinary || process.env.OVELLE_ELECTRON_BINARY || createRequire(import.meta.url)('electron')
const userData = await mkdtemp(join(tmpdir(), 'ovelle-guest-e2e-'))
const skipData = await mkdtemp(join(tmpdir(), 'ovelle-guest-skip-'))
let app
try {
  async function launch(dataDir = userData) {
    // Isolated CI containers expose only 64 MiB of /dev/shm; keep the full
    // image upload test while letting Chromium use its temporary directory.
    app = await _electron.launch({ executablePath: binary, args: [...(packagedBinary ? [] : [join(process.cwd(), 'apps/desktop/out/main/index.js')]), `--user-data-dir=${dataDir}`, '--no-sandbox', '--disable-dev-shm-usage'] })
    assert.equal(await app.evaluate(({ app }) => app.commandLine.hasSwitch('disable-dev-shm-usage')), true)
    const page = await app.firstWindow()
    page.on('pageerror', error => console.error('Renderer:', error))
    await app.evaluate(() => { globalThis.fetch = async () => { throw new Error('Network disabled for guest test') } })
    await page.route('https://photon.komoot.io/**', route => route.abort())
    return page
  }
  let page = await launch()
  await page.getByRole('heading', { name: 'Create your organization' }).waitFor()
  await page.getByLabel('Organization name').fill('Local Harbor')
  await page.getByLabel('Organization contact email').fill('team@example.org')
  await page.getByLabel('Home office address').fill('1 Main Street, Tampa')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByLabel('Program title').fill('Community Pantry')
  await page.getByLabel('Event address').fill('2 Event Street, Tampa')
  await page.getByLabel('Description').fill('Bad\u0001description')
  await page.getByRole('button', { name: 'Review details' }).click()
  await page.getByRole('alert').filter({ hasText: 'Remove unsupported control characters' }).waitFor()
  assert.equal(await page.getByLabel('Description').getAttribute('aria-invalid'), 'true')
  await page.getByLabel('Description').fill('Bring your neighbors')
  await page.getByText('Drag and drop a file', { exact: true }).waitFor()
  await page.locator('.ov-file-upload__drop').evaluate(element => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['a'], 'one.png', { type: 'image/png' }))
    transfer.items.add(new File(['b'], 'two.png', { type: 'image/png' }))
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await page.getByRole('alert').filter({ hasText: 'Drop one image at a time.' }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Review details' }).isDisabled(), true)
  await page.getByRole('button', { name: 'Clear upload error' }).click()
  await page.locator('.ov-file-upload__drop').evaluate(element => {
    const transfer = new DataTransfer()
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='), character => character.charCodeAt(0))
    transfer.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
    element.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer: transfer }))
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  })
  await page.getByText('dropped.png', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Remove banner' }).click()
  await page.getByText('Drag and drop a file', { exact: true }).waitFor()
  // A 1 MiB JPEG has a one-byte longer data URL prefix than PNG; it must
  // still fit the backend's encoded limit before the user can advance.
  const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#80a0b0' } }).jpeg().toBuffer()
  const boundaryImage = Buffer.concat([jpeg, Buffer.alloc(1024 * 1024 - jpeg.length)])
  await page.getByLabel('Banner image').setInputFiles({ name: 'boundary.jpg', mimeType: 'image/jpeg', buffer: boundaryImage })
  await page.getByText('boundary.jpg', { exact: true }).waitFor()
  const boundaryUrl = await page.locator('.organization-setup__preview-image img').getAttribute('src')
  assert.ok(boundaryUrl.length <= 1_398_126)
  await page.getByRole('button', { name: 'Remove banner' }).click()
  const largeImage = await sharp(randomBytes(1200 * 1200 * 3), { raw: { width: 1200, height: 1200, channels: 3 } }).png().toBuffer()
  assert.ok(largeImage.length > 1024 * 1024)
  await page.getByLabel('Banner image').setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: largeImage })
  await page.getByText('large.png', { exact: true }).waitFor()
  assert.match(await page.locator('.organization-setup__preview-image img').getAttribute('src'), /^data:image\/webp;base64,/)
  await page.getByRole('button', { name: 'Remove banner' }).click()
  await page.getByLabel('Banner image').setInputFiles({ name: 'boundary.jpg', mimeType: 'image/jpeg', buffer: boundaryImage })
  await page.getByText('boundary.jpg', { exact: true }).waitFor()
  if (process.env.OVELLE_ONBOARDING_SCREENSHOT) {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.screenshot({ path: process.env.OVELLE_ONBOARDING_SCREENSHOT })
    await page.setViewportSize({ width: 1100, height: 760 })
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const art = page.locator('.organization-setup__art')
  const ribbons = art.locator('.organization-setup__tide')
  const review = page.getByRole('button', { name: 'Review details' })
  await review.scrollIntoViewIfNeeded()
  const eventWave = await art.locator('.organization-setup__wave').boundingBox()
  const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth)
  assert.ok(Math.abs((await art.boundingBox()).x - viewportWidth / 2) < 1, 'Event art clips at the center of the screen')
  assert.ok(eventWave.width > viewportWidth * .8, 'The right half shows a crop of the full-size wave')
  const drift = await ribbons.first().evaluateHandle(ribbon => ribbon.getAnimations()[0])
  // Sample one shared clock, including each entrance delay, without relying on runner frame rate.
  const pauseEntrance = await page.addStyleTag({ content:
    '[data-account-review] :is(.organization-setup__wave, .ov-workspace-folio), [data-account-review] .organization-setup__art::before { animation-play-state: paused !important; }' })
  await review.click()
  assert.equal(await page.getByText('Device time zone').count(), 0)
  assert.ok(await ribbons.first().evaluate((ribbon, original) => ribbon.getAnimations().includes(original), drift), 'The original ribbon drift continues onto the account step')
  await drift.dispose()
  const [firstPose, circleLead, finalPose] = await art.evaluate(backdrop => {
    const sheet = document.querySelector('.ov-workspace-folio')
    const wave = backdrop.querySelector('.organization-setup__wave')
    const entrances = [backdrop, sheet].flatMap(element => element.getAnimations({ subtree: true }))
      .filter(animation => animation.playState === 'paused' && animation.effect.getTiming().iterations === 1)
    return [0, 500, 2300].map(time => {
      for (const animation of entrances) animation.currentTime = time
      const orb = getComputedStyle(backdrop, '::before')
      return { alpha: Number(orb.opacity), orbX: new DOMMatrix(orb.transform).m41,
        sheetAlpha: Number(getComputedStyle(sheet).opacity), sheetX: sheet.getBoundingClientRect().left,
        wave: wave.getBoundingClientRect().toJSON(), waveAlpha: Number(getComputedStyle(wave).opacity) }
    })
  })
  for (const edge of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(firstPose.wave[edge] - eventWave[edge]) < 1, `Wave begins at its event-step ${edge}`)
  }
  assert.equal(firstPose.waveAlpha, 1, 'Wave carries through at full opacity')
  assert.ok(firstPose.wave.x > circleLead.wave.x && circleLead.wave.x > finalPose.wave.x && finalPose.wave.x <= 0, 'Wave travels continuously into the left half')
  assert.ok(circleLead.alpha > .3 && circleLead.sheetAlpha === 0, 'Blue circle becomes visible before the glass starts to enter')
  assert.ok(finalPose.alpha - firstPose.alpha > .8 && firstPose.orbX - finalPose.orbX > 50, 'Blue orb travels into view while gaining opacity')
  assert.ok(firstPose.sheetX - finalPose.sheetX > 50, 'Glass panel travels into its resting place')
  await pauseEntrance.evaluate(style => style.remove())
  assert.equal(await ribbons.count(), 3)
  assert.equal(await art.getAttribute('aria-hidden'), 'true')
  assert.equal(await ribbons.first().evaluate(ribbon => getComputedStyle(ribbon).pointerEvents), 'none')
  const firstTransform = await ribbons.first().evaluate(ribbon => getComputedStyle(ribbon).transform)
  await page.waitForFunction(previous => getComputedStyle(document.querySelector('.organization-setup__tide')).transform !== previous, firstTransform)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.deepEqual(await ribbons.evaluateAll(layers => layers.map(layer => getComputedStyle(layer).animationPlayState)), ['paused', 'paused', 'paused'])
  if (process.env.OVELLE_ACCOUNT_SCREENSHOT) {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.screenshot({ path: process.env.OVELLE_ACCOUNT_SCREENSHOT })
  }
  // The account wave must paint outside the glass panel at both sizes, even with motion paused.
  for (const [width, height, clip] of [
    [1100, 760, { x: 0, y: 500, width: 465, height: 260 }],
    [390, 780, { x: 0, y: 220, width: 360, height: 200 }],
  ]) {
    await page.setViewportSize({ width, height })
    const region = { clip }
    const wave = art.locator('.organization-setup__wave')
    const visible = await page.screenshot(region)
    await wave.evaluate(layer => { layer.style.visibility = 'hidden' })
    const hidden = await page.screenshot(region)
    await wave.evaluate(layer => { layer.style.removeProperty('visibility') })
    const difference = await sharp(visible).composite([{ input: hidden, blend: 'difference' }]).png().toBuffer()
    const { channels } = await sharp(difference).stats()
    assert.ok(channels[0].mean > 1, `Account wave barely visible at ${width}px: ${channels[0].mean}`)
  }
  await page.setViewportSize({ width: 1100, height: 760 })
  await page.emulateMedia({ reducedMotion: null })
  await page.getByRole('button', { name: 'Continue as a guest' }).click()
  await page.getByText('Bring your neighbors', { exact: true }).waitFor({ timeout: 15000 })
  assert.equal(await page.getByText('2 Event Street, Tampa', { exact: true }).count(), 1)
  assert.equal(await page.locator('.onboarding-event-card img').count(), 1)
  await app.close(); app = undefined
  page = await launch()
  await page.getByRole('button', { name: 'Exit guest workspace' }).waitFor({ timeout: 15000 })
  assert.ok(await page.getByText('Local Harbor').count())
  await page.getByText('Bring your neighbors', { exact: true }).waitFor({ timeout: 5000 })
  // Navigate real renderer views backed by the local database, not fixtures.
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Volunteers' }).click()
  await page.getByText('No volunteers yet', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'New volunteer' }).click()
  await page.getByLabel('Volunteer name').fill('Local Volunteer')
  await page.getByRole('button', { name: 'Search existing volunteers' }).click()
  await page.getByText('No matches found in this scope.').waitFor()
  await page.getByRole('button', { name: 'Review new volunteer' }).click()
  await page.getByRole('button', { name: 'Confirm new volunteer' }).click()
  await page.getByRole('list', { name: 'Volunteer directory' }).getByText('Local Volunteer').waitFor()
  await page.getByRole('button', { name: 'Readiness', exact: true }).click()
  await page.getByText('No readiness cases', { exact: true }).waitFor()
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Service hours' }).click()
  await page.getByText('No submitted hours', { exact: true }).waitFor()
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Schedule' }).click()
  await page.getByText('Bring your neighbors', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Add date and time' }).click()
  const start = new Date(Date.now() + 3_600_000), end = new Date(start.getTime() + 3_600_000)
  const localDate = date => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  await page.getByLabel('Start', { exact: true }).fill(localDate(start))
  await page.getByLabel('End', { exact: true }).fill(localDate(end))
  await page.getByRole('button', { name: 'Create draft', exact: true }).click()
  await page.getByText('Draft created. Select it below to add roles.').waitFor()
  const savedEvent = await page.evaluate(async () => {
    const api = window.ovelleWorkflow
    const organization = (await api.request({ operation: 'organizations' })).organizations[0]
    const program = (await api.request({ operation: 'programs', organizationId: organization.id })).programs[0]
    const locations = (await api.request({ operation: 'locations', organizationId: organization.id, programId: program.id })).locations
    const location = locations.find(item => item.name === '2 Event Street, Tampa')
    const scope = { organizationId: organization.id, programId: program.id, locationId: location.id }
    const schedule = await api.request({ operation: 'schedule', ...scope, from: Date.now(), until: Date.now() + 86400000 })
    return api.request({ operation: 'occurrence', ...scope, occurrenceId: schedule.occurrences[0].id })
  })
  assert.equal(savedEvent.occurrence.eventDescription, 'Bring your neighbors')
  assert.match(savedEvent.occurrence.eventBanner, /^data:image\/webp;base64,/)
  assert.equal(savedEvent.occurrence.eventAddress, '2 Event Street, Tampa')
  await page.getByRole('button', { name: 'Exit guest workspace' }).click()
  await page.getByRole('heading', { name: 'Create your organization' }).waitFor()
  await page.getByLabel('Organization name').fill('Unsaved new details')
  await page.getByLabel('Organization contact email').fill('other@example.org')
  await page.getByLabel('Home office address').fill('4 Other Street')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Skip', exact: true }).click()
  await page.getByText(/opens the existing guest workspace/).waitFor()
  await page.getByRole('button', { name: 'Continue as a guest' }).click()
  await page.getByText('Local Harbor', { exact: true }).first().waitFor()
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Volunteers' }).click()
  await page.getByRole('list', { name: 'Volunteer directory' }).getByText('Local Volunteer').waitFor()
  await app.close(); app = undefined
  page = await launch(skipData)
  await page.getByRole('heading', { name: 'Create your organization' }).waitFor()
  await page.getByLabel('Organization name').fill('Skipped Group')
  await page.getByLabel('Organization contact email').fill('skip@example.org')
  await page.getByLabel('Home office address').fill('3 Main Street')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Skip', exact: true }).click()
  await page.getByRole('button', { name: 'Continue as a guest' }).click()
  await page.getByRole('button', { name: 'Exit guest workspace' }).waitFor()
  await page.getByRole('button', { name: 'Schedule', exact: true }).click()
  await page.getByLabel('Program title').fill('Added later')
  await page.getByRole('button', { name: 'Add program' }).click()
  await page.getByRole('option', { name: 'Added later' }).waitFor({ state: 'attached' })
  await page.getByLabel('Service location name').fill('Event venue')
  await page.getByRole('button', { name: 'Add location' }).click()
  await page.getByRole('option', { name: 'Event venue' }).waitFor({ state: 'attached' })
  // A guest can leave the app open beyond the hosted session ceiling. Concurrent
  // renderer requests must share one local renewal without losing the workspace.
  await app.evaluate(() => { const realNow = Date.now; Date.now = () => realNow() + 12 * 60 * 60 * 1000 + 5000 })
  const renewed = await page.evaluate(async () => Promise.all(Array.from({ length: 20 }, (_, index) =>
    index % 2 ? window.ovelleWorkflow.status() : window.ovelleWorkflow.request({ operation: 'organizations' }))))
  for (const result of renewed) assert.ok(result.guest === true || result.organizations?.some(item => item.name === 'Skipped Group'))
  await app.evaluate(() => { const previousNow = Date.now; Date.now = () => previousNow() + 12 * 60 * 60 * 1000 + 5000 })
  const switchingResults = await page.evaluate(async () => {
    const api = window.ovelleWorkflow
    const requests = Array.from({ length: 20 }, () => api.request({ operation: 'organizations' }))
    const settled = Promise.allSettled(requests)
    const signOut = api.signOut()
    return { requests: await settled, signOut: await signOut, status: await api.status() }
  })
  assert.equal(switchingResults.signOut.localCleared, true)
  assert.equal(switchingResults.status.guest, false)
  assert.equal(switchingResults.status.guestAvailable, true)
  await app.close(); app = undefined
  page = await launch(skipData)
  await page.getByRole('heading', { name: 'Create your organization' }).waitFor()
  const afterExit = await page.evaluate(() => window.ovelleWorkflow.status())
  assert.equal(afterExit.guest, false)
  assert.equal(afterExit.guestAvailable, true)
  await app.close(); app = undefined
  // A missing database with an existing guest marker must not silently create
  // a blank workspace in place of the user's missing data.
  const database = join(skipData, 'guest-workspace.sqlite'), backup = join(skipData, 'guest-workspace.backup')
  await rename(database, backup)
  await writeFile(join(skipData, 'guest-mode'), 'local\n')
  page = await launch(skipData)
  await page.getByRole('heading', { name: 'Native connection unavailable' }).waitFor()
  await assert.rejects(access(database), { code: 'ENOENT' })
  await access(backup)
  await app.close(); app = undefined
  await rename(backup, database)
  page = await launch(skipData)
  await page.getByText('Skipped Group', { exact: true }).first().waitFor()
  await app.close(); app = undefined
  console.log('Guest onboarding, event persistence, and restart passed in Electron.')
} finally {
  if (app) await app.close()
  await rm(userData, { recursive: true, force: true })
  await rm(skipData, { recursive: true, force: true })
}
