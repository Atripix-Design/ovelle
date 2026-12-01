import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertGivingSchema, givingSchemaRequirements, givingSchemaQuery } from './require-giving-schema.mjs'

const sql=readFileSync(new URL('../../migrations/0025_giving_records.sql',import.meta.url),'utf8')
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
})

test('the direct development deployment checks Giving before deploying the Worker',()=>{
  const pkg=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'))
  const script=pkg.scripts['cf:deploy:dev']
  assert.ok(script.indexOf('require-giving-schema.mjs development')>=0)
  assert.ok(script.indexOf('require-giving-schema.mjs development')<script.indexOf('deploy-worker.mjs development'))
})
