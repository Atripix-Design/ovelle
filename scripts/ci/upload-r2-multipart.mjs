import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { addAbortSignal } from 'node:stream'
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  GetObjectCommand, S3Client, UploadPartCommand,
} from '@aws-sdk/client-s3'

const partSize = 16 * 1024 * 1024
const cloudflareApi = 'https://api.cloudflare.com/client/v4'

/** Reuse the protected publisher's R2-capable API token. Cloudflare's S3
 * credentials use the token ID and the SHA-256 of its value. */
export async function verifyR2Token(accountId, token, request = fetch) {
  if (!/^[a-f0-9]{32}$/.test(accountId) || typeof token !== 'string' || !token || /\s/.test(token)) {
    throw new Error('Invalid Cloudflare publisher account or token')
  }
  for (const path of [`/accounts/${accountId}/tokens/verify`, '/user/tokens/verify']) {
    try {
      const response = await request(cloudflareApi + path, {
        headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if ([400, 401, 403, 404].includes(response.status)) continue
        break
      }
      const verified = await response.json()
      const { id, status } = verified.result ?? {}
      if (verified.success === true && status === 'active' && /^[a-f0-9]{32}$/.test(id ?? '')) {
        return { accessKeyId: id, secretAccessKey: createHash('sha256').update(token).digest('hex') }
      }
      break
    } catch { break }
  }
  throw new Error('Could not verify the existing Cloudflare publisher token for R2 S3')
}

export async function uploadVerifiedMultipart(client, target, filename, expected, metadata, beforeComplete) {
  const file = await open(filename, 'r')
  let uploadId
  let phase = 'opening'
  const send = (command, abortSignal = AbortSignal.timeout(90_000)) => client.send(command, { abortSignal })
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size !== expected.size || info.size < 1 || info.size > partSize * 10_000 ||
        !/^[a-f0-9]{64}$/.test(expected.sha256)) {
      throw new Error('Invalid multipart desktop artifact')
    }
    const started = await send(new CreateMultipartUploadCommand({ ...target, ...metadata }))
    if (!started.UploadId) throw new Error('R2 did not return a multipart upload ID')
    uploadId = started.UploadId
    const source = { ...target, UploadId: uploadId }
    const parts = []
    const expectedHash = createHash('sha256')
    phase = 'uploading parts'
    for (let offset = 0; offset < info.size;) {
      const part = Buffer.allocUnsafe(Math.min(partSize, info.size - offset))
      for (let filled = 0; filled < part.length;) {
        const { bytesRead } = await file.read(part, filled, part.length - filled, offset + filled)
        if (!bytesRead) throw new Error('Desktop artifact changed during upload')
        filled += bytesRead
      }
      const number = parts.length + 1
      const partHash = createHash('md5').update(part).digest('hex')
      expectedHash.update(part)
      const result = await send(new UploadPartCommand({ ...source, PartNumber: number, Body: part, ContentLength: part.length }))
      if (result.ETag !== `"${partHash}"` && result.ETag !== partHash) throw new Error('R2 part ETag did not match')
      parts.push({ PartNumber: number, ETag: result.ETag })
      offset += part.length
    }
    const current = await file.stat()
    if (current.size !== info.size || current.mtimeMs !== info.mtimeMs || current.ctimeMs !== info.ctimeMs ||
        expectedHash.digest('hex') !== expected.sha256) {
      throw new Error('Desktop artifact changed during upload')
    }
    phase = 'checking the current release source'
    await beforeComplete()
    phase = 'completing'
    await send(new CompleteMultipartUploadCommand({ ...source, MultipartUpload: { Parts: parts } }))
    uploadId = undefined
    phase = 'verifying the uploaded package'
    const readback = AbortSignal.timeout(180_000)
    const result = await send(new GetObjectCommand(target), readback)
    const receivedHash = createHash('sha256')
    let receivedBytes = 0
    try {
      if (!result.Body || result.ContentLength !== info.size || result.ContentType !== metadata.ContentType ||
          result.ContentDisposition !== metadata.ContentDisposition || result.CacheControl !== metadata.CacheControl) {
        throw new Error('R2 object metadata did not match the package')
      }
      for await (const chunk of addAbortSignal(readback, result.Body)) {
        receivedBytes += chunk.length
        if (receivedBytes > info.size) throw new Error('R2 returned too many bytes')
        receivedHash.update(chunk)
      }
      if (receivedBytes !== info.size || receivedHash.digest('hex') !== expected.sha256) {
        throw new Error('R2 object did not match the package SHA-256')
      }
    } finally { result.Body?.destroy() }
  } catch (error) {
    let cleanup = ''
    if (uploadId) {
      try { await send(new AbortMultipartUploadCommand({ ...target, UploadId: uploadId }), AbortSignal.timeout(20_000)) }
      catch { cleanup = '; R2 did not confirm incomplete part cleanup' }
    }
    const status = error?.$metadata?.httpStatusCode
    throw new Error(`R2 multipart failed while ${phase}${Number.isInteger(status) ? ` (HTTP ${status})` : ''}${cleanup}`)
  } finally { await file.close() }
}

export async function createR2MultipartClient(accountId, token) {
  const credentials = await verifyR2Token(accountId, token)
  return new S3Client({
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`, region: 'auto', forcePathStyle: true, credentials,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 3,
  })
}
