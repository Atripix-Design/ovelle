import assert from 'node:assert/strict'
import test from 'node:test'
import { query, reportPasswordSchema, summarizePasswordSchema } from './report-password-schema.mjs'

test('password readiness reports only fixed schema metadata and validates response', () => {
  const result = summarizePasswordSchema([{ success: true, results: [{ name: 'migration:0020_password_credential_records.sql' }, { name: 'table:password_credential_records' }, { name: 'unexpected-sensitive-value' }] }])
  assert.equal(result.migrations['0020_password_credential_records.sql'], true)
  assert.equal(result.migrations['0021_password_registration_transactions.sql'], false)
  assert.equal(result.tables.password_credential_records, true)
  assert.equal(JSON.stringify(result).includes('unexpected-sensitive-value'), false)
  assert.match(query, /^SELECT /)
  assert.doesNotMatch(query, /\b(?:INSERT|UPDATE|DELETE|DROP|ALTER)\b/i)
  assert.throws(() => summarizePasswordSchema([{ success: false, results: [] }]), /Cannot read/)
})

test('readiness check rejects an unreviewed account, database or environment before invoking Wrangler', () => {
  const config = { env: { development: { d1_databases: [{ binding: 'DB', database_id: 'wrong', database_name: 'ovelle-db-development' }] } } }
  assert.throws(() => reportPasswordSchema('production', 'wrong', config), /target mismatch/)
  assert.throws(() => reportPasswordSchema('development', '83952a1be987e4a12647732861a60925', config), /target mismatch/)
})
