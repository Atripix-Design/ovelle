import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hostedWorkerOrigin } from './hosted-worker-target.mjs'

const table = 'volunteer_portal_invitations'
const migrations = ['0028_volunteer_portal.sql', '0029_volunteer_recruitment.sql']
const recruitmentTables = ['volunteer_recruitment_listings', 'volunteer_recruitment_applications']
const indexes = ['volunteer_portal_assignment', 'volunteer_portal_one_pending', 'volunteer_portal_account', 'volunteer_portal_account_placement']
const columns = ['token_digest', 'contact_proof', 'issuer_membership_id', 'issuer_membership_version', 'account_id', 'assignment_id']
const required = [...migrations, table, ...recruitmentTables, ...indexes, ...columns, 'application-primary-key', 'volunteer_recruitment_account']
const quoted = names => names.map(name => `'${name}'`).join(',')

// Check the intended schema and its placement protections without altering data.
export const query = [
  `SELECT name FROM d1_migrations WHERE name IN (${quoted(migrations)})`,
  `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${quoted([table, ...recruitmentTables])})`,
  `SELECT name FROM pragma_index_list('${table}') WHERE name IN (${quoted(indexes)})
    AND ((name='volunteer_portal_account' AND "unique"=0) OR (name<>'volunteer_portal_account' AND "unique"=1)) AND partial=1`,
  `SELECT name FROM pragma_table_info('${table}') WHERE name IN (${quoted(columns)})`,
  `SELECT name FROM pragma_index_list('volunteer_recruitment_applications') WHERE name='volunteer_recruitment_account'`,
  `SELECT 'application-primary-key' AS name WHERE
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_recruitment_applications') WHERE name='listing_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_recruitment_applications') WHERE name='account_id' AND pk=2)`,
].join('\nUNION ALL\n')

export function assertVolunteerPortalSchema(result) {
  if (!Array.isArray(result) || result.length !== 1 || result[0]?.success !== true || !Array.isArray(result[0].results)) {
    throw new Error('Cannot verify target volunteer portal schema')
  }
  const present = new Set(result[0].results.map(row => row?.name))
  if (required.some(name => !present.has(name))) {
    throw new Error('Target volunteer portal schema is incomplete; apply the reviewed 0028 and 0029 migrations before hosted delivery')
  }
}

export function requireVolunteerPortalSchema(environment) {
  const config = JSON.parse(readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'))
  if (!hostedWorkerOrigin(environment, config)) {
    console.log('Production public Worker has no hosted volunteer portal')
    return
  }
  const output = execFileSync(resolve(import.meta.dirname, '../../node_modules/.bin/wrangler'), [
    'd1', 'execute', 'DB', '--env', environment, '--remote', '--command', query, '--json',
  ], { encoding: 'utf8', maxBuffer: 1024 * 1024 })
  assertVolunteerPortalSchema(JSON.parse(output))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  requireVolunteerPortalSchema(process.argv[2] ?? process.env.APP_ENV)
}
