import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { releaseDownloadUrl, swapBundles } from './updater.mjs'

test('bundle replacement preserves the previous app and rolls back if installation fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ovelle-swap-'))
  const current = join(root, 'current.app'), candidate = join(root, 'candidate.app'), backup = join(root, 'backup.app')
  try {
    await mkdir(current); await mkdir(candidate)
    await writeFile(join(current, 'version'), 'old'); await writeFile(join(candidate, 'version'), 'new')
    let moves = 0
    await assert.rejects(swapBundles(current, candidate, backup, async (from, to) => {
      moves++
      if (moves === 2) throw Error('simulated interruption')
      await rename(from, to)
    }), /simulated interruption/)
    assert.equal(await readFile(join(current, 'version'), 'utf8'), 'old')
    assert.equal(await readFile(join(candidate, 'version'), 'utf8'), 'new')
    await swapBundles(current, candidate, backup)
    assert.equal(await readFile(join(current, 'version'), 'utf8'), 'new')
    assert.equal(await readFile(join(backup, 'version'), 'utf8'), 'old')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('an interrupted replacement restores and retains both bundles on the next run', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ovelle-recovery-'))
  const apps = join(home, 'Applications'), state = join(home, 'Library/Application Support/Ovelle Development Updater')
  const current = join(apps, 'Ovelle.app'), backup = join(apps, '.Ovelle-development-backups/previous-test/Ovelle.app')
  const candidate = join(apps, '.ovelle-development-stage-test/Ovelle.app')
  try {
    await mkdir(current, { recursive: true }); await mkdir(backup, { recursive: true }); await mkdir(state, { recursive: true })
    await writeFile(join(current, 'version'), 'new'); await writeFile(join(backup, 'version'), 'old')
    await writeFile(join(state, 'install-journal.json'), JSON.stringify({ sha:'a'.repeat(40), digest:'b'.repeat(64), asarDigest:'c'.repeat(64), runnerDigests:{'updater.mjs':'d'.repeat(64),'manifest.mjs':'e'.repeat(64),'update-policy.mjs':'f'.repeat(64)}, backup, candidate, wasRunning:false }))
    const module = pathToFileURL(join(import.meta.dirname, 'updater.mjs')).href
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `import { runUpdater } from ${JSON.stringify(module)}; await runUpdater()`], { env:{ ...process.env, HOME:home }, encoding:'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(await readFile(join(current, 'version'), 'utf8'), 'old')
    assert.equal(await readFile(join(apps, '.Ovelle-development-backups/previous-test/interrupted-candidate.app/version'), 'utf8'), 'new')
  } finally { await rm(home, { recursive:true, force:true }) }
})

test('launcher reaches the independent recovery runner when the app bundle is missing', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ovelle-launcher-'))
  const apps = join(home, 'Applications'), state = join(home, 'Library/Application Support/Ovelle Development Updater')
  const current = join(apps, 'Ovelle.app'), backup = join(apps, '.Ovelle-development-backups/previous-test/Ovelle.app')
  const candidate = join(apps, '.ovelle-development-stage-test/Ovelle.app'), runner = join(state, 'bootstrap-runner')
  try {
    await mkdir(backup, { recursive: true }); await mkdir(runner, { recursive: true }); await mkdir(candidate, { recursive:true })
    await writeFile(join(backup, 'version'), 'old')
    const hashes = {}
    for (const name of ['updater.mjs', 'manifest.mjs', 'update-policy.mjs']) {
      await copyFile(join(import.meta.dirname, name), join(runner, name))
      hashes[name] = createHash('sha256').update(await readFile(join(runner, name))).digest('hex')
    }
    await copyFile(join(import.meta.dirname, 'launcher.mjs'), join(state, 'launcher.mjs'))
    await writeFile(join(state, 'bootstrap-runner.json'), JSON.stringify(hashes))
    await writeFile(join(state, 'installed.json'), JSON.stringify({ sha:'1'.repeat(40), runnerDigests:hashes }))
    await writeFile(join(state, 'install-journal.json'), JSON.stringify({ sha:'a'.repeat(40), digest:'b'.repeat(64), asarDigest:'c'.repeat(64), runnerDigests:hashes, backup, candidate, wasRunning:false }))
    const result = spawnSync(process.execPath, [join(state, 'launcher.mjs')], { env:{ ...process.env, HOME:home }, encoding:'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(await readFile(join(current, 'version'), 'utf8'), 'old')
  } finally { await rm(home, { recursive:true, force:true }) }
})

test('the updater entry point runs when invoked through a symlinked path', async () => {
  const home = await mkdtemp(join(tmpdir(), 'ovelle-entry-'))
  try {
    const link = join(home, 'updater-link.mjs')
    await symlink(join(import.meta.dirname, 'updater.mjs'), link)
    const result = spawnSync(process.execPath, [link], { env:{ ...process.env, HOME:home }, encoding:'utf8' })
    if (process.platform !== 'darwin' || process.arch !== 'arm64') {
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /limited to the development Apple silicon Mac/)
    }
  } finally { await rm(home, { recursive:true, force:true }) }
})

test('public downloads are restricted to the exact development release and asset names', () => {
  const tag = `desktop-dev-${'a'.repeat(40)}`
  assert.equal(releaseDownloadUrl(tag, 'ovelle-dev-mac-arm64.manifest.json'), `https://github.com/Atripix-Design/ovelle/releases/download/${tag}/ovelle-dev-mac-arm64.manifest.json`)
  assert.throws(() => releaseDownloadUrl(tag, '../manifest'))
  assert.throws(() => releaseDownloadUrl('desktop-prod-' + 'a'.repeat(40), 'Ovelle-0.1.0-mac-arm64.dmg'))
})
