import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { _electron } from 'playwright'
import { fillOvelleDateTime } from './fill-ovelle-date-time.mjs'

const packagedBinary = process.env.OVELLE_PACKAGED_DESKTOP_BINARY
const binary = packagedBinary || process.env.OVELLE_ELECTRON_BINARY || createRequire(import.meta.url)('electron')
const userData = await mkdtemp(join(tmpdir(), 'ovelle-guest-e2e-'))
const skipData = await mkdtemp(join(tmpdir(), 'ovelle-guest-skip-'))
async function meanRedDifference(first, second) {
  const difference = await sharp(first).composite([{ input: second, blend: 'difference' }]).png().toBuffer()
  const { channels } = await sharp(difference).stats()
  return channels[0].mean
}
// Compare actual painted pixels with the same frame without its decorative wave.
// Averaging the red-channel difference isolates the blue ink from the wash and card.
async function waveContrast(page, clip) {
  const wave = page.locator('.organization-setup__wave')
  const visible = await page.screenshot({ clip })
  await wave.evaluate(layer => { layer.style.visibility = 'hidden' })
  try {
    const hidden = await page.screenshot({ clip })
    return await meanRedDifference(visible, hidden)
  } finally {
    await wave.evaluate(layer => { layer.style.removeProperty('visibility') })
  }
}

