import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertEventSchema, requiresHostedEventSchema, validateEventEnvironment } from './require-event-schema.mjs'

test('delivery rejects a missing, partial or unverified event schema', () => {
  const names = ['id', 'organization_id', 'program_id', 'location_id', 'title', 'address', 'description', 'banner_data_url', 'occurrence_id', 'created_at', 'migration:0019_onboarding_event_drafts.sql']
  const result = [{ success: true, results: names.map(name => ({ name })) }]
  assert.doesNotThrow(() => assertEventSchema(result))
  assert.throws(() => assertEventSchema([{ success: true, results: [] }]), /missing/)
  assert.throws(() => assertEventSchema([{ success: true, results: result[0].results.slice(1) }]), /missing/)
  assert.throws(() => assertEventSchema([{ success: false, results: result[0].results }]), /verify/)
})

test('the schema check only accepts the two explicit delivery environments', () => {
  assert.equal(validateEventEnvironment('development'), 'development')
  assert.equal(validateEventEnvironment('production'), 'production')
  for (const invalid of [undefined, '', 'preview', 'Development']) assert.throws(() => validateEventEnvironment(invalid), /Invalid delivery environment/)
})

test('checks remote event schema only for the reviewed Worker with hosted workspace routes', () => {
  const config = JSON.parse(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'))
  assert.equal(requiresHostedEventSchema('development', config), true)
  config.env.production.main = 'src/cloudflare/worker.ts'
  assert.equal(requiresHostedEventSchema('production', config), false)
  config.env.production.main = config.env.development.main
  assert.throws(() => requiresHostedEventSchema('production', config), /Unreviewed Worker entry/)
  config.env.development.vars.APP_ENV = 'production'
  assert.throws(() => requiresHostedEventSchema('development', config), /target mismatch/)
})
