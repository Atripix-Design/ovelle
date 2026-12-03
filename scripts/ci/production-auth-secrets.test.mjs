import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import test from 'node:test'
import { withProductionAuthSecrets } from './production-auth-secrets.mjs'

const publicConfig = JSON.parse(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'))
publicConfig.env.production.main = 'src/cloudflare/worker.ts'
const hosted = structuredClone(publicConfig)
hosted.env.production.main = 'src/cloudflare/worker-production.ts'
hosted.env.production.compatibility_flags = ['nodejs_compat']
const bundle = {
  AUTH_OPAQUE_SETUP_ID: 'fixture-setup',
  AUTH_OPAQUE_SETUP: 'a'.repeat(171),
  AUTH_ADMISSION_KEY: 'b'.repeat(43),
  AUTH_OPAQUE_TICKET_KEY: 'c'.repeat(43),
  TURNSTILE_SITE_KEY: 'd'.repeat(24),
  TURNSTILE_SECRET_KEY: 'e'.repeat(24),
}
const env = { OVELLE_PRODUCTION_AUTH_SECRETS: JSON.stringify(bundle), CLOUDFLARE_ACCOUNT_ID: 'fixture' }

test('development and public production do not receive hosted production credentials', () => {
  for (const [environment, config] of [['development', hosted], ['production', publicConfig]]) {
    withProductionAuthSecrets(environment, config, env, (args, childEnv) => {
      assert.deepEqual(args, [])
      assert.deepEqual(childEnv, { CLOUDFLARE_ACCOUNT_ID: 'fixture' })
    })
  }
})

test('hosted production uses a private credential file and cleans up on deployment failure', () => {
  let file
  const failure = new Error('fixture deployment failed')
  assert.throws(() => withProductionAuthSecrets('production', hosted, env, (args, childEnv) => {
    assert.equal(args[0], '--secrets-file')
    assert.equal(args.length, 2)
    file = args[1]
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), bundle)
    assert.ok(!('OVELLE_PRODUCTION_AUTH_SECRETS' in childEnv))
    throw failure
  }), error => error === failure)
  assert.ok(file && !existsSync(file))
})

test('hosted production rejects missing, extra and reused credential values before deploying', () => {
  for (const value of ['', '{}', JSON.stringify({ ...bundle, EXTRA: 'invalid' }), JSON.stringify({ ...bundle, AUTH_OPAQUE_TICKET_KEY: bundle.AUTH_ADMISSION_KEY })]) {
    assert.throws(() => withProductionAuthSecrets('production', hosted, { OVELLE_PRODUCTION_AUTH_SECRETS: value }, () => {
      throw new Error('must not attempt deploy')
    }), /secret bundle is missing or malformed/)
  }
})
