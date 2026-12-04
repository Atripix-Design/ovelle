import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertGivingSchema, givingSchemaRequirements, givingSchemaQuery } from './require-giving-schema.mjs'

const sql=['0025_giving_records.sql', '0037_donor_giving.sql']
  .map(name=>readFileSync(new URL(`../../migrations/${name}`,import.meta.url),'utf8')).join('\n')
test('delivery rejects missing migration records, objects, and critical columns',()=>{
  const requirements=givingSchemaRequirements(sql)
  const result=names=>[{success:true,results:names.map(name=>({name}))}]
  assert.doesNotThrow(()=>assertGivingSchema(result(requirements),requirements))
  for(const prefix of ['migration:','table:','index:','trigger:','column:']) {
    const missing=requirements.find(name=>name.startsWith(prefix))
    assert.ok(missing)
    assert.throws(()=>assertGivingSchema(result(requirements.filter(name=>name!==missing)),requirements),/missing or incomplete/)
  }
  assert.throws(()=>assertGivingSchema([{success:false,results:[]}],requirements),/Could not verify/)
  assert.throws(()=>givingSchemaRequirements('CREATE TABLE giving_records (id TEXT);'),/Incomplete/)
  assert.match(givingSchemaQuery(),/JOIN pragma_table_info\(t.value\)/)
  for(const missing of ['migration:0037_donor_giving.sql','donor-open-unique','donor-payment-primary-key','donor-event-primary-key'])
    assert.throws(()=>assertGivingSchema(result(requirements.filter(name=>name!==missing)),requirements),/missing or incomplete/)
})

test('the direct development deployment checks Giving before deploying the Worker',()=>{
  const pkg=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'))
  const script=pkg.scripts['cf:deploy:dev']
  assert.ok(script.indexOf('require-giving-schema.mjs development')>=0)
  assert.ok(script.indexOf('require-giving-schema.mjs development')<script.indexOf('deploy-worker.mjs development'))
})
