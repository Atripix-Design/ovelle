import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const architectures = { arm64: 'arm64', x64: 'x86_64' }
const bundleIdentifier = 'com.ovelle.desktop'

function runTool(tool, args) {
  const result = spawnSync(tool, args, { encoding: 'utf8', timeout: 120_000 })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${tool} ${args[0]} failed: ${result.stderr?.trim() || result.stdout?.trim() || result.signal || result.status}`)
  }
  return { stdout: result.stdout, stderr: result.stderr }
}

function signatureMetadata(run, path) {
  return run('/usr/bin/codesign', ['--display', '--verbose=4', path]).stderr
}

// Verify the final transport container and its actual contents on the release Mac.
// Apple recommends stapling the outer distribution container in this layout.
export function verifyMacDistribution({ image, architecture, team }, run = runTool) {
  if (architecture !== 'arm64' && architecture !== 'x64') throw new Error('Expected arm64 or x64')
  if (typeof team !== 'string' || !/^[A-Z0-9]{10}$/.test(team)) throw new Error('Expected the Apple Developer Team ID')
  if (typeof image !== 'string' || !image.endsWith('.dmg') || !statSync(image).isFile()) throw new Error('Expected a DMG file')
  const dmg = resolve(image)
  const developerId = 'anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
    + ` and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "${team}"`
  run('/usr/bin/codesign', ['--verify', '--strict', '--test-requirement', `=${developerId}`, dmg])
  if (!/^Timestamp=.+$/m.test(signatureMetadata(run, dmg))) throw new Error('DMG signature has no secure timestamp')
  run('/usr/bin/xcrun', ['stapler', 'validate', dmg])

  const mount = mkdtempSync(join(tmpdir(), 'ovelle-mac-distribution-'))
  let attached = false
  try {
    run('/usr/bin/hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount])
    attached = true
    const app = join(mount, 'Ovelle.app')
    run('/usr/bin/codesign', ['--verify', '--strict', '--test-requirement', `=${developerId} and identifier "${bundleIdentifier}"`, app])
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    const metadata = signatureMetadata(run, app)
    if (!/^Timestamp=.+$/m.test(metadata)) throw new Error('App signature has no secure timestamp')
    if (!/^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*\bruntime\b[^)]*\)/mi.test(metadata)) {
      throw new Error('App signature does not enable Hardened Runtime')
    }
    const executable = join(app, 'Contents', 'MacOS', 'Ovelle')
    const actualArchitecture = run('/usr/bin/xcrun', ['lipo', '-archs', executable]).stdout.trim()
    if (actualArchitecture !== architectures[architecture]) throw new Error(`Unexpected Mach-O architecture: ${actualArchitecture}`)
  } finally {
    if (attached) run('/usr/bin/hdiutil', ['detach', mount])
    rmdirSync(mount)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 5) {
    throw new Error('Usage: node scripts/ci/verify-mac-distribution.mjs <arm64|x64> <team-id> <file.dmg>')
  }
  if (process.platform !== 'darwin') throw new Error('Mac distribution verification requires macOS with Xcode command-line tools')
  const [architecture, team, image] = process.argv.slice(2)
  verifyMacDistribution({ architecture, team, image })
  console.log(`Verified ${architecture} Mac distribution signature, Hardened Runtime and stapled DMG ticket`)
}
