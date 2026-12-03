import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const required=['migration:0026_invitation_volunteer_grants.sql','migration:0027_account_usernames.sql',
 'table:invitation_volunteer_grants','trigger:invitation_volunteer_grant_sealed','trigger:invitation_volunteer_grant_no_update','trigger:invitation_volunteer_grant_no_delete',
 'table:account_usernames','trigger:account_username_no_update','trigger:account_username_no_delete',
 ...['invitation_id','organization_id','action','program_id','location_id'].map(name=>`invitation-column:${name}`),
 ...['account_id','username','created_at'].map(name=>`username-column:${name}`)]
const quote=values=>values.map(value=>`'${value}'`).join(',')
export const query=`SELECT value AS name FROM json_each(json_array(${quote(required)})) WHERE CASE
 WHEN value LIKE 'migration:%' THEN EXISTS (SELECT 1 FROM d1_migrations WHERE name=substr(value,11))
 WHEN value LIKE 'table:%' OR value LIKE 'trigger:%' THEN EXISTS (SELECT 1 FROM sqlite_master WHERE type||':'||name=value)
 WHEN value LIKE 'invitation-column:%' THEN EXISTS (SELECT 1 FROM pragma_table_info('invitation_volunteer_grants') WHERE name=substr(value,19))
 WHEN value LIKE 'username-column:%' THEN EXISTS (SELECT 1 FROM pragma_table_info('account_usernames') WHERE name=substr(value,17))
 ELSE 0 END`
export function assertStaffSchema(result) {
 if(!Array.isArray(result)||result.length!==1||result[0]?.success!==true||!Array.isArray(result[0].results))throw new Error('Cannot verify development staff schema')
 const present=new Set(result[0].results.map(row=>row?.name))
 if(required.some(name=>!present.has(name)))throw new Error('Development staff schema is missing; apply the reviewed 0026 and 0027 migrations before delivery')
}
export function requiresStaffSchema(environment,config){
 if(environment!=='development' && environment!=='production')throw new Error('Invalid delivery environment')
 const deployment=config?.env?.[environment],entry=deployment?.main??config?.main
 if(deployment?.vars?.APP_ENV!==environment)throw new Error('Staff schema check target mismatch')
 if(environment==='development' && entry==='src/cloudflare/worker-development.ts')return true
 if(environment==='production' && entry==='src/cloudflare/worker.ts')return false
 throw new Error('Unreviewed Worker entry point for staff schema check')
}
export function requireStaffSchema(environment){
 const config=JSON.parse(readFileSync(resolve(import.meta.dirname,'../../wrangler.jsonc'),'utf8'))
 if(!requiresStaffSchema(environment,config)){console.log('Production public Worker has no hosted staff routes');return}
 const output=execFileSync(resolve(import.meta.dirname,'../../node_modules/.bin/wrangler'),['d1','execute','DB','--env',environment,'--remote','--command',query,'--json'],{encoding:'utf8',maxBuffer:1024*1024})
 assertStaffSchema(JSON.parse(output))
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href)requireStaffSchema(process.env.APP_ENV)
