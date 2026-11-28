import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const required = ['id', 'organization_id', 'program_id', 'location_id', 'title', 'address', 'description', 'banner_data_url', 'occurrence_id', 'created_at', 'migration:0019_onboarding_event_drafts.sql']
export function assertEventSchema(result) {
  if (!Array.isArray(result) || result.length !== 1 || result[0]?.success !== true || !Array.isArray(result[0]?.results)) throw new Error('Could not verify the target event schema')
  const names = new Set(result[0].results.map(column => column?.name))
  if (required.some(name => !names.has(name))) throw new Error('Target event schema is missing; apply the reviewed 0019 migration before delivery')
}
export function validateEventEnvironment(environment) {
  if (environment !== 'development' && environment !== 'production') throw new Error('Invalid delivery environment')
  return environment
}
export function requireEventSchema(environment) {
  const target = validateEventEnvironment(environment)
  const wrangler = resolve(import.meta.dirname, '../../node_modules/.bin/wrangler')
  const output = execFileSync(wrangler, ['d1', 'execute', 'DB', '--env', target, '--remote', '--command', "SELECT name FROM pragma_table_info('onboarding_event_drafts') UNION ALL SELECT 'migration:' || name AS name FROM d1_migrations WHERE name='0019_onboarding_event_drafts.sql'", '--json'], { encoding: 'utf8', maxBuffer: 1024 * 1024 })
  assertEventSchema(JSON.parse(output))
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) requireEventSchema(process.env.APP_ENV)
