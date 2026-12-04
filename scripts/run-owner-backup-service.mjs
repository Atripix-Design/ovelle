import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runScheduledBackup } from './run-scheduled-backup.mjs'

const maximumProfileBytes = 32 * 1024
const required = [
  'OVELLE_BACKUP_ORGANIZATION', 'OVELLE_BACKUP_OWNER', 'OVELLE_BACKUP_PUBLIC_KEY_SHA256',
  'OVELLE_BACKUP_CAPTURE_ORIGIN', 'OVELLE_BACKUP_CAPTURE_TOKEN',
  'OVELLE_BACKUP_R2_ACCOUNT_ID', 'OVELLE_BACKUP_R2_BUCKET', 'OVELLE_BACKUP_R2_MANAGED_HOST',
  'OVELLE_BACKUP_R2_ACCESS_KEY_ID', 'OVELLE_BACKUP_R2_SECRET_ACCESS_KEY',
]
const optional = 'OVELLE_BACKUP_R2_SESSION_TOKEN'

function readProfile(directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw new Error('Missing systemd credential directory.')
  const file = openSync(join(directory, 'writer.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const buffer = Buffer.alloc(maximumProfileBytes + 1)
  try {
    const info = fstatSync(file)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077) || info.size > maximumProfileBytes) {
      throw new Error('Unsafe backup credential profile.')
    }
    // A read cap still applies if a file is replaced or extended after stat.
    let length = 0
    while (length < buffer.length) {
      const read = readSync(file, buffer, length, buffer.length - length, null)
      if (read === 0) break
      length += read
    }
    if (length > maximumProfileBytes) throw new Error('Oversized backup credential profile.')
    const { workDirectory, ...environment } = JSON.parse(buffer.toString('utf8', 0, length))
    const allowed = new Set([...required, optional])
    if (typeof workDirectory !== 'string' || !isAbsolute(workDirectory) ||
        required.some(key => !Object.hasOwn(environment, key)) ||
        Object.entries(environment).some(([key, value]) => !allowed.has(key) || typeof value !== 'string' || !value.trim())) {
      throw new Error('Incomplete enrolled backup profile.')
    }
    return { workDirectory, environment }
  } finally {
    buffer.fill(0)
    closeSync(file)
  }
}

/** systemd carries credentials via a private file. Pass only its allowlisted
 * fields to the runner in-process, never as environment variables or argv. */
export async function runOwnerBackupService({
  credentialDirectory = process.env.CREDENTIALS_DIRECTORY,
  run = runScheduledBackup,
  log = console.log,
  error = console.error,
} = {}) {
  let profile
  try {
    profile = readProfile(credentialDirectory)
  } catch {
    error('Backup configuration is missing or invalid. Check the private writer.json and enrolled hosted source settings.')
    return 78
  }
  try {
    const day = new Date().toISOString().slice(0, 10)
    await run(profile.workDirectory, day, { environment: profile.environment })
    log(`Encrypted owner backup retained and verified for ${day} UTC.`)
    return 0
  } catch (failure) {
    if (failure?.message === 'Backup capture service denied the request.') {
      error('The hosted capture service denied this backup. Verify the enrolled owner grant and capture credential.')
    } else {
      error('Encrypted backup was not verified. Check the hosted capture service and private backup storage.')
    }
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runOwnerBackupService()
}
