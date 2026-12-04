import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {assertStaffSchema,query,requiresStaffSchema} from './require-staff-schema.mjs'

test('requires all staff and username schema before development delivery',()=>{
 const names=['migration:0026_invitation_volunteer_grants.sql','migration:0027_account_usernames.sql', 'migration:0046_staff_continuity.sql','migration:0047_staff_continuity_work_types.sql','migration:0049_volunteer_intake_reviews.sql',
 'table:staff_continuity_events','view:staff_continuity_work','view:staff_continuity_intake_work','trigger:staff_continuity_no_update','trigger:staff_continuity_no_delete','trigger:staff_continuity_intake_tenant','table:invitation_volunteer_grants','trigger:invitation_volunteer_grant_sealed','trigger:invitation_volunteer_grant_no_update','trigger:invitation_volunteer_grant_no_delete','table:account_usernames','trigger:account_username_no_update','trigger:account_username_no_delete',...['invitation_id','organization_id','action','program_id','location_id'].map(name=>`invitation-column:${name}`),...['account_id','username','created_at'].map(name=>`username-column:${name}`)]
 const response=values=>[{success:true,results:values.map(name=>({name}))}]
 assert.doesNotThrow(()=>assertStaffSchema(response(names)))
 for(const name of names)assert.throws(()=>assertStaffSchema(response(names.filter(item=>item!==name))),/schema is missing/)
 assert.throws(()=>assertStaffSchema([{success:false}]),/Cannot verify/)
 assert.doesNotMatch(query,/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER)\b/i)
})
test('limits the schema check to the reviewed Worker environments',()=>{
 const config=JSON.parse(readFileSync(new URL('../../wrangler.jsonc',import.meta.url),'utf8'))
 assert.equal(requiresStaffSchema('development',config),true)
 config.env.production.main='src/cloudflare/worker.ts'
 assert.equal(requiresStaffSchema('production',config),false)
 assert.throws(()=>requiresStaffSchema('other',config))
 assert.throws(()=>requiresStaffSchema('development',{...config,env:{development:{main:'unknown',vars:{APP_ENV:'development'}}}}))
})
