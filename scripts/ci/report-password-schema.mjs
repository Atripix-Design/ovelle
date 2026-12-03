import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const account = '83952a1be987e4a12647732861a60925'
const database = 'd5d4e909-cac1-4ce4-ad56-888cdb24a05a'
const migrations = ['0020_password_credential_records.sql', '0021_password_registration_transactions.sql', '0022_password_login_transactions.sql', '0023_password_signup_transactions.sql', '0024_password_reset_transactions.sql', '0027_account_usernames.sql']
const tables = ['password_credential_records', 'password_credential_active', 'password_credential_events', 'password_registration_transactions', 'password_login_transactions', 'password_signup_transactions', 'password_reset_transactions', 'password_reset_events', 'account_usernames']
const quoted = names => names.map(name => `'${name}'`).join(',')
export const query = `SELECT 'migration:' || name AS name FROM d1_migrations WHERE name IN (${quoted(migrations)}) UNION ALL SELECT 'table:' || name AS name FROM sqlite_master WHERE type='table' AND name IN (${quoted(tables)})`

/** Only fixed schema and migration names are reported; account rows and secrets
 * are never queried or returned. Missing entries are diagnostic, not a write. */
export function summarizePasswordSchema(value) {
  if (!Array.isArray(value) || value.length !== 1 || value[0]?.success !== true || !Array.isArray(value[0].results)) throw new Error('Cannot read development password schema')
  const present = new Set(value[0].results.map(row => row?.name))
  return { migrations: Object.fromEntries(migrations.map(name => [name, present.has(`migration:${name}`)])), tables: Object.fromEntries(tables.map(name => [name, present.has(`table:${name}`)])) }
}
export function reportPasswordSchema(environment, accountId, config) {
  const target = config?.env?.development?.d1_databases?.find(item => item.binding === 'DB')
  if (environment !== 'development' || accountId !== account || target?.database_id !== database || target?.database_name !== 'ovelle-db-development') throw new Error('Development password schema target mismatch')
  const wrangler = resolve(import.meta.dirname, '../../node_modules/.bin/wrangler')
  const output = execFileSync(wrangler, ['d1', 'execute', 'DB', '--env', 'development', '--remote', '--command', query, '--json'], { encoding: 'utf8', maxBuffer: 1024 * 1024 })
  console.log(JSON.stringify(summarizePasswordSchema(JSON.parse(output))))
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) reportPasswordSchema(process.env.APP_ENV, process.env.CLOUDFLARE_ACCOUNT_ID, JSON.parse(readFileSync('wrangler.jsonc', 'utf8')))
