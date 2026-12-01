import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.OVELLE_PREVIEW_URL || 'http://127.0.0.1:4318';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
let requestCount = 0;
try {
  await page.route('https://raw.githubusercontent.com/Atripix-Design/ovelle/**/README.md', async route => {
    requestCount++;
    if (requestCount === 1) return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'Unavailable' });
    return route.fulfill({ status: 200, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: '# Ovelle\n\n## Demonstration\n\nhttps://github.com/user-attachments/assets/01234567-89ab-cdef-0123-456789abcdef\n\n[Scope](docs/feature-list.md)' });
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  const trigger = page.getByRole('button', { name: 'Read the project overview' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Ovelle project overview' });
  await dialog.getByRole('alert').waitFor();
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await dialog.locator('video').waitFor();
  assert.equal(await dialog.getByRole('link', { name: 'Scope' }).getAttribute('href'), 'https://github.com/Atripix-Design/ovelle/blob/development/docs/feature-list.md');
  assert.equal((await dialog.boundingBox()).width, 390);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.keyboard.press('Escape');
  assert.equal(await dialog.count(), 0);
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
  console.log('README drawer: loading failure/retry, GitHub link, video fixture, mobile width, Escape and focus restoration passed.');
} finally { await browser.close(); }
