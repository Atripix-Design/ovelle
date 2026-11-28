import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectDevelopmentArchive } from './inspect-archive.mjs'

const home = homedir(), source = dirname(fileURLToPath(import.meta.url))
const state = join(home, 'Library', 'Application Support', 'Ovelle Development Updater')
const app = join(home, 'Applications', 'Ovelle.app')
const agent = join(home, 'Library', 'LaunchAgents', 'com.ovelle.development-updater.plist')
const expectedPublicKeyHash = 'f03e2bc9d3f6cfc00e91ec3f60561a893ab552d90c22ed16d89ce3c8b5a37502'
const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')
async function putOnce(path, content) {
  try { await writeFile(path, content, { mode: 0o600, flag: 'wx' }) }
  catch (error) { const existing = error.code === 'EEXIST' ? await lstat(path) : null; if (!existing?.isFile() || existing.isSymbolicLink() || !(await readFile(path)).equals(Buffer.from(content))) throw error }
}
export function launchAgentPlist(node, launcher, directory) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>com.ovelle.development-updater</string><key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(launcher)}</string></array><key>RunAtLoad</key><true/><key>StartInterval</key><integer>900</integer><key>StandardOutPath</key><string>${xml(join(directory, 'updater.log'))}</string><key>StandardErrorPath</key><string>${xml(join(directory, 'updater-error.log'))}</string></dict></plist>\n`
}
async function install() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Only the Apple silicon development Mac is supported')
  const directory = await lstat(app)
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw Error('Expected the existing development app')
  const archiveDigest = await inspectDevelopmentArchive(join(app, 'Contents', 'Resources', 'app.asar'))
  const publicPem = await readFile(join(source, 'release-signing-public.pem'))
  const { createPublicKey } = await import('node:crypto')
  const keyHash = createHash('sha256').update(createPublicKey(publicPem).export({ type: 'spki', format: 'der' })).digest('hex')
  if (keyHash !== expectedPublicKeyHash) throw Error('Unexpected development signing trust anchor')
  await mkdir(state, { recursive: true, mode: 0o700 })
  if (!(await lstat(state)).isDirectory() || (await lstat(state)).isSymbolicLink()) throw Error('Invalid updater state directory')
  await chmod(state, 0o700)
  await mkdir(join(state, 'bootstrap-runner'), { recursive: true, mode: 0o700 })
  if (!(await lstat(join(state, 'bootstrap-runner'))).isDirectory() || (await lstat(join(state, 'bootstrap-runner'))).isSymbolicLink()) throw Error('Invalid bootstrap runner directory')
  await mkdir(dirname(agent), { recursive: true, mode: 0o700 })
  await putOnce(join(state, 'release-signing-public.pem'), publicPem)
  const runnerDigests = {}
  for (const name of ['updater.mjs', 'manifest.mjs', 'update-policy.mjs']) {
    const content = await readFile(join(source, name))
    await putOnce(join(state, 'bootstrap-runner', name), content)
    runnerDigests[name] = createHash('sha256').update(content).digest('hex')
  }
  await putOnce(join(state, 'bootstrap-runner.json'), JSON.stringify(runnerDigests) + '\n')
  await putOnce(join(state, 'launcher.mjs'), await readFile(join(source, 'launcher.mjs')))
  await putOnce(join(state, 'installed.json'), JSON.stringify({ sha: null, bootstrap: true, asarDigest: archiveDigest, runnerDigests }) + '\n')
  const plist = launchAgentPlist(process.execPath, join(state, 'launcher.mjs'), state)
  await putOnce(agent, plist)
  const domain = `gui/${process.getuid()}`
  try { execFileSync('/bin/launchctl', ['print', `${domain}/com.ovelle.development-updater`], { stdio: 'ignore' }) }
  catch { execFileSync('/bin/launchctl', ['bootstrap', domain, agent], { stdio: 'inherit' }) }
  console.log('Development updater installed. It will wait for a safe restart opportunity.')
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) install().catch(error => { console.error(error.message); process.exitCode = 1 })
