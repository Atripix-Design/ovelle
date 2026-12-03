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
export const query = `SELECT required.value AS name FROM json_each(json_array(${quoted(required)})) AS required
WHERE CASE
  WHEN required.value IN (${quoted(migrations)}) THEN EXISTS
    (SELECT 1 FROM d1_migrations WHERE name=required.value)
  WHEN required.value IN (${quoted([table, ...recruitmentTables])}) THEN EXISTS
    (SELECT 1 FROM sqlite_master WHERE type='table' AND name=required.value)
  WHEN required.value IN (${quoted(indexes)}) THEN EXISTS
    (SELECT 1 FROM pragma_index_list('${table}') WHERE name=required.value AND partial=1
      AND "unique"=(required.value <> 'volunteer_portal_account'))
  WHEN required.value IN (${quoted(columns)}) THEN EXISTS
    (SELECT 1 FROM pragma_table_info('${table}') WHERE name=required.value)
  WHEN required.value='volunteer_recruitment_account' THEN EXISTS
    (SELECT 1 FROM pragma_index_list('volunteer_recruitment_applications') WHERE name=required.value)
  WHEN required.value='application-primary-key' THEN
    EXISTS (SELECT 1 FROM pragma_table_info('volunteer_recruitment_applications') WHERE name='listing_id' AND pk=1)
    AND EXISTS (SELECT 1 FROM pragma_table_info('volunteer_recruitment_applications') WHERE name='account_id' AND pk=2)
  ELSE 0 END`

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
