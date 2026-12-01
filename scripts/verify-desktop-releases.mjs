import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { verifyRemote } from './ci/verify-network.mjs'
import { verifyLegacyResponse } from './ci/verify-legacy-download.mjs'
import { assertPresignedDownload, assertReleaseSample, releaseSample } from './desktop-release-validation.mjs'

const version = JSON.parse(readFileSync(resolve(import.meta.dirname, '../apps/desktop/package.json'), 'utf8')).version
const filenames = [
  `Ovelle-${version}-mac-arm64.dmg`,
  `Ovelle-${version}-mac-x64.dmg`,
  `Ovelle-${version}-win-x64.exe`,
]

const mode = process.argv[2]
if (mode && !['local', 'development', 'production'].includes(mode)) throw new Error('Expected local, development or production')
const releaseDir = resolve(process.env.OVELLE_RELEASE_DIR || 'release/desktop')
const environments = mode === 'local' ? ['local'] : mode ? [mode] : ['development', 'production']
for (const environment of environments) {
  if (environment !== 'local') {
    const base = environment === 'production' ? 'https://ovelle.org' : 'https://dev.ovelle.org'
    await verifyRemote(`${environment} health`, async signal => {
      const response = await fetch(`${base}/health`, { signal })
      const health = await response.json()
      if (!response.ok || health.application !== 'ovelle' || health.environment !== environment || health.database !== true) {
        throw new Error(`${environment} Worker health or D1 binding did not verify`)
      }
    })
  }
  const cdnHost = environment === 'production' ? 'cdn.ovelle.org' : 'cdn.dev.ovelle.org'
  for (const filename of filenames) {
    const path = join(releaseDir, filename)
    const size = statSync(path).size
    if (size < 1_000_000 || size > 300 * 1024 * 1024) throw new Error(`Unexpected package size: ${path}`)
    const { marker, start, range } = releaseSample({ filename, size })
    const descriptor = openSync(path, 'r')
    try {
      const header = Buffer.alloc(marker.length)
      if (readSync(descriptor, header, 0, header.length, start) !== header.length || header.toString('ascii') !== marker) {
        throw new Error(`Invalid package signature: ${path}`)
      }
    } finally { closeSync(descriptor) }
    if (environment === 'local') continue
    const base = environment === 'production' ? 'https://ovelle.org' : 'https://dev.ovelle.org'
    const cdnUrl = `https://${cdnHost}/releases/desktop/${filename}?v=${Date.now()}`
    await verifyRemote(`${cdnHost} metadata ${filename}`, async signal => {
      const metadata = await fetch(cdnUrl, { method: 'HEAD', signal })
      if (!metadata.ok || !metadata.headers.get('cache-control')?.includes('no-store')) {
        throw new Error(`${cdnHost} missing no-store metadata: ${filename} (${metadata.status})`)
      }
      await metadata.body?.cancel()
    })
    await verifyRemote(`${cdnHost} sample ${filename}`, async signal => {
      const cdn = await fetch(cdnUrl, { headers: { Range: range }, signal })
      await assertReleaseSample(cdn, { filename, size })
    })
    const legacy = `${base}/downloads/${filename}`
    const currentMetadata = response => response.status === 200
      && Number(response.headers.get('content-length')) === size
      && response.headers.get('cache-control')?.includes('no-store')
      && response.headers.get('content-disposition')?.includes(filename)
    await verifyLegacyResponse(`${environment} download metadata ${filename}`,
      signal => fetch(legacy, { method: 'HEAD', signal }), currentMetadata)
    await verifyLegacyResponse(`${environment} download ${filename}`,
      signal => fetch(legacy, { redirect: 'manual', signal }), async (response, signal) => {
      if (response.status === 302) {
        const signed = new URL(response.headers.get('location') ?? 'https://invalid.example')
        const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
        assertPresignedDownload(signed, { accountId, environment, filename })
        const sample = await fetch(signed, { headers: { Range: 'bytes=0-0' }, signal })
        try {
          return sample.status === 206 && sample.headers.get('content-disposition')?.includes(filename)
        } finally {
          await sample.body?.cancel()
        }
      }
      return currentMetadata(response)
    })
    console.log(`ovelle ${environment} download verified: ${filename}`)
  }
}
console.log(`ovelle desktop releases verified: ${environments.join(', ')}`)
