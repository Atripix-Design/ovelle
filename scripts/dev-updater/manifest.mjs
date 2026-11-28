import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

// These fields are signed as bytes, not reconstructed from untrusted JSON.
export function signManifest({ sha, asset, digest, size }, privatePem) {
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^Ovelle-[\w.+-]+-mac-arm64\.dmg$/.test(asset) || !/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(size) || size < 1) throw Error('Invalid development update metadata')
  const key = createPrivateKey(privatePem)
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Expected an Ed25519 signing key')
  const payload = Buffer.from(JSON.stringify({ schema: 1, repository: 'Atripix-Design/ovelle', channel: 'development', sha, asset, digest, size }))
  return JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') }) + '\n'
}

export function verifyManifest(envelope, publicPem, expectedSha) {
  if (!/^[a-f0-9]{40}$/.test(expectedSha) || typeof envelope !== 'string' || envelope.length > 4096) throw Error('Invalid update envelope')
  const parsed = JSON.parse(envelope)
  if (!parsed || Object.keys(parsed).sort().join(',') !== 'payload,signature' || typeof parsed.payload !== 'string' || typeof parsed.signature !== 'string') throw Error('Invalid update envelope')
  const payload = Buffer.from(parsed.payload, 'base64')
  const signature = Buffer.from(parsed.signature, 'base64')
  const key = createPublicKey(publicPem)
  if (key.asymmetricKeyType !== 'ed25519' || signature.length !== 64 || !verify(null, payload, key, signature)) throw Error('Untrusted development update')
  const data = JSON.parse(payload.toString('utf8'))
  if (!data || Object.keys(data).sort().join(',') !== 'asset,channel,digest,repository,schema,sha,size' || data.schema !== 1 || data.repository !== 'Atripix-Design/ovelle' || data.channel !== 'development' || data.sha !== expectedSha || !/^Ovelle-[\w.+-]+-mac-arm64\.dmg$/.test(data.asset) || !/^[a-f0-9]{64}$/.test(data.digest) || !Number.isSafeInteger(data.size) || data.size < 1) throw Error('Invalid development update metadata')
  return data
}
