import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { verifyMacDistribution } from './verify-mac-distribution.mjs'

function fixture(t, { reject, timestamp = true, runtime = true, binaryArch = 'arm64' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ovelle-dmg-test-'))
  const image = join(directory, 'candidate.dmg')
  writeFileSync(image, '')
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const commands = []
  const run = (tool, args) => {
    const command = [basename(tool), ...args]
    commands.push(command)
    if (reject?.(command)) throw new Error('Apple tool rejected the artifact')
    if (args[0] === '--display') {
      return { stderr: [
        `CodeDirectory v=20500 size=541 flags=${runtime ? '0x10000(runtime)' : '0x0(none)'} hashes=8+7`,
        timestamp ? 'Timestamp=1 Dec 2026 at 12:45:00' : 'Signed Time=1 Dec 2026 at 12:45:00',
      ].join('\n') }
    }
    if (args[0] === 'lipo') return { stdout: binaryArch + '\n' }
    return {}
  }
  return { image, commands, run }
}

test('verifies the distribution identity and ticket, then the mounted bundle and executable', t => {
  const { image, commands, run } = fixture(t)
  verifyMacDistribution({ image, architecture: 'arm64', team: 'OVELLETEAM' }, run)
  assert.deepEqual(commands.map(command => command.slice(0, 2)), [
    ['codesign', '--verify'],
    ['codesign', '--display'],
    ['xcrun', 'stapler'],
    ['hdiutil', 'attach'],
    ['codesign', '--verify'],
    ['codesign', '--verify'],
    ['codesign', '--display'],
    ['xcrun', 'lipo'],
    ['hdiutil', 'detach'],
  ])
  for (const index of [0, 4]) {
    const requirement = commands[index][commands[index].indexOf('--test-requirement') + 1]
    assert.match(requirement, /anchor apple generic/)
    assert.match(requirement, /certificate 1\[field\.1\.2\.840\.113635\.100\.6\.2\.6\] exists/)
    assert.match(requirement, /certificate leaf\[field\.1\.2\.840\.113635\.100\.6\.1\.13\] exists/)
    assert.match(requirement, /certificate leaf\[subject\.OU\] = "OVELLETEAM"/)
  }
  assert.match(commands[4].at(-2), /identifier "com\.ovelle\.desktop"/)
  assert.deepEqual(commands[2], ['xcrun', 'stapler', 'validate', image])
  assert.ok(commands[3].includes('-readonly'))
  assert.ok(commands[3].includes('-noautoopen'))
  assert.ok(commands[5].includes('--deep'))
  assert.ok(commands[5].includes('--strict'))
  assert.equal(existsSync(commands.at(-1).at(-1)), false)
})

test('rejects unsigned images, unsigned bundles and failed notarization validation', t => {
  for (const reject of [
    command => command[0] === 'codesign' && command[1] === '--verify' && command.at(-1).endsWith('.dmg'),
    command => command[0] === 'codesign' && command.includes('--deep'),
    command => command[0] === 'xcrun' && command[1] === 'stapler',
  ]) {
    const { image, commands, run } = fixture(t, { reject })
    assert.throws(() => verifyMacDistribution({ image, architecture: 'arm64', team: 'OVELLETEAM' }, run), /rejected/)
    const mounted = commands.some(command => command[1] === 'attach')
    assert.equal(commands.some(command => command[1] === 'detach'), mounted)
  }
})

test('requires a secure timestamp, hardened runtime, the expected architecture and a valid team ID', t => {
  for (const [options, failure] of [
    [{ timestamp: false }, /secure timestamp/],
    [{ runtime: false }, /Hardened Runtime/],
    [{ binaryArch: 'x86_64' }, /Unexpected Mach-O architecture/],
  ]) {
    const { image, run } = fixture(t, options)
    assert.throws(() => verifyMacDistribution({ image, architecture: 'arm64', team: 'OVELLETEAM' }, run), failure)
  }
  const { image, commands, run } = fixture(t, { binaryArch: 'x86_64' })
  assert.throws(() => verifyMacDistribution({ image, architecture: 'x64', team: 'wrong' }, run), /Team ID/)
  assert.equal(commands.length, 0)
  verifyMacDistribution({ image, architecture: 'x64', team: 'OVELLETEAM' }, run)
})
