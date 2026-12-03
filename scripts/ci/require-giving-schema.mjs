import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { requiresHostedEventSchema } from './require-event-schema.mjs'

const migrations=['0025_giving_records.sql','0037_donor_giving.sql']
const criticalColumns={
  giving_records:['organization_id','id','supporter','fund','amount_cents','date','status','interval_count','interval_unit','created_at'],
  giving_schedule_ends:['organization_id','record_id','actor_account_id','session_id','ended_at'],
  giving_square_attempts:['state_digest','organization_id','generation','status','ciphertext'],
  giving_square_links:['link_id','organization_id','record_id','payment_id','connection_state','unlinked_at'],
  giving_stripe_attempts:['state_digest','organization_id','generation','status','ciphertext'],
  giving_stripe_links:['link_id','organization_id','record_id','charge_id','connection_state','unlinked_at'],
  giving_justgiving_attempts:['state_digest','organization_id','generation','status','ciphertext'],
  donor_checkouts:['id','donor_id','organization_id','program_id','stripe_account','request_key','status','expires_at','stripe_session'],
  donor_subscriptions:['stripe_account','id','checkout_id','customer_id','status','next_payment_at','canceled_at','event_at'],
  donor_payments:['stripe_account','id','checkout_id','invoice_id','amount','currency','paid_at','confirmation_url'],
  donor_refunds:['stripe_account','id','payment_id','amount','status','event_at'],
  donor_disputes:['stripe_account','id','payment_id','status','event_at'],
  donor_stripe_events:['stripe_account','id','received_at'],
}
export function givingSchemaRequirements(sql) {
  const objects=[...sql.matchAll(/^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+((?:giving|donor)_[a-z0-9_]+)/gmi)].map(match=>`${match[1].toLowerCase()}:${match[2]}`)
  const names=new Set(objects)
  for(const table of Object.keys(criticalColumns))if(!names.has(`table:${table}`))throw new Error('Incomplete Giving migration source')
  return [...names,...Object.entries(criticalColumns).flatMap(([table,columns])=>columns.map(column=>`column:${table}:${column}`)),...migrations.map(migration=>`migration:${migration}`),
    'donor-open-unique','donor-payment-primary-key','donor-event-primary-key']
}
export function assertGivingSchema(result,requirements) {
  if(!Array.isArray(result) || result.length!==1 || result[0]?.success!==true || !Array.isArray(result[0]?.results))throw new Error('Could not verify the target Giving schema')
  const names=new Set(result[0].results.map(row=>row?.name))
  if(requirements.some(name=>!names.has(name)))throw new Error('Target Giving schema is missing or incomplete; apply the reviewed Giving and donor migrations before delivery')
}
export function givingSchemaQuery() {
  const tables=JSON.stringify(Object.keys(criticalColumns))
  const columns=`SELECT 'column:' || t.value || ':' || p.name AS name FROM json_each('${tables}') t JOIN pragma_table_info(t.value) p`
  const primaryKey=(table,alias)=>`SELECT '${alias}' AS name WHERE
    EXISTS(SELECT 1 FROM pragma_table_info('${table}') WHERE name='stripe_account' AND pk=1)
    AND EXISTS(SELECT 1 FROM pragma_table_info('${table}') WHERE name='id' AND pk=2)`
  const metadata = [
    `SELECT type || ':' || name AS name FROM sqlite_master WHERE name LIKE 'giving_%' OR name LIKE 'donor_%'`,
    columns,
    `SELECT 'migration:' || name AS name FROM d1_migrations WHERE name IN (${migrations.map(name=>`'${name}'`).join(',')})`,
  ].join(' UNION ALL ')
  const constraints = [
    `SELECT 'donor-open-unique' AS name FROM pragma_index_list('donor_checkouts') WHERE name='donor_checkout_open' AND "unique"=1 AND partial=1`,
    primaryKey('donor_payments','donor-payment-primary-key'),
    primaryKey('donor_stripe_events','donor-event-primary-key'),
  ].join(' UNION ALL ')
  // D1 limits the number of terms in each compound SELECT.
  return `WITH metadata AS (${metadata}), constraints AS (${constraints})
    SELECT name FROM metadata UNION ALL SELECT name FROM constraints`
}
export function requireGivingSchema(environment) {
  const root=resolve(import.meta.dirname,'../..'),config=JSON.parse(readFileSync(resolve(root,'wrangler.jsonc'),'utf8'))
  if(!requiresHostedEventSchema(environment,config)) {console.log('Production public Worker has no hosted Giving routes');return}
  const sql=migrations.map(migration=>readFileSync(resolve(root,'migrations',migration),'utf8')).join('\n'),requirements=givingSchemaRequirements(sql)
  const output=execFileSync(resolve(root,'node_modules/.bin/wrangler'),['d1','execute','DB','--env',environment,'--remote','--command',givingSchemaQuery(),'--json'],{encoding:'utf8',maxBuffer:1024*1024})
  assertGivingSchema(JSON.parse(output),requirements)
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)requireGivingSchema(process.argv[2] ?? process.env.APP_ENV)
