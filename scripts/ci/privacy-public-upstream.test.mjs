import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { maskPinnedPublicBuildPaths } from '../privacy-public-upstream.mjs'

test('public build-path exception is limited to the exact pinned upstream binary', () => {
  const path = 'src/cloudflare/stage0/auth/password/vendor/opaque_bg.wasm', bytes = readFileSync(path)
  const upstreamPath = '/home/' + 'runner/'
  assert.ok(bytes.toString('utf8').includes(upstreamPath))
  assert.equal(maskPinnedPublicBuildPaths(path, bytes).includes(upstreamPath), false)
  assert.equal(maskPinnedPublicBuildPaths('other.wasm', bytes).includes(upstreamPath), true)
  assert.equal(maskPinnedPublicBuildPaths(path, Buffer.concat([bytes, Buffer.from('x')])).includes(upstreamPath), true)
})
