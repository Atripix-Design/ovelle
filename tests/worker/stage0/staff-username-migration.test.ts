import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { databaseFixture } from './database'
import { issueSession, resolveSession } from '../../../src/cloudflare/stage0/auth/sessions'
import { createStaffInvitation } from '../../../src/cloudflare/stage0/staff/invitations'

it('preserves existing staff, invitations, sessions and audit history when upgrading from migration 0024', async () => {
  const f = await databaseFixture(24)
  const session = await issueSession(f.ctx, { accountId:'a', method:'passkey' }, 'browser')
  await createStaffInvitation({ ...f.ctx, principal:session.principal, idempotencyKey:'staff-upgrade-invitation-0001' },
    { organizationId:'org-a', email:'recipient@example.test', preset:'coordinator', grants:[{ action:'program.read', scope:{ kind:'program_location', programId:'a1' } }] },
    { ip:'127.0.0.1', budgetKey:new Uint8Array(32).fill(29) })
  const tables = ['accounts','organizations','organization_memberships','sessions','staff_invitations','invitation_grants','command_receipts','audit_events']
  const before = new Map<string, unknown>()
  for (const table of tables) before.set(table, (await f.execute(`SELECT * FROM ${table} ORDER BY rowid`).all()).results)
  await applyD1Migrations(f.db, (env as unknown as { TEST_MIGRATIONS:D1Migration[] }).TEST_MIGRATIONS)
  for (const table of tables) expect((await f.execute(`SELECT * FROM ${table} ORDER BY rowid`).all()).results).toEqual(before.get(table))
  expect((await resolveSession(f.ctx, session.token, 'browser')).accountId).toBe('a')
  expect((await f.execute('PRAGMA foreign_key_check').all()).results).toEqual([])
  expect(await f.execute('SELECT count(*) AS n FROM account_usernames').first('n')).toBe(0)
  expect(await f.execute('SELECT count(*) AS n FROM invitation_volunteer_grants').first('n')).toBe(0)
})
