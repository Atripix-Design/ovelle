import { spawnSync } from 'node:child_process'
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, rmdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyMacDistribution } from './verify-mac-distribution.mjs'

const architectures = { arm64: 'arm64', x64: 'x86_64' }
const credentials = ['OVELLE_MAC_CERTIFICATE_P12', 'OVELLE_MAC_CERTIFICATE_PASSWORD',
  'OVELLE_MAC_NOTARY_KEY', 'OVELLE_MAC_NOTARY_KEY_ID', 'OVELLE_MAC_NOTARY_ISSUER_ID']
const signer = resolve(import.meta.dirname, 'sign-electron-bundle.mjs')

function runTool(tool, args, { stage, env, timeout = 120_000 }) {
  const result = spawnSync(tool, args, { encoding: 'utf8', env, timeout })
  if (result.error || result.status !== 0) {
    // The Security tool's arguments include keychain and import passwords.
    // Child process errors can include those command lines verbatim.
    throw new Error(`${stage} failed (${result.error?.code || result.signal || result.status})`)
  }
  return { stdout: result.stdout, stderr: result.stderr }
}

function signingInputs(env) {
  for (const key of credentials) {
    if (!env[key]) throw new Error(`Missing ${key} for Mac signing`)
  }
  if (!/^[A-Z0-9]{10}$/.test(env.OVELLE_MAC_TEAM_ID ?? '')) throw new Error('Expected the Apple Developer Team ID')
  if (!/^[A-Z0-9]{10,32}$/.test(env.OVELLE_MAC_NOTARY_KEY_ID)
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(env.OVELLE_MAC_NOTARY_ISSUER_ID)) {
    throw new Error('Expected an App Store Connect team API key ID and issuer ID')
  }
  return {
    team: env.OVELLE_MAC_TEAM_ID,
    certificate: Buffer.from(env.OVELLE_MAC_CERTIFICATE_P12, 'base64'),
    password: env.OVELLE_MAC_CERTIFICATE_PASSWORD,
    notaryKey: Buffer.from(env.OVELLE_MAC_NOTARY_KEY, 'base64'),
    keyId: env.OVELLE_MAC_NOTARY_KEY_ID,
    issuer: env.OVELLE_MAC_NOTARY_ISSUER_ID,
  }
}

function exactIdentity(run, keychain, team) {
  const listing = run('Find imported signing identity', '/usr/bin/security',
    ['find-identity', '-v', '-p', 'codesigning', keychain]).stdout
  const matches = [...listing.matchAll(/^\s*\d+\) ([A-F0-9]{40}) "(Developer ID Application: [^"\r\n]+)"\s*$/gm)]
    .filter(match => match[2].endsWith(` (${team})`))
  if (matches.length !== 1) throw new Error('Expected one valid Developer ID Application identity for the configured team')
  return { hash: matches[0][1], name: matches[0][2] }
}

function readNotaryStatus(receipt) {
  try {
    return JSON.parse(receipt).status
  } catch {
    throw new Error('Apple notarization returned an unreadable receipt')
  }
}

function stageApp(run, source, volume) {
  mkdirSync(volume)
  const mount = mkdtempSync(join(tmpdir(), 'ovelle-unsigned-mount-'))
  let attached = false
  try {
    run('Attach unsigned build artifact', '/usr/bin/hdiutil',
      ['attach', source, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount])
    attached = true
    run('Copy Electron bundle preserving links', '/usr/bin/ditto', [join(mount, 'Ovelle.app'), join(volume, 'Ovelle.app')])
  } finally {
    if (attached) run('Detach build artifact', '/usr/bin/hdiutil', ['detach', mount])
    rmdirSync(mount)
  }
  symlinkSync('/Applications', join(volume, 'Applications'))
}

function digestFile(path) {
  const hash = createHash('sha256')
  const file = openSync(path, 'r')
  const buffer = Buffer.alloc(1024 * 1024)
  try {
    for (let length; (length = readSync(file, buffer)) > 0;) hash.update(buffer.subarray(0, length))
  } finally {
    closeSync(file)
  }
  return `sha256:${hash.digest('hex')}`
}

