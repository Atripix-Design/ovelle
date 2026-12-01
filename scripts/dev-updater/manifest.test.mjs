import { generateKeyPairSync } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signManifest, verifyManifest } from './manifest.mjs'

test('binds a development artifact and its source to an Ed25519 signature', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const input = { sha: 'a'.repeat(40), asset: 'Ovelle-0.1.0-mac-arm64.dmg', digest: 'b'.repeat(64), size: 123 }
  const envelope = signManifest(input, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  const trusted = publicKey.export({ type: 'spki', format: 'pem' })
  assert.deepEqual(verifyManifest(envelope, trusted, input.sha), { schema: 1, repository: 'Atripix-Design/ovelle', channel: 'development', ...input })
  assert.throws(() => verifyManifest(envelope, trusted, 'c'.repeat(40)))
  const tampered = JSON.parse(envelope)
  const payload = JSON.parse(Buffer.from(tampered.payload, 'base64').toString())
  payload.digest = 'c'.repeat(64)
  tampered.payload = Buffer.from(JSON.stringify(payload)).toString('base64')
  assert.throws(() => verifyManifest(JSON.stringify(tampered), trusted, input.sha))
  assert.throws(() => verifyManifest(envelope, generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }), input.sha))
  assert.throws(() => signManifest({ ...input, asset: '../app.dmg' }, privateKey.export({ type: 'pkcs8', format: 'pem' })))
})
