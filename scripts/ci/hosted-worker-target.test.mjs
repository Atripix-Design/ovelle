import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hostedWorkerOrigin } from './hosted-worker-target.mjs'
import { requiresHostedEventSchema } from './require-event-schema.mjs'
import { requiresStaffSchema } from './require-staff-schema.mjs'

const supplied = JSON.parse(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'))
const publicRelease = structuredClone(supplied)
publicRelease.env.production.main = 'src/cloudflare/worker.ts'
function candidate() {
  const config = structuredClone(supplied)
  config.env.production.main = 'src/cloudflare/worker-production.ts'
  config.env.production.compatibility_flags = ['nodejs_compat']
  return config
}

test('public release has no desktop account origin, but fixed hosted entries do', () => {
  assert.equal(hostedWorkerOrigin('production', publicRelease), '')
  assert.equal(hostedWorkerOrigin('development', supplied), 'https://dev.ovelle.org')
  assert.equal(hostedWorkerOrigin('production', candidate()), 'https://ovelle.org')
  for (const preflight of [requiresHostedEventSchema, requiresStaffSchema]) {
    assert.equal(preflight('production', publicRelease), false)
    assert.equal(preflight('production', candidate()), true)
  }
})

test('rejects wrong origin or compatibility mode rather than falling back', () => {
  const config = candidate()
  config.env.production.routes = config.env.development.routes
  assert.throws(() => hostedWorkerOrigin('production', config), /domain or runtime mismatch/)
  config.env.production.routes = supplied.env.production.routes
  config.env.production.compatibility_flags = []
  assert.throws(() => hostedWorkerOrigin('production', config), /domain or runtime mismatch/)
})
