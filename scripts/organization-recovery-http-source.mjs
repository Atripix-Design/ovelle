import {
  recoveryCaptureMetadataBytes, recoveryCaptureOrigin, recoveryCapturePageRequestBytes,
  recoveryCapturePageResponseBytes, recoveryCaptureRoutes, recoveryCaptureServiceToken,
} from '../src/cloudflare/stage0/domain/recovery-capture-protocol.mjs'

async function discard(body) {
  if (body) await body.cancel().catch(() => {})
}

async function readResponse(response, limit) {
  const contentType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  const length = response.headers.get('Content-Length')
  if (!response.body || contentType !== 'application/json' ||
      (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) {
    await discard(response.body)
    throw new Error('Invalid backup capture response.')
  }
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read().catch(() => { throw new Error('Backup capture service response failed.') })
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) throw new Error('Backup capture response exceeds its byte limit.')
      chunks.push(Buffer.from(chunk.value.buffer, chunk.value.byteOffset, chunk.value.byteLength))
    }
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))) }
    catch { throw new Error('Invalid backup capture response.') }
  } finally { await discard(reader) }
}

/** The service credential is supplied by the trusted runner configuration.
 * It stays in this client's closure and is never serialized in a body or error. */
export function createRecoveryHttpSource({ origin: configuredOrigin, token, fetcher = fetch }) {
  const origin = recoveryCaptureOrigin(configuredOrigin)
  if (!origin || typeof token !== 'string' || !recoveryCaptureServiceToken.test(token)) {
    throw new Error('A fixed HTTPS origin and backup service credential are required.')
  }
  async function call(operation, payload) {
    const page = operation === 'page'
    const body = JSON.stringify(payload)
    if (Buffer.byteLength(body) > (page ? recoveryCapturePageRequestBytes : recoveryCaptureMetadataBytes)) {
      throw new Error('Backup capture request exceeds its byte limit.')
    }
    const url = origin + recoveryCaptureRoutes[operation]
    const signal = AbortSignal.timeout(60_000)
    let response
    try {
      response = await fetcher(url, {
        method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body,
      })
    } catch { throw new Error('Backup capture service request failed.') }
    if (response.status !== (operation === 'final' ? 204 : 200)) {
      await discard(response.body)
      throw new Error('Backup capture service denied the request.')
    }
    const noStore = response.headers.get('Cache-Control')?.toLowerCase().split(',').some(value => value.trim() === 'no-store')
    if (response.redirected || (response.url && response.url !== url) || !noStore || response.headers.has('Set-Cookie')) {
      await discard(response.body)
      throw new Error('Backup capture response failed the private delivery checks.')
    }
    if (operation === 'final') return
    return readResponse(response, page ? recoveryCapturePageResponseBytes : recoveryCaptureMetadataBytes)
  }
  return {
    open: scope => call('open', scope),
    readPage: (pin, table, cursor) => call('page', { pin, table, cursor }),
    requireCurrent: pin => call('final', { pin }),
  }
}
