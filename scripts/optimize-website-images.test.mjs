import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

const script = path.resolve('scripts/optimize-website-images.mjs');
test('converts build images and updates cache-safe bundle and HTML references', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ovelle-images-'));
  try {
    await mkdir(path.join(dir, 'assets'));
    await sharp({ create: { width: 10, height: 10, channels: 4, background: '#f08080' } }).png().toFile(path.join(dir, 'assets/photo-abc.png'));
    await writeFile(path.join(dir, 'assets/index-old.js'), 'const photo="/assets/photo-abc.png";');
    await writeFile(path.join(dir, 'index.html'), '<script src="/assets/index-old.js"></script>');
    execFileSync(process.execPath, [script, dir]);
    const assets = await readdir(path.join(dir, 'assets'));
    assert.ok(assets.includes('photo-abc.webp'));
    assert.ok(!assets.includes('photo-abc.png'));
    const bundle = assets.find(name => /^index-[a-f0-9]{16}\.js$/.test(name));
    assert.ok(bundle);
    assert.match(await readFile(path.join(dir, 'index.html'), 'utf8'), new RegExp(bundle.replace('.', '\\.')));
    assert.match(await readFile(path.join(dir, 'assets', bundle), 'utf8'), /photo-abc\.webp/);
    assert.equal((await sharp(path.join(dir, 'assets/photo-abc.webp')).metadata()).format, 'webp');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('rejects unsupported animation instead of silently discarding frames', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ovelle-images-'));
  try {
    await writeFile(path.join(dir, 'animated.gif'), 'fixture');
    assert.throws(() => execFileSync(process.execPath, [script, dir], { stdio: 'pipe' }));
    assert.equal(await readFile(path.join(dir, 'animated.gif'), 'utf8'), 'fixture');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('preserves the stable JPEG and PNG URLs and bytes used by email', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ovelle-email-images-'));
  try {
    await mkdir(path.join(dir, 'email'));
    const name = path.join(dir, 'email', 'ovelle-volunteer-cleanup.jpg');
    const source = await sharp({ create: { width: 12, height: 8, channels: 3, background: '#00598a' } }).jpeg().toBuffer();
    await writeFile(name, source);
    const wave = path.join(dir, 'email', 'ovelle-many-hands-wave.png');
    const waveSource = await sharp({ create: { width: 12, height: 3, channels: 4, background: '#8db8cd' } }).png().toBuffer();
    await writeFile(wave, waveSource);
    execFileSync(process.execPath, [script, dir]);
    assert.deepEqual((await readdir(path.join(dir, 'email'))).sort(), ['ovelle-many-hands-wave.png', 'ovelle-volunteer-cleanup.jpg']);
    assert.deepEqual(await readFile(wave), waveSource);
    assert.deepEqual(await readFile(name), source);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('keeps the browser favicon fallback in the PNG format declared by HTML', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ovelle-favicon-'));
  try {
    const favicon = path.join(dir, 'favicon-32.png');
    const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#00598a' } }).png().toBuffer();
    const markup = '<link rel="icon" type="image/png" href="/favicon-32.png">';
    await writeFile(favicon, png);
    await writeFile(path.join(dir, 'index.html'), markup);
    execFileSync(process.execPath, [script, dir]);
    assert.equal(await readFile(path.join(dir, 'index.html'), 'utf8'), markup);
    assert.deepEqual(await readFile(favicon), png);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
