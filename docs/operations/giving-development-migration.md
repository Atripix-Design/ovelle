# Giving development migration

The Giving implementation needs `0025_giving_records.sql` in the development
D1 database before the development Worker and desktop release are published.
The normal delivery workflow checks the migration record, Giving schema objects,
and key columns before publishing. It does not apply migrations.

Inspection on 2026-12-01 found `ovelle-development` bound to
`ovelle-db-development` (`d5d4e909-cac1-4ce4-ad56-888cdb24a05a`) in the Ovelle
Cloudflare account. Before the migration its ledger ended at 0024 and the Giving
preflight query returned no Giving objects. The applied
local 0025 SHA-256 was
`49f852eb5aac632520c68cab3bd3413ca8208080efb8590308b0a0c79bfc1110`;
recalculate and review it against the exact source to be delivered, because this
work may change before publication. Migration 0025 was applied to this development
database on 2026-12-01. Remote readback confirmed all 127 preflight requirements,
the 0024–0025 ledger order, zero foreign-key violations, and unchanged content
hashes for all 80 pre-existing application tables. The development health
endpoint returned HTTP 200. No Giving provider bindings were present in the
inspected development Worker settings.

The local Wrangler session returned Cloudflare error 7403 when explicitly
targeting this account and database, while the connected Cloudflare API could
read the database metadata and ledger. Do not assume the CLI and connector use
the same authorization; verify the actual operator's access before a backup or
migration. A database export can temporarily interrupt development queries, so
the backup and write require an appropriate maintenance window.

A private full export and pre-migration Time Travel bookmark are retained outside
Git. The export was restored in an isolated local database: integrity and foreign
key checks passed, its application schema and migration history matched the
source, and its table counts and contents matched the source before migration.
Cloudflare's internal `_cf_KV` table is not part of the SQL export. A rehearsal
against the restored backup passed before the remote write; the original backup
and private receipt were preserved. This does not prove live provider setup.

The migration creates Giving records, immutable request receipts, and separately
scoped provider authorization, refresh and matching records. It does not update
or delete existing rows. Existing data and provider credentials must not be
removed to make a retry or migration pass.

Before a development write, recheck the account, Worker binding, database UUID,
current migration ledger and exact pending set. Take a fresh Time Travel
bookmark and a private full database export, restore that export into an isolated
local store and compare it as described in
[Stage 0 development rollout](stage0-development-rollout.md). Preserve the
backup and receipts outside Git. Apply the reviewed migration only when the
backup and recovery plan are verified; do not use a command that silently applies
other pending migrations. Read back the migration ledger and run
`APP_ENV=development node scripts/ci/require-giving-schema.mjs` using credentials
for the verified Ovelle account before the normal development release. A code
push, a passing local test, or a successful provider authorization does not prove
that this remote schema was applied.

Provider connections stay disabled until their own application registrations,
permissions, callback URLs, recovery paths and sandbox behavior have been
verified. The production Worker does not expose the hosted Giving routes; this
packet does not authorize a production migration or deployment.
