import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { requiresHostedEventSchema } from './require-event-schema.mjs'

const migration='0025_giving_records.sql'
const criticalColumns={
  giving_records:['organization_id','id','supporter','fund','amount_cents','date','status','interval_count','interval_unit','created_at'],
  giving_schedule_ends:['organization_id','record_id','actor_account_id','session_id','ended_at'],
  giving_square_attempts:['state_digest','organization_id','generation','status','ciphertext'],
  giving_square_links:['link_id','organization_id','record_id','payment_id','connection_state','unlinked_at'],
  giving_stripe_attempts:['state_digest','organization_id','generation','status','ciphertext'],
  giving_stripe_links:['link_id','organization_id','record_id','charge_id','connection_state','unlinked_at'],
  giving_justgiving_attempts:['state_digest','organization_id','generation','status','ciphertext'],
}
export function givingSchemaRequirements(sql) {
  const objects=[...sql.matchAll(/^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+(giving_[a-z0-9_]+)/gmi)].map(match=>`${match[1].toLowerCase()}:${match[2]}`)
  const names=new Set(objects)
  for(const table of Object.keys(criticalColumns))if(!names.has(`table:${table}`))throw new Error('Incomplete Giving migration source')
  return [...names,...Object.entries(criticalColumns).flatMap(([table,columns])=>columns.map(column=>`column:${table}:${column}`)),`migration:${migration}`]
}
export function assertGivingSchema(result,requirements) {
  if(!Array.isArray(result) || result.length!==1 || result[0]?.success!==true || !Array.isArray(result[0]?.results))throw new Error('Could not verify the target Giving schema')
  const names=new Set(result[0].results.map(row=>row?.name))
  if(requirements.some(name=>!names.has(name)))throw new Error('Target Giving schema is missing or incomplete; apply the reviewed 0025 migration before delivery')
}
export function givingSchemaQuery() {
  const tables=JSON.stringify(Object.keys(criticalColumns))
  const columns=`SELECT 'column:' || t.value || ':' || p.name AS name FROM json_each('${tables}') t JOIN pragma_table_info(t.value) p`
  return [`SELECT type || ':' || name AS name FROM sqlite_master WHERE name LIKE 'giving_%'`,columns,`SELECT 'migration:' || name AS name FROM d1_migrations WHERE name='${migration}'`].join(' UNION ALL ')
}
export function requireGivingSchema(environment) {
  const root=resolve(import.meta.dirname,'../..'),config=JSON.parse(readFileSync(resolve(root,'wrangler.jsonc'),'utf8'))
  if(!requiresHostedEventSchema(environment,config)) {console.log('Production public Worker has no hosted Giving routes');return}
  const sql=readFileSync(resolve(root,'migrations',migration),'utf8'),requirements=givingSchemaRequirements(sql)
  const output=execFileSync(resolve(root,'node_modules/.bin/wrangler'),['d1','execute','DB','--env',environment,'--remote','--command',givingSchemaQuery(),'--json'],{encoding:'utf8',maxBuffer:1024*1024})
  assertGivingSchema(JSON.parse(output),requirements)
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)requireGivingSchema(process.argv[2] ?? process.env.APP_ENV)
