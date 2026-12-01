import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, realpathSync } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyManifest } from './manifest.mjs'
import { releaseAssets, packageAsset, successfulDevelopmentRun } from './update-policy.mjs'

const repository = 'Atripix-Design/ovelle'
const manifestName = 'ovelle-dev-mac-arm64.manifest.json'
const home = homedir()
const appPath = join(home, 'Applications', 'Ovelle.app')
const stateDir = join(home, 'Library', 'Application Support', 'Ovelle Development Updater')
const gatePath = join(home, 'Library', 'Application Support', '@ovelle', 'desktop', 'development-updater', 'gate.sock')
const trustedKeyPath = join(stateDir, 'release-signing-public.pem')
const ghPath = '/opt/homebrew/bin/gh'
// This opt-in comes from the user's local LaunchAgent, not from release metadata.
const quitForUpdates = process.env.OVELLE_DEVELOPMENT_AUTO_QUIT === '1'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
function command(file, args, timeout = 60000) {
  try { return execFileSync(file, args, { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim() }
  catch (error) { throw new Error(`Update command failed (${file.split('/').at(-1)}, status ${error.status ?? 'unknown'})`) }
}
function gh(...args) { return command(ghPath, args) }
function head() { return JSON.parse(gh('api', `repos/${repository}/branches/development`)).commit.sha }
export function releaseDownloadUrl(tag, name) {
  if (!/^desktop-dev-[a-f0-9]{40}$/.test(tag) || !(name === manifestName || /^Ovelle-[\w.+-]+-mac-arm64\.dmg$/.test(name))) throw Error('Invalid development asset path')
  return `https://github.com/${repository}/releases/download/${tag}/${name}`
}
function download(tag, name, path, timeoutSeconds) {
  // GitHub's public browser URL works without a token; redirects remain HTTPS.
  command('/usr/bin/curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https', '--max-time', String(timeoutSeconds), '--output', path, releaseDownloadUrl(tag, name)], (timeoutSeconds + 10) * 1000)
}
function running() {
  const executable = join(appPath, 'Contents', 'MacOS', 'Ovelle')
  return command('/bin/ps', ['-axo', 'command=']).split('\n').some(line => { const value = line.trim(); return value === executable || value.startsWith(executable + ' ') })
}
function quitAppNormally() {
  command('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
    ObjC.import('AppKit');
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.ovelle.desktop');
    const expected = ObjC.unwrap($.NSHomeDirectory()) + '/Applications/Ovelle.app';
    for (let index = 0; index < Number(apps.count); index++) {
      const app = apps.objectAtIndex(index);
      if (ObjC.unwrap(app.bundleURL.path) === expected && !app.terminate) {
        throw new Error('Ovelle declined the normal quit request');
      }
    }
  `])
}
function resumeApp() {
  command('/usr/bin/open', ['-g', '-a', appPath])
}
function gate(request) {
  return new Promise(resolve => {
    const socket = createConnection(gatePath); let text = ''
    socket.setTimeout(3000, () => { socket.destroy(); resolve(null) })
    socket.once('connect', () => socket.write(request + '\n'))
    socket.on('data', chunk => { text += chunk.toString(); if (text.length > 2048) { socket.destroy(); resolve(null) } })
    socket.once('end', () => { try { resolve(JSON.parse(text)) } catch { resolve(null) } })
    socket.once('error', () => resolve(null))
  })
}
async function digestFile(path) {
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink()) throw Error('Expected a regular update file')
  const hash = createHash('sha256')
  for await (const part of createReadStream(path)) hash.update(part)
  return hash.digest('hex')
}
async function regularDirectory(path) {
  const entry = await lstat(path)
  if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error('Expected a real app directory')
}
/** Move only verified staged bundles. The old app stays in a unique backup. */
export async function swapBundles(current, candidate, backup, move = rename) {
  await regularDirectory(current)
  await regularDirectory(candidate)
  await move(current, backup)
  try { await move(candidate, current) } catch (error) { await move(backup, current); throw error }
}
async function verifiedDownload(tag, data, temp) {
  const cache = join(stateDir, 'downloads')
  await mkdir(cache, { recursive: true, mode: 0o700 }); await regularDirectory(cache); await chmod(cache, 0o700)
  const cached = join(cache, `${data.sha}-${data.digest}.dmg`)
  try {
    const info = await lstat(cached)
    if (!info.isFile() || info.isSymbolicLink() || info.size !== data.size) throw Error('Invalid cached development package')
    // A busy app can reuse the download without hashing it every poll. The
    // installer checks the full digest before mounting any cached package.
    return { path: cached, downloaded: false }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const downloaded = join(temp, data.asset)
  download(tag, data.asset, downloaded, 20 * 60)
  const file = await lstat(downloaded)
  if (!file.isFile() || file.isSymbolicLink() || file.size !== data.size || await digestFile(downloaded) !== data.digest) throw Error('Downloaded package failed verification')
  await rename(downloaded, cached)
  return { path: cached, downloaded: true }
}

async function restartReadiness(installed) {
  if (!running()) return { running: false, safe: true }
  const status = await gate('status')
  if (status && status.revision !== installed) throw Error('Running app differs from the verified baseline')
  return { running: true, safe: status?.safe === true }
}

async function oneUpdate() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('This updater is limited to the development Apple silicon Mac')
  await regularDirectory(appPath)
  // Bootstrap establishes this baseline from a verified development package.
  const baseline = JSON.parse(await readFile(join(stateDir, 'installed.json'), 'utf8'))
  if (!baseline || !(baseline.bootstrap === true && baseline.sha === null || /^[a-f0-9]{40}$/.test(baseline.sha)) || !/^[a-f0-9]{64}$/.test(baseline.asarDigest)) throw Error('Invalid installed development baseline')
  const installed = baseline.sha
  const sha = head()
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Invalid development revision')
  if (installed === sha) return
  const runs = JSON.parse(gh('api', `repos/${repository}/actions/workflows/ci.yml/runs?branch=development&event=push&head_sha=${sha}&per_page=20`)).workflow_runs
  if (!successfulDevelopmentRun(sha, runs)) {
    console.log('Waiting for successful development delivery.')
    return
  }
  const comparison = installed ? JSON.parse(gh('api', `repos/${repository}/compare/${installed}...${sha}`)).status : null
  const tag = `desktop-dev-${sha}`
  const release = JSON.parse(gh('api', `repos/${repository}/releases/tags/${tag}`))
  const { manifest } = releaseAssets(sha, runs, release, installed, comparison)
  const temp = await mkdtemp(join(stateDir, 'download-'))
  let mount, staging, mounted = false, shouldRestart = false
  try {
    const manifestPath = join(temp, manifestName)
    download(tag, manifestName, manifestPath, 60)
    const manifestFile = await lstat(manifestPath)
    if (!manifestFile.isFile() || manifestFile.isSymbolicLink() || manifestFile.size !== manifest.size || manifestFile.size > 4096) throw Error('Downloaded update manifest has an invalid size')
    const envelope = await readFile(manifestPath, 'utf8')
    const data = verifyManifest(envelope, await readFile(trustedKeyPath, 'utf8'), sha)
    packageAsset(release, tag, data)
    const image = await verifiedDownload(tag, data, temp)
    const restart = await restartReadiness(installed)
    if (!restart.safe && !quitForUpdates) {
      if (image.downloaded) console.log(`Downloaded verified development revision ${sha}; waiting for a safe restart.`)
      return
    }
    if (await digestFile(join(appPath, 'Contents', 'Resources', 'app.asar')) !== baseline.asarDigest) throw Error('Installed development app differs from the verified baseline')
    if (!image.downloaded && await digestFile(image.path) !== data.digest) throw Error('Cached package failed verification')
    mount = join(temp, 'mount'); await mkdir(mount, { mode: 0o700 })
    command('/usr/bin/hdiutil', ['attach', image.path, '-readonly', '-nobrowse', '-mountpoint', mount], 120000)
    mounted = true
    staging = await mkdtemp(join(home, 'Applications', '.ovelle-development-stage-'))
    const candidate = join(staging, 'Ovelle.app')
    command('/usr/bin/ditto', [join(mount, 'Ovelle.app'), candidate], 180000)
    const asarDigest = await digestFile(join(candidate, 'Contents', 'Resources', 'app.asar'))
    const updaterDir = join(candidate, 'Contents', 'Resources', 'dev-updater')
    await regularDirectory(updaterDir)
    const runnerDigests = Object.fromEntries(await Promise.all(['updater.mjs', 'manifest.mjs', 'update-policy.mjs'].map(async name => [name, await digestFile(join(updaterDir, name))])))
    const plist = join(candidate, 'Contents', 'Info.plist')
    if (command('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist]) !== 'com.ovelle.desktop') throw Error('Unexpected app identifier')
    command('/usr/bin/lipo', ['-verify_arch', 'arm64', join(candidate, 'Contents', 'MacOS', 'Ovelle')])
    if (head() !== sha) throw Error('Development advanced during download')
    const finalRestart = await restartReadiness(installed)
    if ((!finalRestart.safe && !quitForUpdates) || (!restart.running && finalRestart.running)) {
      console.log('The app became busy; update deferred.')
      return
    }
    const wasRunning = finalRestart.running
    if (wasRunning) {
      const ready = finalRestart.safe && (await gate('prepare'))?.ready === true
      if (!ready && !quitForUpdates) { console.log('The app became busy; update deferred.'); return }
      shouldRestart = true
      if (!ready) quitAppNormally()
      for (let i = 0; i < 60 && running(); i++) await pause(500)
      if (running()) throw Error('The app did not exit; no files were replaced')
    } else if (running()) throw Error('The app started while preparing the update')
    const backups = join(home, 'Applications', '.Ovelle-development-backups')
    await mkdir(backups, { recursive: true, mode: 0o700 }); await regularDirectory(backups); await chmod(backups, 0o700)
    const backupDir = await mkdtemp(join(backups, 'previous-'))
    const backup = join(backupDir, 'Ovelle.app')
    await writeFile(join(stateDir, 'install-journal.json'), JSON.stringify({ sha, digest: data.digest, asarDigest, runnerDigests, backup, candidate, wasRunning }) + '\n', { mode: 0o600, flag: 'wx' })
    await swapBundles(appPath, candidate, backup)
    if (wasRunning) {
      resumeApp()
      shouldRestart = false
      let verified = false
      for (let i = 0; i < 90; i++) { const next = await gate('status'); if (next?.revision === sha) { verified = true; break }; await pause(500) }
      if (!verified) throw Error(`The new app did not report its revision; the prior app is preserved at ${backup}`)
    }
    const record = join(stateDir, `installed-${randomUUID()}.tmp`)
    await writeFile(record, JSON.stringify({ sha, digest: data.digest, asarDigest, runnerDigests }) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(record, join(stateDir, 'installed.json'))
    await unlink(join(stateDir, 'install-journal.json'))
    console.log(`Installed verified development revision ${sha}; previous app retained at ${backup}`)
  } catch (error) {
    if (await exists(join(stateDir, 'install-journal.json'))) await recoverInterruptedInstall()
    else if (shouldRestart && !running()) resumeApp()
    throw error
  } finally {
    let detached = !mounted
    if (mounted) { try { command('/usr/bin/hdiutil', ['detach', mount], 120000); detached = true } catch { /* Keep the mount path for later inspection. */ } }
    if (detached) await rm(temp, { recursive: true, force: true })
    if (staging) await rm(staging, { recursive: true, force: true })
  }
}

function validRunnerDigests(value) {
  return value && Object.keys(value).sort().join(',') === 'manifest.mjs,update-policy.mjs,updater.mjs' && Object.values(value).every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
}
async function runnerMatches(app, expected) {
  if (!validRunnerDigests(expected)) return false
  try {
    for (const name of ['manifest.mjs', 'update-policy.mjs', 'updater.mjs']) {
      if (await digestFile(join(app, 'Contents', 'Resources', 'dev-updater', name)) !== expected[name]) return false
    }
    return true
  } catch { return false }
}
async function exists(path) {
  try { await lstat(path); return true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}
async function recoverInterruptedInstall() {
  const journalPath = join(stateDir, 'install-journal.json')
  let journal
  try { journal = JSON.parse(await readFile(journalPath, 'utf8')) } catch (error) { if (error.code === 'ENOENT') return false; throw error }
  const backupRoot = join(home, 'Applications', '.Ovelle-development-backups') + '/'
  const stageRoot = join(home, 'Applications', '.ovelle-development-stage-')
  if (!journal || !/^[a-f0-9]{40}$/.test(journal.sha) || !/^[a-f0-9]{64}$/.test(journal.digest) || !/^[a-f0-9]{64}$/.test(journal.asarDigest) || !validRunnerDigests(journal.runnerDigests) || typeof journal.backup !== 'string' || typeof journal.candidate !== 'string' || !journal.backup.startsWith(backupRoot) || !journal.candidate.startsWith(stageRoot) || !journal.backup.endsWith('/Ovelle.app') || !journal.candidate.endsWith('/Ovelle.app') || resolve(journal.backup) !== journal.backup || resolve(journal.candidate) !== journal.candidate || typeof journal.wasRunning !== 'boolean') throw Error('Invalid update recovery journal')
  const current = await exists(appPath), backup = await exists(journal.backup)
  if (running()) {
    const active = await gate('status')
    if (current && backup && active?.revision === journal.sha && await digestFile(join(appPath, 'Contents', 'Resources', 'app.asar')) === journal.asarDigest && await runnerMatches(appPath, journal.runnerDigests)) {
      const record = join(stateDir, `installed-${randomUUID()}.tmp`)
      await writeFile(record, JSON.stringify({ sha: journal.sha, digest: journal.digest, asarDigest: journal.asarDigest, runnerDigests: journal.runnerDigests }) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(record, join(stateDir, 'installed.json'))
      await unlink(journalPath)
      console.log('Confirmed the installed development app after an interrupted update.')
    } else console.log('Interrupted update requires the app to exit before recovery.')
    return true
  }
  if (!current && backup) {
    await regularDirectory(journal.backup); await rename(journal.backup, appPath)
  } else if (current && backup) {
    await regularDirectory(appPath); await regularDirectory(journal.backup)
    const failed = join(dirname(journal.backup), 'interrupted-candidate.app')
    if (await exists(failed)) throw Error('Recovery destination already exists')
    await rename(appPath, failed)
    try { await rename(journal.backup, appPath) } catch (error) { await rename(failed, appPath); throw error }
  } else if (!current) throw Error('Neither the installed app nor its backup can be found')
  else if (!await exists(journal.candidate)) throw Error('The interrupted install has no recoverable backup')
  await unlink(journalPath)
  if (journal.wasRunning) resumeApp()
  console.log('Recovered the previous development app after an interrupted update.')
  return true
}

export async function runUpdater() {
  await mkdir(stateDir, { recursive: true, mode: 0o700 }); await regularDirectory(stateDir); await chmod(stateDir, 0o700)
  const lock = join(stateDir, 'updater.lock')
  try { await mkdir(lock, { mode: 0o700 }) } catch (error) {
    if (error.code !== 'EEXIST') throw error
    let owner
    try { owner = Number(await readFile(join(lock, 'pid'), 'utf8')) } catch { throw Error('Updater lock has no owner; refusing automatic recovery') }
    if (!Number.isSafeInteger(owner) || owner < 2) throw Error('Updater lock has an invalid owner')
    try { process.kill(owner, 0); console.log('An updater is already running.'); return } catch (probe) { if (probe.code !== 'ESRCH') throw probe }
    // Keep stale locks as evidence; rename atomically rather than deleting an unknown directory.
    await rename(lock, join(stateDir, `stale-lock-${randomUUID()}`))
    await mkdir(lock, { mode: 0o700 })
  }
  await writeFile(join(lock, 'pid'), String(process.pid), { mode: 0o600, flag: 'wx' })
  try { if (!await recoverInterruptedInstall()) await oneUpdate() } finally { await rm(lock, { recursive: true, force: true }) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) runUpdater().catch(error => { console.error(error.message); process.exitCode = 1 })
