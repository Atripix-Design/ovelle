import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
const base = process.env.OVELLE_WEBSITE_URL || 'http://127.0.0.1:5174';
const output = process.env.OVELLE_WEBSITE_OUTPUT || '/tmp/ovelle-website';
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  for (const [width, reducedMotion, entry, destination] of [
    [1440, 'no-preference', '/download?source=website', '/?source=website#download'],
    [390, 'no-preference', '/download', '/#download'],
    [390, 'reduce', '/download/', '/#download'],
    [1440, 'reduce', '/#download', '/#download'],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion });
    await page.addInitScript(() => {
      window.scrollPositions = [];
      window.addEventListener('scroll', () => window.scrollPositions.push(window.scrollY));
    });
    await page.route('**/api/releases', route => route.fulfill({ json: { releases: [
      { platform: 'macOS', title: 'Mac', label: 'Download for Mac', href: 'https://example.com/ovelle.dmg', available: true },
      { platform: 'Windows', title: 'Windows', label: 'Download for Windows', href: 'https://example.com/ovelle.exe', available: true },
    ] } }));
    await page.goto(new URL(entry, base).href);
    await page.waitForURL(new URL(destination, base).href, { timeout: 5000 });
    await page.waitForFunction(() => document.activeElement?.id === 'download');
    const options = page.getByRole('group', { name: 'Download platform' });
    await options.getByRole('button', { name: 'All downloads' }).click();
    await page.getByRole('link', { name: 'Download for Mac' }).waitFor();
    const apple = page.locator('.ov-download-card [data-platform-mark="macOS"]');
    const windows = page.locator('.ov-download-card [data-platform-mark="Windows"]');
    assert.ok(await apple.isVisible());
    assert.ok(await windows.isVisible());
    assert.notEqual(await apple.locator('path').getAttribute('d'), await windows.locator('path').getAttribute('d'));
    assert.equal(await windows.locator('..').getAttribute('aria-hidden'), 'true');
    assert.ok(await options.evaluate(node => {
      const { top, bottom } = node.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    }), `Download options are in view at ${width}px from ${entry}`);
    if (width < 768) assert.ok(await page.getByRole('button', { name: 'Email me the link' }).isVisible());
    const intermediatePositions = await page.evaluate(() => new Set(
      window.scrollPositions.filter(y => y > scrollY * .05 && y < scrollY * .95)
    ).size);
    if (reducedMotion === 'reduce') assert.equal(intermediatePositions, 0, 'Reduced motion skips the scroll animation');
    else assert.ok(intermediatePositions > 1, 'Normal motion scrolls through intermediate positions');
    await page.close();
  }
  console.log('Download aliases land at the homepage options with focus and the requested motion');
  for (const width of [1920, 1440, 1301, 1024, 768, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(base); await page.evaluate(() => document.fonts.ready);
    await page.getByRole('heading', { name: 'Better relationships. Less busywork.' }).waitFor();
    assert.equal(await page.evaluate(() => scrollY), 0, 'An ordinary homepage visit starts at the top');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    await page.locator('.home img').evaluateAll(async nodes => { await Promise.all(nodes.map(n => { n.loading = 'eager'; return n.decode(); })); });
    assert.equal(await page.locator('.home img').evaluateAll(nodes => nodes.every(n => n.complete && n.naturalWidth > 0)), true, 'Source assets loaded');
    const hero = page.getByRole('region', { name: 'Meet Ovelle' });
    const preview = hero.locator('.home-app-excerpt');
    await hero.getByRole('img', { name: /day-of roster for Riverside cleanup/ }).waitFor();
    assert.equal(await preview.locator('img').count(), 0, 'The excerpt is not an image file');
    assert.equal(await preview.locator('.home-app-row').count(), 3);
    assert.equal(await preview.locator('.home-app-row-action').count(), 3, 'The roster uses real controls as visual elements');
    const row = preview.locator('.home-app-row').first();
    assert.equal(await row.locator('.home-app-person strong').innerText(), 'Avery Chen');
    assert.equal(await row.locator('.home-app-person span').innerText(), 'Trail lead · ready');
    assert.equal(await row.locator('.home-app-presence').innerText(), 'on site');
    const person = row.locator('.home-app-person');
    const roleIsBesideName = await person.evaluate(node => node.children[0].offsetLeft < node.children[1].offsetLeft);
    assert.equal(roleIsBesideName, await preview.evaluate(node => node.offsetWidth >= 500), 'Wide rows use columns and narrow rows stack identity');
    assert.equal(await preview.locator('.home-app-depiction').evaluate(node => node.inert), true);
    assert.equal(await preview.getByRole('button').count(), 0, 'Illustration controls are not exposed');
    assert.equal(await row.locator('button').evaluate(node => { node.focus(); return node === document.activeElement; }), false);
    assert.equal(await hero.getByText('Reset preview').count(), 0);
    const art = await preview.evaluate(node => {
      const style = getComputedStyle(node);
      const bounds = node.getBoundingClientRect();
      return {
        presentation: style.transform,
        selectable: style.userSelect,
        target: node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)),
      };
    });
    assert.notEqual(art.presentation, 'none', 'App excerpt is angled');
    assert.equal(art.selectable, 'none');
    assert.equal(art.target, false, 'App excerpt does not receive pointer input');
    assert.equal(await hero.evaluate(node => getComputedStyle(node, '::before').content), 'none', 'Hero photo has no haze overlay');
    if (width >= 1440) assert.ok(await preview.evaluate(node => node.offsetWidth > 596), 'Large desktop excerpt is wider than the previous capture');
    const columns = await preview.locator('.home-app-row').evaluateAll(rows => rows.map(row => {
      const rect = child => child.getBoundingClientRect();
      const surface = row.querySelector('.ov-action-surface');
      return { status: row.children[1].offsetLeft, action: row.children[2].offsetLeft, height: row.offsetHeight,
        personBottom: rect(row.children[0]).bottom, rowBottom: rect(row).bottom,
        actionFits: surface.scrollWidth <= surface.clientWidth };
    }));
    assert.equal(new Set(columns.map(row => row.status)).size, 1, 'Attendance is consistently aligned');
    assert.equal(new Set(columns.map(row => row.action)).size, 1, 'Actions are consistently aligned');
    assert.ok(columns.every(row => row.height <= 60 && row.personBottom < row.rowBottom && row.actionFits), 'Rows use compact, unclipped spacing');
    const copy = await hero.locator('.home-hero-copy').boundingBox();
    const panel = await preview.boundingBox();
    const heroBox = await hero.boundingBox();
    if (width >= 768) assert.ok(panel.x >= copy.x + copy.width, 'The app crop stays to the right of the hero copy');
    else assert.ok(panel.y >= copy.y + copy.height, 'The app crop stays below the mobile copy');
    assert.ok(panel.x >= heroBox.x && panel.x + panel.width <= heroBox.x + heroBox.width, 'The angled crop stays inside its horizontal bounds');
    assert.ok(panel.y + panel.height <= heroBox.y + heroBox.height, 'The angled crop stays fully visible');
    assert.match(await hero.locator('.home-coast').getAttribute('src'), /coast-pexels/);
    assert.match(await page.locator('.home-program-photo > img').getAttribute('src'), /cleanup-pexels/);
    assert.match(await page.locator('.home-companion-photo > img').getAttribute('src'), /team-pexels/);
    const program = page.locator('#connected');
    const companion = page.locator('#companion');
    assert.equal(await program.locator('.ov-section-label').count(), 0);
    assert.equal(await companion.locator('.ov-section-label').count(), 0);
    const programPhoto = program.locator('.home-program-photo > img');
    assert.notEqual(await programPhoto.evaluate(node => getComputedStyle(node.parentElement).maskImage), 'none');
    assert.notEqual(await programPhoto.evaluate(node => getComputedStyle(node.parentElement, '::before').maskImage), 'none', 'The upper-right edge is feathered separately');
    assert.equal(await programPhoto.evaluate(node => getComputedStyle(node.parentElement, '::after').content), 'none', 'No separate blur layer can leave a seam across the photo');
    assert.ok((await programPhoto.boundingBox()).height >= (width >= 1024 ? 420 : 250), 'The beach photo has room for its subjects');
    const match = companion.getByRole('img', { name: /example Ovelle workspace showing a volunteer match/i });
    assert.equal(await match.locator('.home-app-depiction').evaluate(node => node.inert), true);
    assert.equal(await match.getByRole('button').count(), 0, 'Screenshot-like preview has no exposed controls');
    assert.equal(await match.locator('button').first().evaluate(node => { node.focus(); return node === document.activeElement; }), false);
    assert.equal(await match.locator('.home-app-chrome strong').innerText(), 'Riverkeepers');
    assert.equal(await match.locator('.home-match-record h3').innerText(), 'Why Avery is suggested');
    assert.match(await match.locator('.home-match-candidates').innerText(), /Availability unconfirmed/);
    assert.notEqual(await match.evaluate(node => getComputedStyle(node).transform), 'none', 'The companion window is angled');
    if (width >= 1440) assert.ok(await match.evaluate(node => node.offsetWidth > 650), 'The companion window is larger than the former card');
    const [photoBox, stageBox, matchBox] = await Promise.all([companion.locator('.home-companion-photo').boundingBox(), companion.locator('.home-companion-stage').boundingBox(), match.boundingBox()]);
    assert.ok(matchBox.x > 0 && matchBox.x + matchBox.width < width, 'The angled window stays inside the viewport');
    if (width >= 768) {
      assert.ok(stageBox.x >= photoBox.x + photoBox.width, 'The example sits to the right of the photo');
    } else {
      assert.ok(stageBox.y >= photoBox.y + photoBox.height, 'The example follows the photo on mobile');
    }
    assert.equal(await companion.getByRole('heading', { name: 'Review before assigning' }).count(), 0);
    const workflow = page.locator('#workflow .ov-pinned-workflow');
    const controls = workflow.locator('[data-workflow-controls]');
    const excerpt = workflow.getByRole('img');
    const stepLabel = workflow.locator('.ov-pinned-heading .ov-section-label');
    assert.equal(await workflow.locator('.ov-section-label').count(), 1, 'The homepage walkthrough uses a single step badge');
    assert.equal(await stepLabel.innerText(), '01 · Find partners');
    const relationships = controls.getByRole('button', { name: 'Relationships' });
    await relationships.click();
    assert.equal(await relationships.getAttribute('aria-pressed'), 'true');
    assert.equal(await stepLabel.innerText(), '02 · Build relationships');
    assert.match(await excerpt.getAttribute('aria-label'), /Maya Chen.*12 verified service hours/);
    await page.keyboard.press('ArrowRight');
    const opportunities = controls.getByRole('button', { name: 'Opportunities' });
    assert.equal(await opportunities.getAttribute('aria-pressed'), 'true');
    assert.equal(await stepLabel.innerText(), '03 · Coordinate opportunities');
    assert.equal(await opportunities.evaluate(node => node === document.activeElement), true);
    assert.match(await excerpt.getAttribute('aria-label'), /Riverside cleanup.*12 confirmed volunteers/);
    const frame = await excerpt.boundingBox();
    assert.ok(frame.x >= 0 && frame.x + frame.width <= width, `Walkthrough frame fits at ${width}px`);
    assert.equal(await excerpt.getByRole('button').count(), 0);
    const faq = page.locator('.home .ov-faq-row').first();
    await faq.locator('summary').click(); assert.equal(await faq.getAttribute('open'), '');
    await faq.hover(); assert.equal(await faq.getAttribute('open'), '');
    await faq.locator('summary').click();
    assert.equal(await page.locator('#questions').getByText('Can I explore Ovelle on the web?', { exact: true }).count(), 0);
    assert.equal(await page.locator('#questions').getByText('Can I try Ovelle without an account?', { exact: true }).count(), 0);
    const supportQuestion = page.locator('#questions summary').filter({ hasText: 'How do I get help with Ovelle?' });
    await supportQuestion.click();
    const support = page.locator('#questions').getByRole('link', { name: 'support@ovelle.org' });
    await support.waitFor();
    assert.equal(await support.getAttribute('href'), 'mailto:support@ovelle.org');
    await supportQuestion.click();
    if (width < 768) {
      const nav = page.locator('.home-mobile-navigation');
      const panel = nav.locator('.ov-mobile-menu');
      const toggle = nav.getByRole('button', { name: 'Menu', exact: true });
      assert.equal(await panel.evaluate(node => node.inert), true);
      await toggle.click();
      const gap = await panel.evaluate(node => node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom);
      assert.equal(gap, 10, 'The mobile header and open menu have a visible gap');
      assert.equal(await panel.evaluate(node => node.inert), false);
      assert.equal(await panel.evaluate(node => node.getAnimations().length), 0, 'Reduced motion opens the menu immediately');
      await page.keyboard.press('Escape');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await toggle.evaluate(node => node === document.activeElement), true);
      assert.equal(await panel.evaluate(node => node.inert), true);
      let attempts = 0;
      await page.route('**/api/download-email', async route => { attempts++; await new Promise(r => setTimeout(r, 150)); await route.fulfill({ status: attempts === 1 ? 503 : 200, json: attempts === 1 ? {error:'Unavailable'} : {sent:true} }); });
      await page.getByLabel('Email address').fill('invalid');
      await page.getByRole('button', { name:'Email me the link' }).click();
      await page.getByText('Enter a valid email address.', {exact:true}).waitFor();
      assert.equal(attempts, 0);
      await page.getByLabel('Email address').fill('reader@example.com');
      await page.getByRole('button', { name: 'Email me the link' }).click();
      await page.getByRole('alert').filter({hasText:'We couldn’t send the link.'}).waitFor();
      assert.equal(await page.getByLabel('Email address').inputValue(), 'reader@example.com');
      await page.getByRole('button', {name:'Try again'}).evaluate(n => { n.click(); n.click(); });
      await page.getByRole('heading', { name: 'Check your inbox.' }).waitFor();
      assert.equal(attempts, 2, 'Repeated clicks while sending must not send another message');
      assert.equal(await page.getByLabel('Email address').inputValue(), 'reader@example.com');
    }
    await page.screenshot({ path: `${output}/home-${width}.png`, fullPage: true });
    if (width === 1440 || width === 390) {
      await page.getByRole('link', { name: 'Image credits' }).click();
      await page.waitForURL(new URL('/image-credits', base).href);
      await page.getByRole('heading', { name: 'Image credits' }).waitFor();
      assert.equal(await page.locator('a[href^="https://www.pexels.com/photo/"]').count(), 3);
    }
    assert.deepEqual(errors, [], `Runtime errors at ${width}`); await page.close();
  }
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'});
  await page.goto(base);
  const pinned = page.locator('#workflow .ov-pinned-workflow[data-pinned]');
  await pinned.waitFor();
  const top = (await pinned.boundingBox()).y;
  const chrome = pinned.locator('.home-app-chrome');
  async function motionAt(progress) {
    await page.evaluate(({top,progress}) => scrollTo(0,top+1800*progress), {top,progress});
    await page.waitForFunction(progress => Math.abs(Number(document.querySelector('#workflow [data-progress]').dataset.progress) - progress) < .002, progress);
    return pinned.evaluate(node => ({
      stage: node.dataset.stage,
      label: node.querySelector('.ov-pinned-heading .ov-section-label').textContent,
      widths: Array.from(node.querySelectorAll('.home-workflow-underline'), bar => new DOMMatrix(getComputedStyle(bar).transform).a),
      opacity: Array.from(node.querySelectorAll('[data-walkthrough-view]'), view => Number(getComputedStyle(view).opacity)),
    }));
  }
  const partners = await motionAt(.1);
  const frameTop = (await chrome.boundingBox()).y;
  const firstBlend = await motionAt(.335);
  const relationships = await motionAt(.5);
  const secondBlend = await motionAt(.665);
  const opportunities = await motionAt(.9);
  assert.deepEqual([partners.stage, relationships.stage, opportunities.stage], ['find', 'enrich', 'follow-up']);
  assert.deepEqual([partners.label, relationships.label, opportunities.label],
    ['01 · Find partners', '02 · Build relationships', '03 · Coordinate opportunities']);
  assert.deepEqual([partners.opacity, relationships.opacity, opportunities.opacity], [[1,0,0], [0,1,0], [0,0,1]]);
  for (const [blend, before, after] of [[firstBlend,partners,relationships], [secondBlend,relationships,opportunities]]) {
    assert.equal(blend.opacity.filter(opacity => opacity > 0 && opacity < 1).length, 2);
    assert.ok(blend.widths.every((width,index) => width > Math.max(before.widths[index],after.widths[index])), 'Both blue underlines stretch before settling');
  }
  assert.ok(Math.abs((await chrome.boundingBox()).y - frameTop) < 1, 'The app frame stays in place as the scroll stage changes');
  assert.deepEqual(await motionAt(.335), firstBlend, 'Scrolling back follows the same geometry and crossfade');
  await page.evaluate(top => scrollTo(0,top+2800),top);
  await page.waitForFunction(() => document.querySelector('#workflow .ov-pinned-viewport').getBoundingClientRect().y < 0);
  await page.waitForFunction(() => document.querySelector('#workflow [data-stage]').dataset.stage === 'follow-up');
  await page.emulateMedia({reducedMotion:'reduce'});
  await pinned.waitFor({state:'detached'});
  assert.equal(await page.locator('#workflow .home-workflow-excerpt').count(), 1);
  await page.close();
  // A 1920px-wide display at 150% scaling exposes 1280 CSS px before browser chrome.
  const scaled = await browser.newPage({
    viewport: {width:1280,height:620}, deviceScaleFactor:1.5, reducedMotion:'no-preference',
  });
  await scaled.goto(base);
  const scaledWorkflow = scaled.locator('#workflow .ov-pinned-workflow');
  const scaledPinned = scaledWorkflow.locator(':scope > .ov-pinned-viewport');
  await scaled.locator('#workflow [data-pinned]').waitFor({timeout:3000});
  await scaled.evaluate(() => document.fonts.ready);
  for (const [progress, stage] of [[.15,'find'], [.5,'enrich'], [.85,'follow-up']]) {
    await scaledWorkflow.evaluate((node, progress) => {
      const box = node.getBoundingClientRect();
      scrollTo(0, scrollY + box.top + (box.height - innerHeight) * progress);
    }, progress);
    await scaled.waitForFunction(({progress, stage}) => {
      const {dataset} = document.querySelector('#workflow [data-pinned]');
      return dataset.stage === stage && Math.abs(Number(dataset.progress) - progress) < .002;
    }, {progress, stage});
    assert.ok(await scaledPinned.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      return Math.abs(bounds.top) < 1 && Array.from(node.children).every(child => {
        const box = child.getBoundingClientRect();
        return box.top >= bounds.top && box.bottom <= bounds.bottom;
      });
    }), `Scaled pinned viewport fits the ${stage} content`);
  }
  await scaled.emulateMedia({reducedMotion:'reduce'});
  await scaled.locator('#workflow [data-pinned]').waitFor({state:'detached'});
  await scaledWorkflow.getByRole('button', {name:'Partners', exact:true}).click();
  assert.equal(await scaledWorkflow.getAttribute('data-stage'), 'find', 'Manual steps still work with Reduce Motion');
  await scaled.close();
  console.log('Ovelle website layout, photo transitions, read-only angled workspace excerpts, photo credits and existing download and workflow interactions verified');
} finally { await browser.close(); }
