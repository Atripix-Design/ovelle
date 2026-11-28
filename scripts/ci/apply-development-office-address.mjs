// One-time, manually dispatched development migration. Never apply a queue of migrations.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const target = '0018_organization_office_address.sql'
const expectedHash = 'a1615f07c30ddb300d6c8bd00b42b7355b5e349b9e090b162d01a96e38c3311d'
if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== 'refs/heads/development' || process.env.CLOUDFLARE_ACCOUNT_ID !== '83952a1be987e4a12647732861a60925') throw Error('Development manual dispatch required')
const file = resolve('migrations', target)
if (createHash('sha256').update(readFileSync(file)).digest('hex') !== expectedHash) throw Error('Migration differs from the reviewed file')
const wrangler = resolve('node_modules/.bin/wrangler')
const base = ['d1', 'execute', 'ovelle-db-development', '--env', 'development', '--remote', '--json', '--command']
function query(sql) {
  const result = JSON.parse(execFileSync(wrangler, [...base, sql], { encoding: 'utf8' }))
  if (!Array.isArray(result) || !result[0]?.success || !Array.isArray(result[0].results)) throw Error('Unexpected D1 response')
  return result[0].results
}
const known = readdirSync('migrations').filter(name => /^\d+_.+\.sql$/.test(name)).sort()
if (known.at(-1) !== target) throw Error('Unexpected newer migration')
const applied = query('SELECT name FROM d1_migrations ORDER BY name').map(row => row.name)
const pending = known.filter(name => !applied.includes(name))
if (applied.some(name => !known.includes(name))) throw Error('Unknown applied migration')
const column = () => query('PRAGMA table_info(organizations)').some(row => row.name === 'office_address')
if (pending.length === 0 && column()) {
  console.log('Office address migration is already applied.')
} else {
  if (pending.length !== 1 || pending[0] !== target || column()) throw Error(`Unexpected migration state: ${pending.join(', ')}`)
  // Capture a recovery bookmark before touching the database. Wrangler also takes a migration backup.
  const bookmark = JSON.parse(execFileSync(wrangler, ['d1', 'time-travel', 'info', 'ovelle-db-development', '--env', 'development', '--json'], { encoding: 'utf8' }))
  if (!bookmark || typeof bookmark !== 'object' || !JSON.stringify(bookmark).includes('bookmark')) throw Error('Could not establish recovery bookmark')
  console.log('Pre-migration recovery bookmark:', JSON.stringify(bookmark))
  execFileSync(wrangler, ['d1', 'migrations', 'apply', 'ovelle-db-development', '--env', 'development', '--remote'], { stdio: 'inherit', env: { ...process.env, CI: 'true' } })
  if (!column() || !query('SELECT name FROM d1_migrations ORDER BY name').some(row => row.name === target)) throw Error('Migration readback failed')
  console.log('Development office-address migration verified.')
}
