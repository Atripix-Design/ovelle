import { test } from 'node:test'
import assert from 'node:assert/strict'
import { releaseAssets, packageAsset, successfulDevelopmentRun } from './update-policy.mjs'
const sha = 'a'.repeat(40), old = 'b'.repeat(40), tag = `desktop-dev-${sha}`
const base = `https://github.com/Atripix-Design/ovelle/releases/download/${tag}/`
const runs = [{ head_sha: sha, head_branch: 'development', event: 'push', status: 'completed', conclusion: 'success' }]
const manifest = { name: 'ovelle-dev-mac-arm64.manifest.json', state: 'uploaded', size: 100, browser_download_url: base + 'ovelle-dev-mac-arm64.manifest.json' }
const data = { asset: 'Ovelle-0.1.0-mac-arm64.dmg', digest: 'c'.repeat(64), size: 500 }
const dmg = { name: data.asset, state: 'uploaded', size: data.size, digest: `sha256:${data.digest}`, browser_download_url: base + data.asset }
const release = { tag_name: tag, draft: false, prerelease: true, assets: [manifest, dmg] }
test('requires the current development revision, a passing delivery, unique assets and no rollback', () => {
  assert.equal(releaseAssets(sha, runs, release, old, 'ahead').tag, tag)
  assert.equal(packageAsset(release, tag, data).name, data.asset)
  assert.throws(() => releaseAssets(sha, runs, release, old, 'behind'))
  assert.throws(() => releaseAssets(sha, [{...runs[0], conclusion:'failure'}], release, old, 'ahead'))
  assert.throws(() => releaseAssets(sha, runs, {...release, prerelease:false}, old, 'ahead'))
  assert.throws(() => releaseAssets(sha, runs, {...release, assets:[manifest, manifest]}, old, 'ahead'))
  assert.throws(() => packageAsset({...release, assets:[{...dmg, digest:'sha256:wrong'}]}, tag, data))
  assert.throws(() => packageAsset({...release, assets:[{...dmg, browser_download_url:'https://example.com/file'}]}, tag, data))
})

test('checks delivery for the exact development head before requesting package metadata', () => {
  assert.equal(successfulDevelopmentRun(sha, runs), true)
  assert.equal(successfulDevelopmentRun(sha, [
    { ...runs[0], head_sha: old },
    { ...runs[0], event: 'pull_request' },
    { ...runs[0], status: 'in_progress', conclusion: null },
  ]), false)
})
