import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPackage } from '@electron/asar'
import { inspectDevelopmentArchive } from './inspect-archive.mjs'

test('bootstrap accepts only an archive with a development workflow binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ovelle-asar-'))
  try {
    const src = join(root, 'source'), main = join(src, 'out/main')
    await mkdir(main, { recursive: true })
    await writeFile(join(main, 'index.js'), 'registerWorkflowHandlers(rendererURL, "https://dev.ovelle.org");')
    const archive = join(root, 'app.asar')
    await createPackage(src, archive)
    assert.match(await inspectDevelopmentArchive(archive), /^[a-f0-9]{64}$/)
    await writeFile(join(main, 'index.js'), 'registerWorkflowHandlers(rendererURL, "https://ovelle.org");')
    await createPackage(src, archive)
    await assert.rejects(inspectDevelopmentArchive(archive), /does not prove development/)
    const empty = join(root, 'broken.asar'); await writeFile(empty, 'bad')
    await assert.rejects(inspectDevelopmentArchive(empty), /Invalid app archive/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