let app
try {
  async function launch(dataDir = userData) {
    // Isolated CI containers expose only 64 MiB of /dev/shm; keep the full
    // image upload test while letting Chromium use its temporary directory.
    const containerFlags = process.platform === 'win32' ? [] : ['--no-sandbox', '--disable-dev-shm-usage']
    app = await _electron.launch({ executablePath: binary, args: [...(packagedBinary ? [] : [join(process.cwd(), 'apps/desktop/out/main/index.js')]), `--user-data-dir=${dataDir}`, ...containerFlags] })
    if (process.platform !== 'win32') assert.equal(await app.evaluate(({ app }) => app.commandLine.hasSwitch('disable-dev-shm-usage')), true)
    if (process.platform === 'win32') assert.equal(await app.evaluate(({ app }) => app.commandLine.hasSwitch('no-sandbox')), false)
    const page = await app.firstWindow()
    page.on('pageerror', error => console.error('Renderer:', error))
    await app.evaluate(() => { globalThis.fetch = async () => { throw new Error('Network disabled for guest test') } })
    await page.route('https://photon.komoot.io/**', route => route.abort())
    return page
  }
  let page = await launch()
  await page.setViewportSize({ width: 1100, height: 760 })
  const opening = page.locator('.ov-launch')
  await page.getByRole('heading', { name: 'Ovelle', exact: true }).waitFor()
  await page.waitForFunction(() => typeof document.querySelector('.ov-launch__title')?.getAnimations()[0]?.startTime === 'number')
  const loadingStatus = opening.getByRole('status')
  assert.equal(await loadingStatus.locator('.ov-sr-only').textContent(), 'Loading')
  const motion = await opening.evaluate(view => ({
    titleStart: view.querySelector('h1').getAnimations()[0]?.startTime,
    letters: [...view.querySelectorAll('.ov-launch__letter')].map(letter => ({
      text: letter.textContent,
      delay: letter.getAnimations()[0]?.effect.getTiming().delay,
    })),
  }))
  assert.equal(typeof motion.titleStart, 'number')
  assert.equal(motion.letters.map(letter => letter.text).join(''), 'Loading')
  assert.ok(motion.letters.every((letter, index, letters) => !index || letter.delay > letters[index - 1].delay))
  // Sample the wave field below and to the right of the title and Loading text.
  const openingWaveClip = { x: 740, y: 390, width: 320, height: 320 }
  await page.waitForFunction(start => document.timeline.currentTime - start >= 2600, motion.titleStart)
  const earlyWave = await page.screenshot({ clip: openingWaveClip })
  await page.waitForFunction(start => document.timeline.currentTime - start >= 3400, motion.titleStart)
  const lateWave = await page.screenshot({ clip: openingWaveClip })
  const waveMovement = await meanRedDifference(earlyWave, lateWave)
  assert.ok(waveMovement > 2, `The opening waves should still be visibly moving late in the hold. Pixel difference: ${waveMovement.toFixed(2)}`)
  const fade = await page.waitForFunction(() => {
    const workspace = document.querySelector('.workflow-app')
    const transition = document.querySelector('.desktop-launch')?.getAnimations()[0]
    return workspace?.inert && transition?.startTime != null &&
      { start: transition.startTime, opacity: transition.effect.getKeyframes().map(frame => frame.opacity) }
  })
  const handoff = await fade.jsonValue()
  const holdMs = Math.round(handoff.start - motion.titleStart)
  assert.ok(holdMs >= 4000, 'The opening holds for at least four seconds before fading')
  assert.deepEqual(handoff.opacity, ['1', '0'])
  await opening.waitFor({ state: 'detached' })
  const setupHeading = page.getByRole('heading', { name: 'Create your organization' })
  await setupHeading.waitFor()
  assert.equal(await setupHeading.evaluate(heading => document.activeElement === heading), true)
  console.log(`Opening kept its wordmark and staggered Loading letters for ${holdMs} ms before handing focus to setup`)
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const rightHalf = { x: 960, y: 0, width: 960, height: 1080 }
  assert.ok(await waveContrast(page, rightHalf) > 3, 'The organization ribbon reads against the wash at 1080p')
  await page.getByLabel('Organization name').fill('Local Harbor')
  await page.getByLabel('Organization contact email').fill('team@example.org')
  await page.getByLabel('Home office address').fill('1 Main Street, Tampa')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByLabel('Program title').waitFor()
  assert.ok(await waveContrast(page, rightHalf) > 3, 'The event ribbon is visible outside the preview card at 1080p')
  await page.setViewportSize({ width: 1100, height: 760 })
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
  const field = art.locator('.organization-setup__wave-field')
  const eventWave = await field.boundingBox()
  const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth)
  assert.ok(Math.abs((await art.boundingBox()).x - viewportWidth / 2) < 1, 'Event art clips at the center of the screen')
  assert.ok(eventWave.width > viewportWidth * .8, 'The right half shows a crop of the full-size wave')
  const drift = await ribbons.first().evaluateHandle(ribbon => ribbon.getAnimations()[0])
  // Freeze Chromium's animation clock to inspect intermediate paints and the exact frame of each form swap.
  const clock = await page.context().newCDPSession(page)
  await clock.send('Animation.setPlaybackRate', { playbackRate: 0 })
  const sample = (time, finishFades = false) => page.locator('.organization-setup').evaluate((main, { time, finishFades }) => {
    for (const effect of main.getAnimations({ subtree: true })) {
      if (!(effect instanceof CSSTransition)) continue
      if (finishFades && effect.transitionProperty === 'opacity') effect.finish()
      else effect.currentTime = time
    }
    const wave = main.querySelector('.organization-setup__wave-field').getBoundingClientRect()
    const sheet = main.querySelector('.ov-workspace-folio')
    return { wave: wave.toJSON(), orb: Number(getComputedStyle(main.querySelector('.organization-setup__art'), '::before').opacity),
      sheet: sheet && Number(getComputedStyle(sheet).opacity), sheetX: sheet?.getBoundingClientRect().left }
  }, { time, finishFades })
  await review.click()
  const first = await sample(0)
  assert.ok(Math.abs(first.wave.x - eventWave.x) < 1)
  assert.ok(Math.abs((await sample(80)).wave.x - first.wave.x) < viewportWidth * .015, 'Wave eases out of the right-hand crop')
  const crossing = await sample(250, true)
  await page.locator('[data-account-review]').waitFor()
  const afterSwap = await field.boundingBox()
  for (const edge of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(afterSwap[edge] - crossing.wave[edge]) < 1, `Forward layout preserves the wave's ${edge}`)
  }
  const lead = await sample(550)
  assert.ok(lead.orb > .1 && lead.sheet === 0, 'Circle becomes visible before the glass panel')
  const account = await sample(2500)
  assert.ok(account.wave.x < 0 && account.orb === 1 && account.sheet === 1)
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  const turning = await sample(0)
  assert.ok(Math.abs(turning.wave.x - account.wave.x) < 1 && turning.sheet === 1)
  const departing = await sample(400)
  assert.ok(departing.wave.x > account.wave.x && departing.sheetX > account.sheetX && departing.sheet < 1 && departing.orb < 1)
  const returning = await sample(900, true)
  await page.locator('[data-event-preview]').waitFor()
  const eventReturn = await field.boundingBox()
  assert.ok(Math.abs(eventReturn.x - returning.wave.x) < 1, 'Wave keeps travelling through the event form swap')
  assert.ok(Math.abs((await sample(2500)).wave.x - eventWave.x) < 1)
  assert.equal(await page.getByLabel('Program title').inputValue(), 'Community Pantry')
  await review.click()
  await sample(180, true)
  await page.locator('[data-account-review]').waitFor()
  const interrupted = await sample(960)
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  const reversal = await sample(0)
  assert.ok(interrupted.sheet > 0 && interrupted.sheet < 1)
  assert.ok(Math.abs(interrupted.wave.x - reversal.wave.x) < 1 && Math.abs(interrupted.sheetX - reversal.sheetX) < 1,
    'Back reverses a partially visible panel and wave from their current positions')
  assert.ok(Math.abs(interrupted.orb - reversal.orb) < .01)
  await sample(900, true)
  await page.locator('[data-event-preview]').waitFor()
  await clock.send('Animation.setPlaybackRate', { playbackRate: 1 })
  await clock.detach()
  await review.click()
  await page.locator('[data-account-review]').waitFor()
  assert.ok(await ribbons.first().evaluate((ribbon, original) => ribbon.getAnimations().includes(original), drift), 'Ribbon drift survives the round trip')
  await drift.dispose()
  assert.equal(await ribbons.count(), 3)
  assert.equal(await art.getAttribute('aria-hidden'), 'true')
  assert.equal(await ribbons.first().evaluate(ribbon => getComputedStyle(ribbon).pointerEvents), 'none')
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.evaluate(() => Promise.allSettled(document.getAnimations()
    .filter(animation => animation.effect.getTiming().iterations !== Infinity)
    .map(animation => animation.finished)))
  const sheet = await page.locator('.ov-workspace-folio').boundingBox()
  const titleSize = await page.locator('.organization-setup__title').evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  assert.ok(sheet.width <= 600 && sheet.y + sheet.height <= 1080 && titleSize <= 48, 'Account review fits its desktop design size at 1080p')
  // A running clock alone missed an almost motionless mesh. Sample a visible point
  // on each ribbon after the panel lands, at two positions on the idle timeline.
  async function idleCrests(time) {
    return ribbons.evaluateAll((layers, time) => layers.map(layer => {
      for (const animation of layer.getAnimations()) {
        animation.pause()
        animation.currentTime = time
      }
      const path = layer.querySelector('g path')
      const point = path.getPointAtLength(path.getTotalLength() * .32).matrixTransform(path.getScreenCTM())
      return [point.x, point.y]
    }), time)
  }
  const startCrests = await idleCrests(0)
  const endCrests = await idleCrests(1500)
  assert.ok(endCrests.every(([x, y], i) => Math.hypot(x - startCrests[i][0], y - startCrests[i][1]) > 18),
    'Each account ribbon visibly travels while the panel is stationary')
  await ribbons.evaluateAll(layers => layers.forEach(layer => layer.getAnimations().forEach(animation => animation.play())))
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
    const contrast = await waveContrast(page, clip)
    assert.ok(contrast > 1, `Account wave barely visible at ${width}px: ${contrast}`)
  }
  await page.setViewportSize({ width: 1100, height: 760 })
  await page.emulateMedia({ reducedMotion: null })
  await page.getByRole('button', { name: 'Continue as a guest' }).click()
  await page.getByText('Bring your neighbors', { exact: true }).waitFor({ timeout: 15000 })
  assert.equal(await page.locator('.onboarding-event-card').getByText('2 Event Street, Tampa', { exact: true }).count(), 1)
  assert.equal(await page.locator('.onboarding-event-card img').count(), 1)
  await app.close(); app = undefined
  page = await launch()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('heading', { name: 'Ovelle', exact: true }).waitFor()
  assert.equal(await page.locator('.ov-launch').evaluate(view => view.getAnimations({ subtree: true }).length), 0)
  const accountButton = page.getByRole('button', { name: 'Account menu', exact: true })
  const actions = page.getByRole('group', { name: 'Account actions' })
  const signOut = actions.getByRole('button', { name: 'Sign Out', exact: true })
  const demoLauncher = page.getByRole('button', { name: 'Sample workspace', exact: true })
  await accountButton.waitFor({ timeout: 15000 })
  assert.equal(await page.locator('.workflow-topbar').getByRole('button', { name: 'Account menu' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Preview onboarding' }).count(), 0)
  for (const [width, height] of [[1920, 1080], [640, 480]]) {
    await page.setViewportSize({ width, height })
    const button = await accountButton.boundingBox()
    const demo = await demoLauncher.boundingBox()
    assert.equal(button.x, demo.x)
    assert.ok(button.x < 16 && button.y + button.height < demo.y)
    assert.ok(height - (demo.y + demo.height) < 16)
    await accountButton.focus()
    await accountButton.press('Enter')
    await actions.waitFor()
    const popover = await actions.boundingBox()
    assert.ok(popover.x >= button.x + button.width && popover.x + popover.width < width)
    assert.ok(popover.y >= 0 && popover.y + popover.height <= button.y + button.height + 1)
    await actions.getByRole('button', { name: 'Profile', exact: true }).press('Escape')
    await actions.waitFor({ state: 'hidden' })
    assert.equal(await accountButton.evaluate(button => button === document.activeElement), true)
  }
  await page.setViewportSize({ width: 1100, height: 760 })
  await accountButton.click()
  await actions.getByRole('button', { name: 'Profile', exact: true }).click()
  const profile = page.getByRole('dialog', { name: 'Profile' })
  await profile.getByText('Local to this device').waitFor()
  await profile.getByText('Local Harbor', { exact: true }).waitFor()
  await profile.getByRole('button', { name: 'Close', exact: true }).click()
  assert.equal(await accountButton.evaluate(button => button === document.activeElement), true)
  await accountButton.click()
  await actions.getByRole('button', { name: 'Settings', exact: true }).click()
  const appearance = page.getByRole('dialog', { name: 'Settings' })
  const frost = appearance.getByRole('slider', { name: 'Glass frost' })
  await frost.press('End')
  assert.equal(await frost.inputValue(), '100')
  const transparency = appearance.getByRole('switch', { name: 'Reduce transparency' })
  await transparency.focus()
  await transparency.press('Space')
  assert.equal(await frost.isDisabled(), true)
  await appearance.getByRole('button', { name: 'Close', exact: true }).click()
  await page.reload()
  await accountButton.click()
  assert.equal(await actions.getAttribute('data-reduce-transparency'), 'true')
  assert.equal(await actions.evaluate(panel => getComputedStyle(panel).backdropFilter), 'none')
  await page.getByRole('heading', { name: 'Today', exact: true }).click()
  await actions.waitFor({ state: 'hidden' })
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
  await page.getByRole('heading', { name: 'Local Volunteer', exact: true }).waitFor()
  const documents = page.getByRole('region', { name: 'Private documents' })
  await documents.getByRole('button', { name: 'Add document' }).press('Enter')
  await documents.getByLabel('Document title').fill('Volunteer agreement')
  const originalPDF = Buffer.from('%PDF-1.4\n% guest Electron fixture\n%%EOF\n')
  await documents.getByLabel('Private PDF', { exact: true }).setInputFiles({
    name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: originalPDF,
  })
  await documents.getByRole('button', { name: 'Save version' }).press('Enter')
  await documents.getByText('Version 1', { exact: false }).waitFor()
  const savedPDF = join(userData, 'reviewed-fixture.pdf')
  await app.evaluate(({ BrowserWindow }, path) => {
    globalThis.auditDownloadDone = new Promise(resolve => {
      BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (_event, item) => {
        item.setSavePath(path)
        item.once('done', (_doneEvent, state) => resolve(state))
      })
    })
  }, savedPDF)
  await documents.getByRole('button', { name: 'Download Volunteer agreement version 1' }).press('Enter')
  // Review can finish before Electron has finished writing the downloaded file.
  const downloadState = await app.evaluate(() => Promise.race([
    globalThis.auditDownloadDone,
    new Promise(resolve => setTimeout(() => resolve('timeout'), 15000)),
  ]))
  assert.equal(downloadState, 'completed', `Synthetic document download: ${downloadState}`)
  await documents.getByRole('button', { name: 'Acknowledge review' }).press('Enter')
  await documents.getByRole('button', { name: 'Confirm review' }).press('Enter')
  await documents.getByText('Review acknowledged', { exact: true }).waitFor()
  await documents.getByRole('button', { name: 'Add version' }).press('Enter')
  await documents.getByLabel('Private PDF', { exact: true }).setInputFiles({
    name: 'synthetic-next.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% adjusted guest fixture\n%%EOF\n'),
  })
  await documents.getByRole('button', { name: 'Save version' }).press('Enter')
  const replacement = documents.getByRole('listitem').filter({ hasText: 'Version 2' })
  await replacement.getByText('Awaiting review', { exact: true }).waitFor()
  await documents.getByRole('listitem').filter({ hasText: 'Version 1' }).getByText('Review acknowledged', { exact: true }).waitFor()
  assert.deepEqual(await readFile(savedPDF), originalPDF)
  console.log('Private volunteer documents passed in guest Electron, including download and version-specific review.')

  await page.getByRole('button', { name: 'Edit volunteer', exact: true }).click()
  await page.getByLabel('Volunteer name').fill('Local Volunteer Updated')
  await page.getByRole('button', { name: 'Save changes', exact: true }).click()
  await page.getByRole('heading', { name: 'Local Volunteer Updated', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('list', { name: 'Volunteer directory' }).getByText('Local Volunteer Updated').waitFor()
  assert.equal(await page.getByRole('navigation', { name: 'Volunteers views' }).count(), 0)
  async function openImports() {
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Administration' }).click()
    await page.getByRole('button', { name: 'Data operations', exact: true }).click()
    await page.getByRole('button', { name: 'Imports', exact: true }).click()
  }
  const importedNames = ['Harper Vale', 'Milo Pine', 'Ng, Sky']
  const inputFile = { name: 'volunteers.csv', mimeType: 'text/csv', buffer: Buffer.from('display_name\nHarper Vale\nMilo Pine\n"Ng, Sky"') }
  await openImports()
  await page.getByLabel('Volunteer CSV', { exact: true }).setInputFiles(inputFile)
  const importButton = page.getByRole('button', { name: 'Import volunteers', exact: true })
  assert.equal(await importButton.isEnabled(), false)
  await page.getByRole('button', { name: 'Preview import', exact: true }).click()
  await page.getByRole('heading', { name: 'Import review' }).waitFor()
  for (const name of importedNames) await page.getByText(name, { exact: true }).waitFor()
  for (const width of [640, 1920]) {
    await page.setViewportSize({ width, height: 760 })
    const panel = page.getByRole('region', { name: 'Volunteer CSV import' })
    assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  }
  await page.setViewportSize({ width: 1100, height: 760 })
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Volunteers' }).click()
  await page.getByRole('list', { name: 'Volunteer directory' }).getByText('Local Volunteer Updated').waitFor()
  for (const name of importedNames) assert.equal(await page.getByText(name, { exact: true }).count(), 0)
  await openImports()
  await page.getByLabel('Volunteer CSV', { exact: true }).setInputFiles(inputFile)
  await page.getByRole('button', { name: 'Preview import', exact: true }).click()
  await page.getByRole('heading', { name: 'Import review' }).waitFor()
  await importButton.focus()
  await importButton.press('Enter')
  await page.getByText('3 volunteers imported into the selected directory.', { exact: true }).waitFor()
  await page.getByLabel('Volunteer CSV', { exact: true }).setInputFiles(inputFile)
  await page.getByRole('button', { name: 'Preview import', exact: true }).click()
  await page.getByText('This batch already imported 3 volunteers into the selected directory.', { exact: true }).waitFor()
  assert.equal(await importButton.isEnabled(), false)
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Volunteers' }).click()
  for (const name of importedNames) {
    await page.getByRole('list', { name: 'Volunteer directory' }).getByText(name, { exact: true }).waitFor()
    assert.equal(await page.getByRole('list', { name: 'Volunteer directory' }).getByText(name, { exact: true }).count(), 1)
  }
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Service hours' }).click()
  await page.getByText('No hours to review', { exact: true }).waitFor()
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Schedule' }).click()
  await page.getByText('Bring your neighbors', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Add date and time' }).click()
  const start = new Date(Date.now() + 3_600_000), end = new Date(start.getTime() + 3_600_000)
  const localDate = date => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  await fillOvelleDateTime(page, 'Start', localDate(start))
  await fillOvelleDateTime(page, 'End', localDate(end))
  await page.getByRole('button', { name: 'Create draft', exact: true }).click()
  const editShift = page.getByRole('dialog', { name: 'Edit shift draft' })
  await editShift.waitFor()
  await editShift.getByLabel('Title', { exact: true }).fill('Updated Local Shift')
  await editShift.getByRole('button', { name: 'Save changes' }).click()
  await editShift.getByRole('button', { name: 'Save changes' }).waitFor({ state: 'hidden' })
  await editShift.getByLabel('Role name', { exact: true }).fill('Pantry volunteer')
  await editShift.getByRole('button', { name: 'Add role', exact: true }).click()
  await editShift.getByRole('button', { name: 'Review publication' }).click()
  await editShift.getByRole('button', { name: 'Confirm publication' }).click()
  await editShift.waitFor({ state: 'hidden' })
  const savedEvent = await page.evaluate(async () => {
    const api = window.ovelleWorkflow
    const organization = (await api.request({ operation: 'organizations' })).organizations[0]
    const program = (await api.request({ operation: 'programs', organizationId: organization.id })).programs[0]
    const locations = (await api.request({ operation: 'locations', organizationId: organization.id, programId: program.id })).locations
    const location = locations.find(item => item.name === '2 Event Street, Tampa')
    const scope = { organizationId: organization.id, programId: program.id, locationId: location.id }
    const schedule = await api.request({ operation: 'schedule', ...scope, from: Date.now(), until: Date.now() + 86400000 })
    const occurrenceId = schedule.occurrences[0].id
    const result = await api.request({ operation: 'occurrence', ...scope, occurrenceId })
    return result
  })
  assert.equal(savedEvent.occurrence.title, 'Updated Local Shift')
  assert.equal(savedEvent.occurrence.eventDescription, 'Bring your neighbors')
  assert.match(savedEvent.occurrence.eventBanner, /^data:image\/webp;base64,/)
  assert.equal(savedEvent.occurrence.eventAddress, '2 Event Street, Tampa')
  const workspace = page.getByRole('navigation', { name: 'Workspace', exact: true })
  await workspace.getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('button', { name: 'Open roster', exact: true }).click()
  await page.getByRole('heading', { name: 'Volunteers', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Group bookings', exact: true }).press('Enter')
  const groupBookings = page.getByRole('region', { name: 'Group bookings', exact: true })
  await groupBookings.getByRole('textbox', { name: 'Group name' }).fill('Neighborhood crew')
  await groupBookings.getByRole('combobox', { name: 'Role for reservation' }).click()
  await page.getByRole('option', { name: 'Pantry volunteer', exact: true }).click()
  await groupBookings.getByRole('textbox', { name: 'Places to reserve' }).fill('1')
  await groupBookings.getByRole('button', { name: 'Reserve places' }).press('Enter')
  await groupBookings.getByText('Pantry volunteer · 1 reserved · 0 assigned · 1 held', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Add volunteer', exact: true }).click()
  await page.getByRole('combobox', { name: 'Volunteer', exact: true }).click()
  await page.getByRole('option', { name: 'Local Volunteer Updated', exact: true }).click()
  await page.getByRole('combobox', { name: 'Role', exact: true }).click()
  await page.getByRole('option', { name: 'Pantry volunteer', exact: true }).click()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByLabel('Review note').fill('Confirmed locally')
  await page.getByRole('button', { name: 'Review ready decision' }).click()
  await page.getByRole('button', { name: 'Confirm decision' }).click()
  await page.getByRole('button', { name: 'Review assignment' }).click()
  await page.getByRole('combobox', { name: 'Place to assign' }).click()
  await page.getByRole('option', { name: 'Neighborhood crew · 1 held' }).click()
  await page.getByRole('button', { name: 'Confirm assignment' }).click()
  await page.getByRole('button', { name: 'Local Volunteer Updated', exact: true }).waitFor()
  await groupBookings.getByText('Pantry volunteer · 1 reserved · 1 assigned · 0 held', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Local Volunteer Updated', exact: true }).click()
  await page.getByRole('heading', { name: 'Local Volunteer Updated', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('button', { name: 'Check in', exact: true }).click()
  await page.getByRole('button', { name: 'Check out', exact: true }).click()
  const startSubmission = page.getByRole('button', { name: 'Submit hours', exact: true })
  await startSubmission.focus()
  await page.keyboard.press('Enter')
  const submitHours = page.getByRole('dialog', { name: 'Submit hours for Local Volunteer Updated' })
  await submitHours.waitFor()
  assert.equal(await submitHours.evaluate(dialog => dialog.contains(document.activeElement)), true)
  const hourStart = new Date(Date.now() - 2 * 3_600_000)
  const hourEnd = new Date(hourStart.getTime() + 3_600_000)
  const reviewSubmission = submitHours.getByRole('button', { name: 'Review submission' })
  const unpaidBreak = submitHours.getByLabel('Unpaid break minutes')
  await fillOvelleDateTime(page, 'Hours start', localDate(hourStart))
  await fillOvelleDateTime(page, 'Hours end', localDate(hourStart))
  await submitHours.getByText('End time must be after start time.', { exact: true }).waitFor({ timeout: 5000 })
  assert.equal(await submitHours.getByLabel('Hours end time').getAttribute('aria-invalid'), 'true')
  assert.equal(await reviewSubmission.isDisabled(), true)
  await fillOvelleDateTime(page, 'Hours end', localDate(hourEnd))
  for (const [invalidBreak, message] of [
    ['-1', 'Enter zero or a positive whole number of minutes.'],
    ['2.5', 'Enter zero or a positive whole number of minutes.'],
    ['60', 'The break must be shorter than the reported time.'],
  ]) {
    await unpaidBreak.fill(invalidBreak)
    await submitHours.getByText(message, { exact: true }).waitFor()
    assert.equal(await unpaidBreak.getAttribute('aria-invalid'), 'true')
    assert.equal(await reviewSubmission.isDisabled(), true)
  }
  await unpaidBreak.fill('15')
  await submitHours.getByText('45 min', { exact: false }).waitFor()
  const confirmation = page.getByRole('dialog', { name: 'Confirm hours submission' })
  await reviewSubmission.focus()
  await page.keyboard.press('Enter')
  await confirmation.waitFor()
  await page.keyboard.press('Escape')
  await confirmation.waitFor({ state: 'detached' })
  assert.equal(await reviewSubmission.evaluate(button => button === document.activeElement), true)
  await page.keyboard.press('Enter')
  await confirmation.getByRole('button', { name: 'Confirm submission' }).press('Enter')
  await page.getByRole('button', { name: 'Approve hours' }).click()
  await page.getByRole('button', { name: 'Confirm approval' }).click()
  await page.getByRole('heading', { name: 'Approved submissions' }).waitFor()
  await page.getByRole('heading', { name: 'Local Volunteer Updated' }).getByRole('button').click()
  await page.getByRole('heading', { name: 'Approved service history' }).waitFor()
  await page.getByText('45 min', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Open hours', exact: true }).click()
  await page.getByRole('heading', { name: 'Approved submissions' }).waitFor()
  await workspace.getByRole('button', { name: 'Giving', exact: true }).click()
  await page.getByRole('button', { name: 'Open organization' }).click()
  await page.getByRole('button', { name: 'Edit organization', exact: true }).click()
  const organizationEditor = page.getByRole('dialog', { name: 'Edit organization' })
  await organizationEditor.getByLabel('Contact email').fill('updated@example.org')
  await organizationEditor.getByRole('button', { name: 'Save changes' }).click()
  await organizationEditor.waitFor({ state: 'hidden' })
  const pending = [
    { kind: 'program', name: 'Volunteer outreach', updated: 'Pantry outreach' },
    { kind: 'location', name: 'Harbor West', updated: 'West Annex' },
  ]
  for (const { kind, name, updated } of pending) {
    const field = kind === 'program' ? 'Program name' : 'Location name'
    await page.getByRole('button', { name: `New ${kind}`, exact: true }).click()
    const create = page.getByRole('dialog', { name: `New ${kind}`, exact: true })
    await create.getByLabel(field).fill(name)
    await create.getByRole('button', { name: `Create ${kind}`, exact: true }).click()
    const row = page.getByRole('listitem').filter({ hasText: name })
    await row.getByRole('button', { name: `Edit ${kind}`, exact: true }).click()
    const edit = page.getByRole('dialog', { name: `Edit ${kind}`, exact: true })
    await edit.getByLabel(field).fill(updated)
    await edit.getByRole('button', { name: 'Save changes', exact: true }).click()
    await page.getByRole('listitem').filter({ hasText: updated }).waitFor()
  }
  const settings = await page.evaluate(async () => {
    const api = window.ovelleWorkflow
    const organizationId = (await api.request({ operation: 'organizations' })).organizations[0].id
    const organization = await api.request({ operation: 'organization', organizationId })
    return organization
  })
  assert.equal(settings.contactEmail, 'updated@example.org')

  await accountButton.click()
  await signOut.focus()
  await signOut.press('Enter')
  await page.getByRole('heading', { name: 'Create your organization' }).waitFor()
  assert.equal(await accountButton.count(), 0)
  await demoLauncher.waitFor()
  assert.equal(await page.evaluate(async () => (await window.ovelleWorkflow.status()).signedIn), false)
  await page.getByLabel('Organization name').fill('Unsaved new details')
  await page.getByLabel('Organization contact email').fill('other@example.org')
  await page.getByLabel('Home office address').fill('4 Other Street')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Skip', exact: true }).click()
  await page.getByText(/opens the existing guest workspace/).waitFor()
  await page.getByRole('button', { name: 'Continue as a guest' }).click()
  await page.getByText('Local Harbor', { exact: true }).first().waitFor()
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Volunteers' }).click()
  await page.getByRole('list', { name: 'Volunteer directory' }).getByText('Local Volunteer Updated').waitFor()
  await app.close(); app = undefined
  page = await launch(skipData)
  await page.getByRole('heading', { name: 'Create your organization' }).waitFor()
  await page.getByLabel('Organization name').fill('Skipped Group')
  await page.getByLabel('Organization contact email').fill('skip@example.org')
  await page.getByLabel('Home office address').fill('3 Main Street')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Skip', exact: true }).click()
  await page.getByRole('button', { name: 'Continue as a guest' }).click()
  await page.getByRole('button', { name: 'Account menu', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Schedule', exact: true }).click()
  await page.getByLabel('Program title').fill('Added later')
  await page.getByRole('button', { name: 'Add program' }).click()
  await page.getByRole('group', { name: 'Program and service location' }).getByText('Added later', { exact: true }).waitFor()
  await page.getByLabel('Service location name').fill('Event venue')
  await page.getByRole('button', { name: 'Add location' }).click()
  await page.getByRole('group', { name: 'Program and service location' }).getByText('Event venue', { exact: true }).waitFor()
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
  console.log('Guest account menu, preferences, sign-out, onboarding, and workspace persistence passed in Electron.')
} finally {
  if (app) await app.close()
  await rm(userData, { recursive: true, force: true })
  await rm(skipData, { recursive: true, force: true })
}
