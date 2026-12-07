import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fingerprintBuild } from './build-fingerprint.mjs'

test('fingerprint is path independent and detects content and name changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ovelle-fingerprint-'))
  try {
    for (const dir of ['a', 'b']) {
      await mkdir(join(root, dir, 'main'), { recursive: true })
      await writeFile(join(root, dir, 'main', 'index.js'), 'abc')
    }
    const first = await fingerprintBuild(join(root, 'a'))
    assert.deepEqual(first, await fingerprintBuild(join(root, 'b')))
    assert.equal(first.mainBytes, 3)
    assert.equal(first.fileCount, 1)
    await writeFile(join(root, 'b', 'main', 'index.js'), 'abd')
    assert.notEqual(first.sha256, (await fingerprintBuild(join(root, 'b'))).sha256)
    await writeFile(join(root, 'b', 'main', 'other.js'), 'abc')
    assert.notEqual(first.sha256, (await fingerprintBuild(join(root, 'b'))).sha256)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
