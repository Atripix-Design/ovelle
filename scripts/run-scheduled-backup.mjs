import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { addAbortSignal } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { backupOverhead } from './organization-backup-envelope.mjs'
import { createRecoveryHttpSource } from './organization-recovery-http-source.mjs'
import { requireBackupDay } from './organization-recovery-source.mjs'
import { sealPagedRecoveryArchive, sealRecoveryArchive } from './recover-organization.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const isSha256 = value => /^[a-f0-9]{64}$/.test(value ?? '')
const maximumSealedBytes = 64 * 1024 * 1024 + backupOverhead

function requireProfile(environment) {
  const {
    OVELLE_BACKUP_ORGANIZATION: organizationId, OVELLE_BACKUP_OWNER: ownerAccountId,
    OVELLE_BACKUP_PUBLIC_KEY_SHA256: keySha256, OVELLE_BACKUP_R2_ACCOUNT_ID: accountId,
    OVELLE_BACKUP_R2_BUCKET: bucket, OVELLE_BACKUP_R2_MANAGED_HOST: managedHost,
    OVELLE_BACKUP_R2_ACCESS_KEY_ID: accessKeyId, OVELLE_BACKUP_R2_SECRET_ACCESS_KEY: secretAccessKey,
    OVELLE_BACKUP_R2_SESSION_TOKEN: sessionToken,
  } = environment
  if (![organizationId, ownerAccountId].every(id => /^[a-zA-Z0-9_-]{1,128}$/.test(id ?? '')) || !isSha256(keySha256)) {
    throw new Error('Configured organization, owner and pinned public recovery key digest are required.')
  }
  if (!/^[a-f0-9]{32}$/.test(accountId ?? '') || !/^ovelle-backup-[a-z0-9](?:[a-z0-9-]{0,47}[a-z0-9])?$/.test(bucket ?? '') ||
      !/^pub-[a-f0-9]{32}\.r2\.dev$/.test(managedHost ?? '') || !accessKeyId || !secretAccessKey) {
    throw new Error('Configured private R2 bucket, managed host and bucket-only credentials are required.')
  }
  return {
    organizationId, ownerAccountId, keySha256, bucket, managedHost,
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey, sessionToken: sessionToken || undefined },
  }
}

async function checkAnonymousDenial(request, profile, key) {
  const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(10_000) })
  const managed = await request(`https://${profile.managedHost}/${key}`, options())
  await managed.body?.cancel()
  if (![401, 403].includes(managed.status)) throw new Error('The R2 managed host did not deny anonymous access.')
  const s3 = await request(`${profile.endpoint}/${profile.bucket}/${key}`, options())
  try {
    if ([401, 403].includes(s3.status)) return
    if (s3.status === 400 && s3.body) {
      const reader = s3.body.getReader()
      try {
        // R2's S3 endpoint may report missing authorization as an XML 400.
        const decoder = new TextDecoder()
        let text = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          text += decoder.decode(value, { stream: true })
          if (text.length > 4096) break
        }
        if (text.length <= 4096 && /<Code>InvalidArgument<\/Code>/.test(text) && /<Message>Authorization<\/Message>/.test(text)) return
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
    }
    throw new Error('The R2 S3 endpoint did not deny anonymous access.')
  } finally {
    await s3.body?.cancel()
  }
}

function createClient({ endpoint, credentials }, requestHandler) {
  return new S3Client({
    endpoint, credentials, region: 'auto', forcePathStyle: true, maxAttempts: 1, requestHandler,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  })
}

