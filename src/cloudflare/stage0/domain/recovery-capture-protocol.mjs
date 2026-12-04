import { recoveryCapturePageBytes } from './organization-recovery-schema.mjs'

export const recoveryCaptureRoutes = Object.freeze({
  open: '/internal/backup-capture/v2/open',
  page: '/internal/backup-capture/v2/page',
  final: '/internal/backup-capture/v2/final',
})

export const recoveryCaptureServiceToken = /^ovelle-backup-v2\.[A-Za-z0-9_-]{43}$/
export const recoveryCaptureId = /^[A-Za-z0-9_-]{1,128}$/
export const recoveryCaptureDigest = /^[a-f0-9]{64}$/
export const recoveryCaptureMetadataBytes = 4096
// A D1 row can contain 2 MB of TEXT. Escaped JSON cursor keys can reach six
// times that size. Scope fields, array punctuation and the pin fit in 4 KiB.
export const recoveryCapturePageRequestBytes = 12_000_000 + recoveryCaptureMetadataBytes
export const recoveryCapturePageResponseBytes = recoveryCapturePageBytes + recoveryCapturePageRequestBytes

export function recoveryCaptureOrigin(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value ? url.origin : null
  } catch { return null }
}
