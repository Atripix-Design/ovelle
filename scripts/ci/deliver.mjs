import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { deployWorker } from './deploy-worker.mjs'
import { requireCurrentDeliverySource } from './verify-delivery-source.mjs'

const environment = process.argv[2]
if (!['development', 'production'].includes(environment)) throw new Error('Expected development or production')
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
if (!/^[a-f0-9]{32}$/.test(accountId ?? '') || !process.env.CLOUDFLARE_API_TOKEN) {
  throw new Error('Configure CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in GitHub Actions')
}
const root = resolve(import.meta.dirname, '../..')
const wrangler = resolve(root, 'node_modules/.bin/wrangler')
const version = JSON.parse(readFileSync(resolve(root, 'apps/desktop/package.json'), 'utf8')).version
if (!/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)) throw new Error('Invalid desktop version')
const deployEnv = { ...process.env }
delete deployEnv.GH_TOKEN
const uploadEnv = { ...deployEnv }
delete uploadEnv.OVELLE_PRODUCTION_AUTH_SECRETS
delete uploadEnv.OVELLE_PRODUCTION_SQUARE_SECRETS
const bucket = `ovelle-storage-${environment}`
function checkSource() {
  if (requireCurrentDeliverySource() !== environment) throw new Error('R2 upload environment does not match the current release source')
}
function verifiedReleaseAsset(filename) {
  const repository = 'Atripix-Design/ovelle'
  const sha = process.env.DELIVERY_SOURCE_SHA
  const tag = `desktop-${environment === 'production' ? 'prod' : 'dev'}-${sha}`
  const taggedSource = execFileSync('gh', ['api', `repos/${repository}/git/ref/tags/${tag}`, '--jq', '.object.sha'], { encoding: 'utf8' }).trim()
  if (taggedSource !== sha) throw new Error('Published release tag does not match the current release source')
  const release = JSON.parse(execFileSync('gh', ['api', `repos/${repository}/releases/tags/${tag}`], { encoding: 'utf8' }))
  const asset = release.assets?.find(item => item.name === filename)
  if (release.tag_name !== tag || release.draft !== false || release.prerelease !== (environment === 'development') ||
      asset?.state !== 'uploaded' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? '') || !Number.isSafeInteger(asset.size) ||
      asset.browser_download_url !== `https://github.com/${repository}/releases/download/${tag}/${filename}`) {
    throw new Error(`Published release does not verify ${filename} for multipart upload`)
  }
  return { sha256: asset.digest.slice(7), size: asset.size }
}
let multipartClient, multipartUpload
try {
  for (const suffix of ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64.exe']) {
    const filename = `Ovelle-${version}-${suffix}`
    const key = `releases/desktop/${filename}`
    const file = resolve(root, 'release/desktop', filename)
    const contentType = filename.endsWith('.dmg') ? 'application/x-apple-diskimage' : 'application/octet-stream'
    const disposition = `attachment; filename="${filename}"`
    try {
      execFileSync(wrangler, ['r2', 'object', 'put', `${bucket}/${key}`, '--file', file,
        '--content-type', contentType, '--content-disposition', disposition, '--cache-control', 'no-store', '--remote'],
      { cwd: root, env: uploadEnv, stdio: ['ignore', 'inherit', 'pipe'] })
    } catch (error) {
      const message = stripVTControlCharacters(error.stderr?.toString() ?? '')
      const endpoint = `/accounts/${accountId}/r2/buckets/${bucket}/objects/${key}`
      const transient = [500, 502, 503, 504].some(status => message.includes(`Failed to fetch ${endpoint} - ${status}:`))
      if (!transient) throw new Error(`Could not upload ${filename} through the Cloudflare R2 API`)
      checkSource()
      const expected = verifiedReleaseAsset(filename)
      if (!multipartClient) {
        const multipart = await import('./upload-r2-multipart.mjs')
        multipartClient = await multipart.createR2MultipartClient(accountId, uploadEnv.CLOUDFLARE_API_TOKEN)
        multipartUpload = multipart.uploadVerifiedMultipart
      }
      console.log(`Cloudflare R2 rejected the single upload for ${filename}; retrying with multipart and SHA-256 readback`)
      await multipartUpload(multipartClient, { Bucket: bucket, Key: key }, file, expected, {
        ContentType: contentType, ContentDisposition: disposition, CacheControl: 'no-store',
      }, checkSource)
    }
  }
  if (multipartClient) checkSource()
} finally { multipartClient?.destroy() }
deployWorker(environment, deployEnv)
