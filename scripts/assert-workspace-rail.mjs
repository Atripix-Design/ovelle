import assert from 'node:assert/strict'

// OV-UI-001 — owner-required behavior for the Electron workspace sidebar.
export async function assertWorkspaceRail(page, workspace) {
  const rail = workspace.getByRole('navigation', { name: 'Workspace', exact: true })
  const viewport = page.viewportSize()
  const names = ['Today', 'Volunteers', 'Schedule', 'Service hours', 'Giving', 'Administration']
  assert.equal(await rail.getAttribute('data-design-constraint'), 'OV-UI-001')
  try {
    for (const width of [1920, 1100, 870, 400]) {
      await page.setViewportSize({ width, height: 900 })
      await page.mouse.move(width - 2, 2)
      assert.equal(await rail.getByRole('button').count(), names.length)
      for (const name of names) {
        const button = rail.getByRole('button', { name, exact: true })
        assert.equal((await button.textContent()).trim(), '', `Always icon-only at ${width}px`)
        const icon = button.locator('.workspace-rail-icon')
        await icon.waitFor({ state: 'visible' })
        assert.notEqual(await icon.evaluate(node => getComputedStyle(node).maskImage), 'none')
      }
      assert.ok((await rail.boundingBox()).width <= 68, `Compact rail at ${width}px`)
      const tooltip = rail.getByText('Volunteers', { exact: true })
      await tooltip.waitFor({ state: 'hidden' })
      await rail.getByRole('button', { name: 'Volunteers', exact: true }).hover()
      await tooltip.waitFor({ state: 'visible' })
      await page.mouse.move(width - 2, 2)
      await tooltip.waitFor({ state: 'hidden' })
      await rail.getByRole('button', { name: 'Today', exact: true }).focus()
      await page.keyboard.press('Tab')
      await tooltip.waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await tooltip.waitFor({ state: 'hidden' })
      assert.equal(await rail.getByRole('button', { name: 'Volunteers', exact: true }).evaluate(node => node === document.activeElement), true)
      await page.locator('body').evaluate(() => document.activeElement?.blur())
    }
  } finally {
    if (viewport) await page.setViewportSize(viewport)
  }
}
