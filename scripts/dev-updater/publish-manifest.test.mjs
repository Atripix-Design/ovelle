import assert from 'node:assert/strict'
import { spawnSync, execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const script = resolve(import.meta.dirname, 'publish-manifest.mjs')
test('publisher signs only the matching development artifact and refuses an unrelated key or altered release', () => {
  const dir = mkdtempSync(join(root, '.dev-sign-test-'))
  try {
    const sha = 'a'.repeat(40), tag = `desktop-dev-${sha}`, repo = 'Atripix-Design/ovelle'
    const name = 'Ovelle-0.1.0-mac-arm64.dmg', body = 'verified package'
    const keys = generateKeyPairSync('ed25519')
    const key = keys.privateKey.export({ type: 'pkcs8', format: 'pem' })
    const pub = keys.publicKey.export({ type: 'spki', format: 'pem' })
    mkdirSync(join(dir, 'apps/desktop'), { recursive: true })
    mkdirSync(join(dir, 'release/desktop'), { recursive: true })
    mkdirSync(join(dir, 'scripts/dev-updater'), { recursive: true })
    writeFileSync(join(dir, 'apps/desktop/package.json'), '{"version":"0.1.0"}')
    writeFileSync(join(dir, 'release/desktop', name), body)
    writeFileSync(join(dir, 'scripts/dev-updater/release-signing-public.pem'), pub)
    writeFileSync(join(dir, 'git'), '#!/bin/sh\nprintf "%s\\n" "$SOURCE_SHA"\n')
    chmodSync(join(dir, 'git'), 0o755)
    writeFileSync(join(dir, 'gh'), `#!${process.execPath}
const fs = require('node:fs'), crypto = require('node:crypto');
const args = process.argv.slice(2), sha=process.env.SOURCE_SHA, repo='Atripix-Design/ovelle', tag='desktop-dev-'+sha;
if (args.includes('--jq')) { console.log(sha); process.exit(0) }
if (args[0]==='release') { fs.writeFileSync('uploaded',fs.readFileSync(args[3])); process.exit(0) }
const data=fs.readFileSync('release/desktop/${name}');
const asset={name:'${name}',state:'uploaded',size:data.length,digest:'sha256:'+crypto.createHash('sha256').update(data).digest('hex'),browser_download_url:'https://github.com/'+repo+'/releases/download/'+tag+'/${name}'};
if (process.env.BAD_DIGEST) asset.digest='sha256:wrong';
const assets=[asset];
if(fs.existsSync('uploaded')) { const b=fs.readFileSync('uploaded'); assets.push({name:'ovelle-dev-mac-arm64.manifest.json',state:'uploaded',size:b.length,digest:'sha256:'+crypto.createHash('sha256').update(b).digest('hex'),browser_download_url:'https://github.com/'+repo+'/releases/download/'+tag+'/ovelle-dev-mac-arm64.manifest.json'}) }
console.log(JSON.stringify({tag_name:tag,draft:false,prerelease:true,assets}));
`)
    chmodSync(join(dir, 'gh'), 0o755)
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_REPOSITORY: repo, DELIVERY_SOURCE_EVENT: 'push', DELIVERY_SOURCE_REF: 'refs/heads/development', DELIVERY_SOURCE_SHA: sha, SOURCE_SHA: sha, OVELLE_DEV_UPDATE_SIGNING_KEY: key }
    const run = more => spawnSync(process.execPath, [script], { cwd: dir, env: { ...env, ...more }, encoding: 'utf8' })
    let result = run({ BAD_DIGEST: '1' })
    assert.notEqual(result.status, 0); assert.match(result.stderr, /does not match verified build/)
    result = run({ OVELLE_DEV_UPDATE_SIGNING_KEY: generateKeyPairSync('ed25519').privateKey.export({ type:'pkcs8', format:'pem' }) })
    assert.notEqual(result.status, 0); assert.match(result.stderr, /does not match pinned public key/)
    result = run({})
    assert.equal(result.status, 0, result.stderr)
    assert.ok(readFileSync(join(dir, 'uploaded'), 'utf8').includes('signature'))
  } finally { rmSync(dir, { recursive:true, force:true }) }
})