export function signMacRelease({ sourceDir, outputDir, version, env = process.env }, {
  exec = runTool, verify = verifyMacDistribution,
} = {}) {
  const input = signingInputs(env)
  if (!/^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? '')) throw new Error('Expected the verified production source revision')
  if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version ?? '')) throw new Error('Expected the project release version')
  const filenames = Object.keys(architectures).map(architecture => `Ovelle-${version}-mac-${architecture}.dmg`)
  for (const filename of filenames) {
    if (!statSync(join(sourceDir, filename)).isFile()) throw new Error(`Expected a build artifact for ${filename}`)
  }
  const childEnv = { ...env }
  for (const key of credentials) delete childEnv[key]
  const run = (stage, tool, args, timeout) => exec(tool, args, { stage, env: childEnv, timeout })
  const scratch = mkdtempSync(join(env.RUNNER_TEMP ?? tmpdir(), 'ovelle-mac-signing-'))
  const keychain = join(scratch, 'release.keychain-db')
  const password = randomBytes(24).toString('hex')
  const certificate = join(scratch, 'release.p12')
  const notaryKey = join(scratch, 'notary.p8')
  let created = false
  try {
    writeFileSync(certificate, input.certificate, { mode: 0o600 })
    writeFileSync(notaryKey, input.notaryKey, { mode: 0o600 })
    run('Create isolated signing keychain', '/usr/bin/security', ['create-keychain', '-p', password, keychain])
    created = true
    run('Unlock signing keychain', '/usr/bin/security', ['unlock-keychain', '-p', password, keychain])
    run('Set signing keychain timeout', '/usr/bin/security', ['set-keychain-settings', '-lut', '3600', keychain])
    run('Import Developer ID identity', '/usr/bin/security',
      ['import', certificate, '-k', keychain, '-f', 'pkcs12', '-x', '-P', input.password, '-T', '/usr/bin/codesign'])
    rmSync(certificate)
    run('Grant Apple codesign access to the imported key', '/usr/bin/security',
      ['set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, keychain])
    const identity = exactIdentity(run, keychain, input.team)

    for (const architecture of Object.keys(architectures)) {
      const filename = `Ovelle-${version}-mac-${architecture}.dmg`
      const volume = join(scratch, `payload-${architecture}`)
      const dmg = join(scratch, filename)
      stageApp(run, resolve(sourceDir, filename), volume)
      const app = join(volume, 'Ovelle.app')
      const binary = join(app, 'Contents', 'MacOS', 'Ovelle')
      if (run('Verify build architecture', '/usr/bin/xcrun', ['lipo', '-archs', binary]).stdout.trim() !== architectures[architecture]) {
        throw new Error(`Expected a native ${architecture} Electron bundle`)
      }
      // The lockfile-pinned Electron signer applies its per-binary Darwin
      // entitlements and signs nested code first with secure timestamps.
      run(`Sign ${architecture} Electron bundle`, process.execPath, [
        signer, app, identity.name, keychain,
      ], 15 * 60_000)
      run('Create distribution DMG', '/usr/bin/hdiutil',
        ['create', '-srcfolder', volume, '-volname', 'Ovelle', '-format', 'UDZO', dmg], 10 * 60_000)
      run('Sign distribution DMG', '/usr/bin/codesign', [
        '--sign', identity.hash, '--keychain', keychain, '--timestamp',
        '--identifier', `com.ovelle.desktop.dmg.${architecture}`, dmg,
      ])
      const receipt = run('Submit signed DMG to Apple notarization', '/usr/bin/xcrun', [
        'notarytool', 'submit', dmg, '--key', notaryKey, '--key-id', input.keyId, '--issuer', input.issuer,
        '--wait', '--timeout', '20m', '--output-format', 'json',
      ], 30 * 60_000)
      if (readNotaryStatus(receipt.stdout) !== 'Accepted') throw new Error('Apple did not accept notarization of the signed DMG')
      run('Staple accepted notarization ticket', '/usr/bin/xcrun', ['stapler', 'staple', dmg])
      verify({ image: dmg, architecture, team: input.team },
        (tool, args) => run('Verify signed distribution artifact', tool, args))
    }
    mkdirSync(outputDir)
    const artifacts = filenames.map(name => {
      const path = join(outputDir, name)
      copyFileSync(join(scratch, name), path)
      return { name, digest: digestFile(path) }
    })
    writeFileSync(join(outputDir, 'verified-mac-distribution.json'),
      JSON.stringify({ sha: env.GITHUB_SHA, artifacts }))
  } finally {
    try {
      if (created) run('Delete isolated signing keychain', '/usr/bin/security', ['delete-keychain', keychain])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.platform !== 'darwin') throw new Error('Release signing requires an isolated macOS runner with Xcode tools')
  const [sourceDir, outputDir] = process.argv.slice(2)
  if (!sourceDir || !outputDir || process.argv.length !== 4) throw new Error('Expected unsigned artifact and signed output directories')
  const { version } = JSON.parse(readFileSync(new URL('../../apps/desktop/package.json', import.meta.url), 'utf8'))
  signMacRelease({ sourceDir, outputDir, version })
  console.log('Verified both signed and notarized Mac release artifacts')
}
