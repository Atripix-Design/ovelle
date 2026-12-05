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

function parseSquareBundle(raw, auth) {
  const fail = () => { throw new Error('Production Square secret bundle is malformed') }
  if (typeof raw !== 'string' || raw.length > 4096) return fail()
  let value
  try { value = JSON.parse(raw) } catch { return fail() }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 5) return fail()
  const { GIVING_SQUARE_CLIENT_ID:id, GIVING_SQUARE_CLIENT_SECRET:secret,
    GIVING_SQUARE_VAULT_KEY:key, GIVING_SQUARE_KEY_VERSION:version, GIVING_SQUARE_ENABLED:enabled } = value
  if (typeof id !== 'string' || !/^sq0id[bp]-[A-Za-z0-9_-]{8,180}$/.test(id)
    || typeof secret !== 'string' || !/^sq0cs[bp]-[A-Za-z0-9_-]{8,1016}$/.test(secret)
    || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)
    || Buffer.from(key, 'base64url').toString('base64url') !== key
    || key === auth.AUTH_ADMISSION_KEY || key === auth.AUTH_OPAQUE_TICKET_KEY
    || typeof version !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(version)
    || (enabled !== 'true' && enabled !== 'false')) return fail()
  return value
}

/** Only the protected hosted production deploy receives this bundle. Wrangler
 * consumes a short-lived private JSON file without values in argv or its env. */
export function withProductionAuthSecrets(environment, config, env, deploy) {
  const { OVELLE_PRODUCTION_AUTH_SECRETS, OVELLE_PRODUCTION_SQUARE_SECRETS, ...childEnv } = env
  if (environment !== 'production' || !hostedWorkerOrigin(environment, config)) return deploy([], childEnv)
  const credentials = parseBundle(OVELLE_PRODUCTION_AUTH_SECRETS)
  if (OVELLE_PRODUCTION_SQUARE_SECRETS !== undefined && OVELLE_PRODUCTION_SQUARE_SECRETS !== '') {
    Object.assign(credentials, parseSquareBundle(OVELLE_PRODUCTION_SQUARE_SECRETS, credentials))
  }
  const directory = mkdtempSync(join(tmpdir(), 'ovelle-production-auth-'))
  try {
    const path = join(directory, 'secrets.json')
    writeFileSync(path, JSON.stringify(credentials), { mode: 0o600, flag: 'wx' })
    return deploy(['--secrets-file', path], childEnv)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
