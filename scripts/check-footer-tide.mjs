import assert from 'node:assert/strict';
import { loadChromium } from './browser-tooling.mjs';

const browser = await (await loadChromium()).launch();
const url = process.env.OVELLE_WEB_URL || 'http://127.0.0.1:4388/';
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  // Release content is owned by the worker. The footer must render while that
  // independent request is still pending as well as after its normal response.
  let releaseResponse;
  const allowRelease = new Promise(resolve => { releaseResponse = resolve; });
  const releaseFinished = page.waitForResponse(response => response.url().endsWith('/api/v1/releases')).catch(() => null);
  await page.route('**/api/v1/releases', async route => {
    await allowRelease;
    await route.fulfill({ json: { releases: [] } });
  });
  assert.equal((await page.goto(url, { waitUntil: 'domcontentloaded' })).status(), 200);
  const footer = page.locator('.ov-site-footer');
  const motion = footer.getByRole('switch', { name: 'Wave motion' });
  await footer.getByRole('navigation', { name: 'Footer' }).waitFor();
  const tagline = footer.getByText('More time for the people who show up.', { exact: true });
  await tagline.waitFor();
  assert.equal(await footer.getByText('For volunteer teams', { exact: true }).count(), 0);
  assert.equal(await footer.getByText('Keep volunteers, opportunities, and follow-up together.', { exact: true }).count(), 0);
  const expectedLinks = ['Ovelle home', 'How it works', 'Volunteer features', 'Desktop download', 'Questions', 'Image credits', 'GitHub', 'Terms of Service', 'Privacy Policy'];
  for (const name of expectedLinks) await footer.getByRole('link', { name, exact: true }).waitFor();
  assert.equal(await footer.getByRole('link').count(), expectedLinks.length);
  assert.equal(await footer.getByRole('link', { name: 'Account sign-in' }).count(), 0);
  assert.equal(await motion.isChecked(), true);
  assert.ok((await footer.boundingBox()).height >= 540);
  const canvas = footer.locator('canvas');
  assert.equal(await canvas.getAttribute('aria-hidden'), 'true');
  assert.equal(await canvas.evaluate(node => getComputedStyle(node).pointerEvents), 'none');
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction(() => document.querySelector('.ov-footer-tide').width > 300);
  const frame = () => canvas.evaluate(node => node.toDataURL());
  const how = footer.getByRole('link', { name: 'How it works' });
  const still = await frame();
  await how.hover();
  await footer.dispatchEvent('pointermove', { pointerType: 'mouse', clientX: 600, clientY: 800 });
  await footer.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 600, clientY: 800 });
  await page.waitForFunction(frame => document.querySelector('.ov-footer-tide').toDataURL() !== frame, still);
  await motion.click();
  assert.equal(await motion.isChecked(), false);
  const paused = await frame();
  await page.waitForTimeout(175);
  assert.equal(await frame(), paused, 'The home footer stays still when motion is switched off');
  await motion.click();
  await page.keyboard.press('Tab');
  await how.focus();
  assert.equal(await how.evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
  const section = page.locator('#workflow');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'workflow');
  assert.ok(Math.abs((await section.boundingBox()).y) < 2);
  assert.ok(await footer.getByRole('link', { name: 'Desktop download' }).getAttribute('href') === '#download');
  releaseResponse();
  assert.ok(await releaseFinished, 'The releases request completes');
  assert.equal(await footer.getByRole('link').count(), expectedLinks.length);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await footer.getByText('Wave motion off · device setting', { exact: true }).waitFor();
  assert.equal(await motion.count(), 0);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await footer.scrollIntoViewIfNeeded();
    assert.ok(await tagline.isVisible(), `Footer tagline is missing at ${width}px`);
    const dimensions = await footer.evaluate(node => ({
      width: node.clientWidth,
      scrollWidth: node.scrollWidth,
      titleTops: Array.from(node.querySelectorAll('nav h2')).map(title => title.getBoundingClientRect().top),
      navBottom: node.querySelector('nav').getBoundingClientRect().bottom,
      tideTop: node.querySelector('canvas').getBoundingClientRect().top,
      links: Array.from(node.querySelectorAll('nav a')).map(link => link.getBoundingClientRect().height),
    }));
    assert.equal(dimensions.scrollWidth, dimensions.width, `Footer overflowed at ${width}px`);
    assert.ok(dimensions.links.every(height => height >= 44));
    assert.ok(dimensions.titleTops.every(top => Math.abs(top - dimensions.titleTops[0]) < 1), `Footer headings don't align at ${width}px`);
    assert.ok(dimensions.tideTop >= dimensions.navBottom + 12, `The wave overlaps navigation at ${width}px`);
    if (width < 700) assert.ok(dimensions.tideTop <= dimensions.navBottom + 32, `The tide band leaves a large gap on mobile at ${width}px`);
  }
  console.info('Footer passed independent release loading, keyboard navigation, animated tide controls, and aligned columns at 320/390/768/1440px.');

  // The component catalog still exercises the reusable animated variant.
  const catalog = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  await catalog.goto(new URL('/components', url).href);
  const specimen = catalog.locator('.ov-site-footer');
  const animatedTide = specimen.locator('canvas');
  const toggle = specimen.getByRole('switch', { name: 'Wave motion' });
  await animatedTide.scrollIntoViewIfNeeded();
  const originalFrame = await animatedTide.evaluate(node => node.toDataURL());
  await catalog.waitForFunction(frame => document.querySelector('.ov-footer-tide').toDataURL() !== frame, originalFrame);
  await toggle.focus();
  await catalog.keyboard.press('Space');
  assert.equal(await toggle.isChecked(), false);
  await catalog.reload();
  assert.equal(await toggle.isChecked(), false, 'The catalog retains the saved preference');
  await catalog.emulateMedia({ reducedMotion: 'reduce' });
  await specimen.getByText('Wave motion off · device setting', { exact: true }).waitFor();
  assert.equal(await toggle.count(), 0);
  console.info('The component catalog retains animated tide and its reduced-motion controls.');
} finally {
  await browser.close();
}
