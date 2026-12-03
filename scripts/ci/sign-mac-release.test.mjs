import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { signMacRelease } from './sign-mac-release.mjs'

function fixture(t, changes = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ovelle-mac-signing-test-'))
  const sourceDir = join(root, 'unsigned')
  const outputDir = join(root, 'signed')
  mkdirSync(sourceDir)
  for (const architecture of ['arm64', 'x64']) writeFileSync(join(sourceDir, `Ovelle-1.2.3-mac-${architecture}.dmg`), 'unsigned')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = {
    RUNNER_TEMP: root,
    GITHUB_SHA: 'a'.repeat(40),
    OVELLE_MAC_TEAM_ID: 'OVELLETEAM',
    OVELLE_MAC_CERTIFICATE_P12: Buffer.from('fixture certificate').toString('base64'),
    OVELLE_MAC_CERTIFICATE_PASSWORD: 'fixture import password',
    OVELLE_MAC_NOTARY_KEY: Buffer.from('fixture notary key').toString('base64'),
    OVELLE_MAC_NOTARY_KEY_ID: 'OVELLEKEYS',
    OVELLE_MAC_NOTARY_ISSUER_ID: '7daf6127-1234-4025-b22b-01ec988d18a8',
    ...changes.env,
  }
  const commands = []
  const verified = []
  const exec = (tool, args, options) => {
    commands.push({ tool: basename(tool), args, stage: options.stage })
    for (const credential of ['CERTIFICATE_P12', 'CERTIFICATE_PASSWORD', 'NOTARY_KEY', 'NOTARY_KEY_ID', 'NOTARY_ISSUER_ID']) {
      assert.equal(options.env[`OVELLE_MAC_${credential}`], undefined)
    }
    if (changes.fail === options.stage) throw new Error('fixture command failure')
    let stdout = ''
    if (args[0] === 'import') {
      assert.equal(statSync(args[1]).mode & 0o777, 0o600)
      assert.equal(readFileSync(args[1], 'utf8'), 'fixture certificate')
    }
    if (args[0] === 'find-identity') {
      stdout = changes.identities ?? `  1) ${'B'.repeat(40)} "Developer ID Application: Ovelle (${env.OVELLE_MAC_TEAM_ID})"\n     1 valid identities found\n`
    }
    if (args[0] === 'lipo') stdout = changes.architecture ?? (args.at(-1).includes('payload-arm64') ? 'arm64' : 'x86_64')
    if (args[0] === 'create') writeFileSync(args.at(-1), 'signed candidate')
    if (args[0] === 'notarytool') {
      const notaryKey = args[args.indexOf('--key') + 1]
      assert.equal(statSync(notaryKey).mode & 0o777, 0o600)
      assert.equal(readFileSync(notaryKey, 'utf8'), 'fixture notary key')
      assert.ok(!existsSync(join(dirname(notaryKey), 'release.p12')))
      stdout = changes.receipt ?? '{"status":"Accepted"}'
    }
    return { stdout, stderr: '' }
  }
  return {
    commands, verified, outputDir,
    run: () => signMacRelease({ sourceDir, outputDir, version: '1.2.3', env }, {
      exec,
      verify: ({ image, architecture, team }) => {
        assert.equal(team, env.OVELLE_MAC_TEAM_ID)
        assert.equal(readFileSync(image, 'utf8'), 'signed candidate')
        verified.push(architecture)
        if (changes.verifyError) throw new Error('fixture signed verification failure')
      },
    }),
    assertKeychainCleaned: () => {
      const keychain = commands.find(command => command.args[0] === 'create-keychain').args.at(-1)
      assert.ok(commands.some(command => command.args[0] === 'delete-keychain' && command.args[1] === keychain))
      assert.equal(existsSync(dirname(keychain)), false)
      assert.ok(!commands.some(command => command.args[0] === 'list-keychains' || command.args[0] === 'default-keychain'))
    },
  }
}

test('production signing uses the exact imported identity and verifies both stapled artifacts before returning them', t => {
  const testRun = fixture(t)
  testRun.run()
  assert.deepEqual(testRun.verified, ['arm64', 'x64'])
  for (const architecture of testRun.verified) {
    const filename = `Ovelle-1.2.3-mac-${architecture}.dmg`
    const bundle = testRun.commands.find(command => command.stage === `Sign ${architecture} Electron bundle`)
    assert.equal(bundle.tool, basename(process.execPath))
    assert.equal(basename(bundle.args[0]), 'sign-electron-bundle.mjs')
    assert.equal(bundle.args[2], 'Developer ID Application: Ovelle (OVELLETEAM)')
    assert.ok(bundle.args.some(arg => arg.endsWith('release.keychain-db')))
    const image = testRun.commands.find(command => command.stage === 'Sign distribution DMG' && command.args.at(-1).endsWith(filename))
    assert.deepEqual(image.args.slice(0, 2), ['--sign', 'B'.repeat(40)])
    assert.ok(image.args.includes('--timestamp'))
    assert.equal(readFileSync(join(testRun.outputDir, filename), 'utf8'), 'signed candidate')
  }
  assert.equal(testRun.commands.filter(command => command.args[0] === 'stapler').length, 2)
  assert.deepEqual(JSON.parse(readFileSync(join(testRun.outputDir, 'verified-mac-distribution.json'), 'utf8')), {
    sha: 'a'.repeat(40),
    artifacts: ['arm64', 'x64'].map(architecture => ({
      name: `Ovelle-1.2.3-mac-${architecture}.dmg`,
      digest: `sha256:${createHash('sha256').update('signed candidate').digest('hex')}`,
    })),
  })
  testRun.assertKeychainCleaned()
})

test('signing fails closed without credentials, matching identity, correct architecture, notarization or verification', t => {
  for (const [changes, error] of [
    [{ identities: '  0 valid identities found' }, /Expected one valid Developer ID/],
    [{ fail: 'Import Developer ID identity' }, /fixture command failure/],
    [{ architecture: 'x86_64' }, /Expected a native arm64/],
    [{ receipt: '{"status":"Invalid"}' }, /Apple did not accept/],
    [{ receipt: 'partial' }, /unreadable receipt/],
    [{ verifyError: true }, /fixture signed verification failure/],
  ]) {
    const testRun = fixture(t, changes)
    assert.throws(testRun.run, error)
    assert.equal(existsSync(testRun.outputDir), false)
    testRun.assertKeychainCleaned()
  }
  const noCredentials = fixture(t, { env: { OVELLE_MAC_NOTARY_KEY: '' } })
  assert.throws(noCredentials.run, /Missing OVELLE_MAC_NOTARY_KEY/)
  assert.equal(noCredentials.commands.length, 0)
})
