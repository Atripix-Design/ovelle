import { setTimeout as pause } from 'node:timers/promises'
import { verifyRemote } from './verify-network.mjs'

const rolloutDelays = [1_000, 4_000, 12_000]
const retryableStatuses = new Set([200, 302, 404, 429, 500, 502, 503, 504])

// The unversioned R2 aliases change in place. Give deployment propagation
// a bounded interval, but never accept an old size or an unavailable link.
export async function verifyLegacyResponse(label, fetchResponse, accepts, { delay = pause } = {}) {
  for (let attempt = 0; ; attempt++) {
    const result = await verifyRemote(label, async signal => {
      const response = await fetchResponse(signal)
      try {
        return { valid: await accepts(response, signal), status: response.status, length: response.headers.get('content-length') }
      } finally {
        await response.body?.cancel()
      }
    })
    if (result.valid) return
    if (attempt === rolloutDelays.length || !retryableStatuses.has(result.status)) {
      throw new Error(`${label}: current release did not verify (HTTP ${result.status}, length ${result.length ?? 'unknown'})`)
    }
    await delay(rolloutDelays[attempt])
  }
}
