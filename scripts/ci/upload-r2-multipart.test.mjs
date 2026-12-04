import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { uploadVerifiedMultipart, verifyR2Token } from './upload-r2-multipart.mjs'

const account = 'a'.repeat(32)
const token = 'fictional-r2-token'
const tokenId = 'b'.repeat(32)

test('derives R2 credentials from the verified existing token and refuses invalid responses', async () => {
  const paths = []
  const request = async (url, init) => {
    paths.push(url)
    assert.equal(init.headers.Authorization, `Bearer ${token}`)
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    if (paths.length === 1) return new Response(null, { status: 401 })
    return Response.json({ success: true, result: { id: tokenId, status: 'active' } })
  }
  assert.deepEqual(await verifyR2Token(account, token, request), {
    accessKeyId: tokenId, secretAccessKey: createHash('sha256').update(token).digest('hex'),
  })
  assert.deepEqual(paths, [
    `https://api.cloudflare.com/client/v4/accounts/${account}/tokens/verify`,
    'https://api.cloudflare.com/client/v4/user/tokens/verify',
  ])
  await assert.rejects(verifyR2Token(account, token, async () => Response.json({
    success: true, result: { id: tokenId, status: 'disabled' },
  })), /Could not verify/)
  await assert.rejects(verifyR2Token(account, token, async () => { throw new Error(token) }),
    error => error.message.includes('Could not verify') && !error.message.includes(token))
  await assert.rejects(verifyR2Token('incorrect', token, async () => assert.fail('unexpected network')),
    /Invalid Cloudflare publisher/)
})

const target = { Bucket: 'ovelle-storage-development', Key: 'releases/desktop/Ovelle-1.2.3-mac-arm64.dmg' }
const metadata = { ContentType: 'application/x-apple-diskimage', ContentDisposition: 'attachment; filename="Ovelle-1.2.3-mac-arm64.dmg"', CacheControl: 'no-store' }

function artifact(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ovelle-r2-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'fixture.dmg')
  const bytes = Buffer.alloc(16 * 1024 * 1024 + 8, 0x57)
  writeFileSync(path, bytes)
  return { path, expected: { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } }
}

function fakeR2({ mismatchPart, mismatchBody } = {}) {
  const calls = []
  const parts = []
  return { calls, client: { async send(command, { abortSignal }) {
    const name = command.constructor.name
    const input = command.input
    calls.push(name)
    assert.equal(input.Bucket, target.Bucket)
    assert.equal(input.Key, target.Key)
    assert.ok(abortSignal instanceof AbortSignal)
    if (name === 'CreateMultipartUploadCommand') {
      assert.deepEqual(input, { ...target, ...metadata })
      return { UploadId: 'fixture' }
    }
    if (name === 'UploadPartCommand') {
      assert.equal(input.UploadId, 'fixture')
      assert.equal(input.PartNumber, parts.length + 1)
      assert.equal(input.ContentLength, input.PartNumber === 1 ? 16 * 1024 * 1024 : 8)
      const id = `"${createHash('md5').update(input.Body).digest('hex')}"`
      parts.push({ bytes: input.Body, ETag: id, PartNumber: input.PartNumber })
      return { ETag: mismatchPart ? 'unexpected' : id }
    }
    if (name === 'CompleteMultipartUploadCommand') {
      assert.deepEqual(input.MultipartUpload.Parts, parts.map(({ ETag, PartNumber }) => ({ ETag, PartNumber })))
      assert.equal(input.UploadId, 'fixture')
      return {}
    }
    if (name === 'AbortMultipartUploadCommand') {
      assert.equal(input.UploadId, 'fixture')
      return {}
    }
    assert.equal(name, 'GetObjectCommand')
    const result = Buffer.concat(parts.map(item => item.bytes))
    if (mismatchBody) result[result.length - 1] ^= 1
    return { ...metadata, ContentLength: result.length, Body: Readable.from([result]) }
  } } }
}

test('splits the verified package and checks the complete remote SHA-256 and HTTP metadata', async t => {
  const { path, expected } = artifact(t)
  const { client, calls } = fakeR2()
  await uploadVerifiedMultipart(client, target, path, expected, metadata, () => calls.push('exact source'))
  assert.deepEqual(calls, ['CreateMultipartUploadCommand', 'UploadPartCommand', 'UploadPartCommand', 'exact source',
    'CompleteMultipartUploadCommand', 'GetObjectCommand'])
})

test('part mismatches and stale-source checks abort without publishing the alias', async t => {
  const { path, expected } = artifact(t)
  const part = fakeR2({ mismatchPart: true })
  await assert.rejects(uploadVerifiedMultipart(part.client, target, path, expected, metadata, () => assert.fail('unexpected source check')),
    /R2 multipart failed while uploading parts/)
  assert.deepEqual(part.calls, ['CreateMultipartUploadCommand', 'UploadPartCommand', 'AbortMultipartUploadCommand'])
  const stale = fakeR2()
  await assert.rejects(uploadVerifiedMultipart(stale.client, target, path, expected, metadata, () => { throw new Error(token) }),
    error => /checking the current release source/.test(error.message) && !error.message.includes(token))
  assert.deepEqual(stale.calls, ['CreateMultipartUploadCommand', 'UploadPartCommand', 'UploadPartCommand', 'AbortMultipartUploadCommand'])
  const wrongDigest = fakeR2()
  await assert.rejects(uploadVerifiedMultipart(wrongDigest.client, target, path, { ...expected, sha256: '0'.repeat(64) }, metadata,
    () => assert.fail('unexpected source check')), /R2 multipart failed while uploading parts/)
  assert.deepEqual(wrongDigest.calls, ['CreateMultipartUploadCommand', 'UploadPartCommand', 'UploadPartCommand', 'AbortMultipartUploadCommand'])
})

test('a same-length readback replacement fails and never deletes a published alias', async t => {
  const { path, expected } = artifact(t)
  const { client, calls } = fakeR2({ mismatchBody: true })
  await assert.rejects(uploadVerifiedMultipart(client, target, path, expected, metadata, () => {}), /verifying the uploaded package/)
  assert.equal(calls.at(-1), 'GetObjectCommand')
})
