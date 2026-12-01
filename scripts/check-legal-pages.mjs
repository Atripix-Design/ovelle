import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const base = new URL(process.env.OVELLE_WEBSITE_URL ?? 'http://127.0.0.1:5174')
const policies = [
  { path: '/terms', title: 'Terms of Service', sections: ['Signing in with Google or Microsoft', 'Who owns what', 'Availability and your records'] },
  { path: '/privacy', title: 'Privacy Policy', sections: ['Guest mode on desktop', 'Signing in with Google or Microsoft', 'Signed-in workspaces', 'Sharing and retention'] },
]

const browser = await chromium.launch()
try {
  for (const width of [320, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(base.href)
      for (const policy of policies) {
        const link = page.getByRole('navigation', { name: 'Footer', exact: true }).getByRole('link', { name: policy.title, exact: true })
        assert.equal(await link.getAttribute('href'), policy.path)
        await link.focus()
        await link.press('Enter')
        assert.equal(new URL(page.url()).pathname, policy.path)
        const direct = await page.reload()
        assert.equal(direct?.status(), 200)
        const article = page.getByRole('article', { name: policy.title })
        await article.getByRole('heading', { level: 1, name: policy.title }).waitFor()
        assert.equal(await page.title(), `${policy.title} | Ovelle`)
        for (const name of policy.sections) await article.getByRole('heading', { level: 2, name, exact: true }).waitFor()
        assert.equal(await article.getByRole('link', { name: 'Jeremy Mathew', exact: true }).getAttribute('href'), 'https://jeremy.md')
        assert.match(await article.innerText(), /David Joesph/)
        assert.equal(await article.getByRole('link', { name: 'support@ovelle.org', exact: true }).getAttribute('href'), 'mailto:support@ovelle.org')
        assert.match(await article.innerText(), /FBLA.*Coding & Programming/s)
        assert.match(await article.innerText(), /Google or Microsoft/)
        if (policy.path === '/privacy') {
          assert.match(await article.innerText(), /openid, profile, and email sign-in scopes/)
          assert.match(await article.innerText(), /does not request access to Gmail, Outlook mail, Google Drive, OneDrive, calendars, or contacts/)
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${policy.path} overflows at ${width}px`)

        const sibling = policies.find(other => other !== policy)
        await page.getByRole('navigation', { name: 'Other policies' }).getByRole('link', { name: sibling.title }).click()
        await page.getByRole('heading', { level: 1, name: sibling.title }).waitFor()
        await page.getByRole('link', { name: 'Back to Ovelle' }).click()
        assert.equal(new URL(page.url()).pathname, '/')
      }
      assert.deepEqual(errors, [], `Runtime errors at ${width}px`)
    } finally {
      await page.close()
    }
  }
  console.log('Ovelle policy footer links, direct routes, content, cross-links and responsive layout verified')
} finally {
  await browser.close()
}
