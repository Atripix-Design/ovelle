import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { developmentRestartSafetyScript } from './development-update-safety.ts'

test('restart safety accepts only untouched setup or an idle workspace', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const safety = () => page.evaluate(developmentRestartSafetyScript)
    await page.setContent('<main class="workflow-app" data-dev-update-safe="true"><section class="organization-setup" data-dev-update-pristine="true"><form><input id="name"></form></section></main>')
    assert.equal(await safety(), true)
    await page.locator('#name').focus()
    assert.equal(await safety(), false, 'focused input')
    await page.locator('#name').fill('A draft')
    await page.locator('#name').blur()
    assert.equal(await safety(), false, 'uncommitted DOM input')
    await page.locator('#name').fill('')
    await page.locator('#name').blur()
    await page.locator('.organization-setup').evaluate(element => element.setAttribute('data-dev-update-pristine', 'false'))
    assert.equal(await safety(), false, 'React draft or validation state')
    await page.locator('.organization-setup').evaluate(element => element.setAttribute('data-dev-update-pristine', 'true'))
    await page.locator('main').evaluate(element => element.insertAdjacentHTML('beforeend', '<form></form>'))
    assert.equal(await safety(), false, 'unexpected second form')
    await page.locator('main > form').evaluate(element => element.remove())
    await page.locator('main').evaluate(element => element.insertAdjacentHTML('beforeend', '<input>'))
    assert.equal(await safety(), false, 'input outside the pristine setup')
    await page.setContent('<main class="workflow-app" data-dev-update-safe="true"><section class="organization-setup" data-dev-update-pristine="true"><form><select><option>Option</option></select></form></section></main>')
    assert.equal(await safety(), false, 'untracked select control')
    await page.setContent('<main class="workflow-app" data-dev-update-safe="true"></main>')
    assert.equal(await safety(), true)
    await page.locator('main').evaluate(element => element.insertAdjacentHTML('beforeend', '<div contenteditable></div>'))
    assert.equal(await safety(), false, 'editable content without an explicit value')
    await page.locator('[contenteditable]').evaluate(element => element.remove())
    await page.locator('main').evaluate(element => element.insertAdjacentHTML('beforeend', '<div role="dialog"></div>'))
    assert.equal(await safety(), false, 'open dialog')
    await page.locator('main').evaluate(element => element.setAttribute('data-dev-update-safe', 'false'))
    assert.equal(await safety(), false, 'native or renderer work in progress')
  } finally { await browser.close() }
})
