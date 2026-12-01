import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyLegacyResponse } from './verify-legacy-download.mjs'

test('waits for mutable aliases to converge and cancels unused response bodies', async () => {
  const replies = [[200, 12], [500, 0], [200, 15]]
  const waits = []
  let cancelled = 0
  await verifyLegacyResponse('Windows alias', async () => {
    const [status, length] = replies.shift()
    return new Response(new ReadableStream({ cancel() { cancelled++ } }), { status, headers: { 'content-length': String(length) } })
  }, response => response.status === 200 && response.headers.get('content-length') === '15',
  { delay: async ms => waits.push(ms) })
  assert.deepEqual(waits, [1000, 4000])
  assert.equal(cancelled, 3)
})

test('rejects a persistent stale alias after a bounded interval and fails immediately on invalid redirects', async () => {
  let reads = 0
  const read = async () => { reads++; return new Response(null, { headers: { 'content-length': '10' } }) }
  const delay = async () => {}
  await assert.rejects(verifyLegacyResponse('Windows alias', read, () => false, { delay }), /did not verify \(HTTP 200, length 10\)/)
  assert.equal(reads, 4)
  await assert.rejects(verifyLegacyResponse('signed alias', read, () => { throw new Error('Invalid signed host') }, { delay }), /Invalid signed host/)
  assert.equal(reads, 5)
})