async function publishAndVerify(client, target, { sealed, receipt, snapshotSha256, requireCurrent }) {
  let wrote = false
  const send = command => client.send(command, { abortSignal: AbortSignal.timeout(60_000) })
  // This is a live authorization failure, independent of a lost storage reply.
  // Check it outside the upload/readback retry path.
  if (requireCurrent) await requireCurrent()
  try {
    await send(new PutObjectCommand({
      ...target, IfNoneMatch: '*', ContentType: 'application/octet-stream',
      ContentLength: sealed.length, Body: sealed,
      Metadata: { 'snapshot-sha256': snapshotSha256, 'encrypted-sha256': receipt.encryptedSha256 },
    }))
    wrote = true
  } catch {
    // A timeout or a competing run can leave a committed object. Verify the
    // authenticated readback against the expected snapshot before reporting success.
  }

  let object
  try {
    object = await send(new GetObjectCommand(target))
  } catch {
    throw new Error('Could not verify a retained encrypted backup. Retry the same snapshot date.')
  }
  const { Body, ContentLength, Metadata } = object
  try {
    if (!Body || !Number.isSafeInteger(ContentLength) || ContentLength <= backupOverhead ||
        ContentLength > maximumSealedBytes || Metadata?.['snapshot-sha256'] !== snapshotSha256 ||
        !isSha256(Metadata?.['encrypted-sha256'])) {
      throw new Error('Retained backup differs from the scheduled snapshot or has invalid metadata.')
    }
    const digest = createHash('sha256')
    let bytes = 0
    for await (const chunk of addAbortSignal(AbortSignal.timeout(60_000), Body)) {
      bytes += chunk.length
      if (bytes > ContentLength) throw new Error('Retained backup has invalid length.')
      digest.update(chunk)
    }
    const encryptedSha256 = digest.digest('hex')
    if (bytes !== ContentLength || encryptedSha256 !== Metadata['encrypted-sha256'] ||
        (wrote && encryptedSha256 !== receipt.encryptedSha256)) {
      throw new Error('Retained backup failed its encrypted readback integrity check.')
    }
    return { encryptedSha256, encryptedBytes: bytes, reused: !wrote }
  } finally {
    Body?.destroy()
  }
}

export async function runScheduledBackup(workDir, day, {
  environment = process.env, request = fetch, requestHandler, source,
} = {}) {
  requireBackupDay(day)
  const profile = requireProfile(environment)
  const { organizationId, ownerAccountId, keySha256 } = profile
  const recipient = { organizationId, ownerAccountId, keySha256, publicKeyFile: 'recipient.pem' }
  const { OVELLE_BACKUP_CAPTURE_ORIGIN: origin, OVELLE_BACKUP_CAPTURE_TOKEN: token } = environment
  const captureSource = source === undefined && (origin !== undefined || token !== undefined)
    ? createRecoveryHttpSource({ origin, token, fetcher: request }) : source
  const archive = captureSource === undefined
    ? sealRecoveryArchive(workDir, { ...recipient, databaseFile: `source-${day}.sqlite`, scheduledDay: day })
    : await sealPagedRecoveryArchive(workDir, { ...recipient, source: captureSource })
  const scope = sha256(JSON.stringify([organizationId, ownerAccountId, keySha256]))
  const key = `organization-recovery/v1/${scope}/${day}.ovelle`
  await checkAnonymousDenial(request, profile, key)
  const client = createClient(profile, requestHandler)
  try {
    const retained = await publishAndVerify(client, { Bucket: profile.bucket, Key: key }, archive)
    await checkAnonymousDenial(request, profile, key)
    return { day, key, rows: archive.receipt.rows, ...retained }
  } finally {
    client.destroy()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [directory, day = new Date().toISOString().slice(0, 10)] = process.argv.slice(2)
  if (!directory || directory === '--help' || process.argv.length > 4) {
    console.log(`Usage: node scripts/run-scheduled-backup.mjs PRIVATE_DIR [UTC_DATE]

Use Node 22.16+ with --experimental-sqlite. Use recover-organization.mjs
prepare-backup-source to create source-YYYY-MM-DD.sqlite from an approved
detached database, or set OVELLE_BACKUP_CAPTURE_ORIGIN and
OVELLE_BACKUP_CAPTURE_TOKEN for the enrolled hosted source. Keep recipient.pem
in a private writer directory. Retries use the same date and source. The writer
needs only the RSA-3072 public key.

Set OVELLE_BACKUP_ORGANIZATION, OVELLE_BACKUP_OWNER, and
OVELLE_BACKUP_PUBLIC_KEY_SHA256 (SHA-256 of recipient.pem). Set
OVELLE_BACKUP_R2_ACCOUNT_ID, OVELLE_BACKUP_R2_BUCKET, OVELLE_BACKUP_R2_MANAGED_HOST
(pub-<id>.r2.dev), OVELLE_BACKUP_R2_ACCESS_KEY_ID and OVELLE_BACKUP_R2_SECRET_ACCESS_KEY.
Set OVELLE_BACKUP_R2_SESSION_TOKEN when using short-lived R2 credentials.
Provision the dedicated bucket with no public custom domains, its managed
endpoint disabled, and object read/write credentials scoped only to that
bucket. Keep the private recovery key outside the writer. Verify one restore
with the retained encrypted object before enabling recurring runs.`)
    if (directory !== '--help') process.exitCode = 1
  } else {
    try {
      console.log(JSON.stringify(await runScheduledBackup(directory, day), null, 2))
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  }
}
