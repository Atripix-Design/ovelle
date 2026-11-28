import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { signManifest, verifyManifest } from './manifest.mjs'

const sha = process.env.DELIVERY_SOURCE_SHA
const repo = process.env.GITHUB_REPOSITORY
if (process.env.DELIVERY_SOURCE_EVENT !== 'push' || process.env.DELIVERY_SOURCE_REF !== 'refs/heads/development' || repo !== 'Atripix-Design/ovelle' || !/^[a-f0-9]{40}$/.test(sha ?? '')) throw Error('Expected a development branch push')
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim()
function current() {
  if (execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sha || gh('api', `repos/${repo}/git/ref/heads/development`, '--jq', '.object.sha') !== sha) throw Error('Development source changed')
}
current()
const version = JSON.parse(readFileSync('apps/desktop/package.json', 'utf8')).version
if (!/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)) throw Error('Invalid desktop version')
const asset = `Ovelle-${version}-mac-arm64.dmg`
const file = resolve('release/desktop', asset)
const hash = createHash('sha256')
for await (const chunk of createReadStream(file)) hash.update(chunk)
const digest = hash.digest('hex')
const size = statSync(file).size
const tag = `desktop-dev-${sha}`
const release = JSON.parse(gh('api', `repos/${repo}/releases/tags/${tag}`))
const candidate = release.assets?.find(item => item.name === asset)
if (release.tag_name !== tag || release.draft || !release.prerelease || !candidate || candidate.state !== 'uploaded' || candidate.size !== size || candidate.digest !== `sha256:${digest}` || candidate.browser_download_url !== `https://github.com/${repo}/releases/download/${tag}/${asset}`) throw Error('Published development package does not match verified build')
const privateKey = createPrivateKey(process.env.OVELLE_DEV_UPDATE_SIGNING_KEY ?? '')
const publicPem = readFileSync('scripts/dev-updater/release-signing-public.pem', 'utf8')
const expectedKey = createPublicKey(publicPem).export({ type: 'spki', format: 'der' })
if (!createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).equals(expectedKey)) throw Error('Development signing key does not match pinned public key')
const manifest = signManifest({ sha, asset, digest, size }, privateKey.export({ type: 'pkcs8', format: 'pem' }))
verifyManifest(manifest, publicPem, sha)
const name = 'ovelle-dev-mac-arm64.manifest.json'
const path = resolve(process.env.RUNNER_TEMP ?? '', name)
if (!process.env.RUNNER_TEMP) throw Error('Runner temporary directory required')
writeFileSync(path, manifest, { mode: 0o600 })
const expectedDigest = `sha256:${createHash('sha256').update(manifest).digest('hex')}`
const prior = release.assets.find(item => item.name === name)
if (prior && (prior.state !== 'uploaded' || prior.digest !== expectedDigest || prior.size !== Buffer.byteLength(manifest))) throw Error('Existing signed manifest differs; refusing to replace it')
current()
if (!prior) gh('release', 'upload', tag, path, '--repo', repo)
const published = JSON.parse(gh('api', `repos/${repo}/releases/tags/${tag}`)).assets.find(item => item.name === name)
if (!published || published.state !== 'uploaded' || published.digest !== expectedDigest || published.size !== Buffer.byteLength(manifest) || published.browser_download_url !== `https://github.com/${repo}/releases/download/${tag}/${name}`) throw Error('Signed update manifest readback failed')
console.log(`Verified signed development manifest for ${sha}`)
