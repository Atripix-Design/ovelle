import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostedWorkerOrigin } from './hosted-worker-target.mjs'

const expected = {
  AUTH_OPAQUE_SETUP_ID: /^[A-Za-z0-9_-]{1,80}$/,
  AUTH_OPAQUE_SETUP: /^[A-Za-z0-9_-]{171}$/,
  AUTH_ADMISSION_KEY: /^[A-Za-z0-9_-]{43}$/,
  AUTH_OPAQUE_TICKET_KEY: /^[A-Za-z0-9_-]{43}$/,
  TURNSTILE_SITE_KEY: /^[A-Za-z0-9_-]{12,160}$/,
  TURNSTILE_SECRET_KEY: /^[A-Za-z0-9_-]{12,160}$/,
}

function parseBundle(raw) {
  const fail = () => { throw new Error('Production account secret bundle is missing or malformed') }
  if (typeof raw !== 'string' || raw.length > 4096) return fail()
  let value
  try { value = JSON.parse(raw) } catch { return fail() }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== Object.keys(expected).length) return fail()
  for (const [name, pattern] of Object.entries(expected)) {
    if (typeof value[name] !== 'string' || !pattern.test(value[name])) return fail()
  }
  if (value.AUTH_ADMISSION_KEY === value.AUTH_OPAQUE_TICKET_KEY) return fail()
  return value
}

/** Only the protected hosted production deploy receives this bundle. Wrangler
 * consumes a short-lived private JSON file without values in argv or its env. */
export function withProductionAuthSecrets(environment, config, env, deploy) {
  const { OVELLE_PRODUCTION_AUTH_SECRETS, ...childEnv } = env
  if (environment !== 'production' || !hostedWorkerOrigin(environment, config)) return deploy([], childEnv)
  const credentials = parseBundle(OVELLE_PRODUCTION_AUTH_SECRETS)
  const directory = mkdtempSync(join(tmpdir(), 'ovelle-production-auth-'))
  try {
    const path = join(directory, 'secrets.json')
    writeFileSync(path, JSON.stringify(credentials), { mode: 0o600, flag: 'wx' })
    return deploy(['--secrets-file', path], childEnv)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
