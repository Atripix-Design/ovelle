# Onboarding event: development D1 rollout

This packet is for the Ovelle **development** environment only. It does not
record a remote migration or release. At preparation time the account available
to this machine could not access the configured database. Revalidate all target
and migration information with authorized Ovelle credentials before any write.

- Wrangler environment: `development`; Worker: `ovelle-development`.
- Binding `DB`: `ovelle-db-development`, UUID `d5d4e909-cac1-4ce4-ad56-888cdb24a05a`.
- Reviewed file: `migrations/0019_onboarding_event_drafts.sql`.
- SHA-256: `e9fb55121951275c4a4540418f363e7169e34e115c8c09a48f7653a223a529f1`.
- Change: create a new organization-scoped event-draft table, its constraints,
  and references to existing programs, locations and occurrences. It does not
  update or delete existing rows. SQLite/D1 creates the primary-key index.

The delivery workflow checks the table's ten columns and the matching
`d1_migrations` record before it publishes a development release or deploys the
Worker. A code push alone does not apply the migration. An absent or inaccessible
schema stops delivery. Production is outside this packet.

## Before any remote write

1. Confirm the active account, environment, database UUID, current Worker
   binding, and migration history independently. Read-only starting points from
   the repository root are:

   ```sh
   npx wrangler whoami
   npx wrangler d1 info DB --env development --json
   npx wrangler d1 migrations list DB --env development --remote
   sha256sum migrations/0019_onboarding_event_drafts.sql
   ```

   Confirm the hash above and compare the pending migration list to the reviewed
   source. `d1 migrations apply` applies **all** pending migrations, not only
   0019: stop if any additional migration is pending or if a 0019 record exists
   without the expected table. Do not guess at a database or repair a partial
   state by dropping tables.
2. Follow the backup, local restore rehearsal and explicit remote rollout steps
   in [Stage 0 development rollout](stage0-development-rollout.md). Capture a
   fresh Time Travel bookmark and a private, access-restricted D1 export; import
   and compare the export in an isolated local store. A bookmark is a restore
   locator, not a backup. Preserve the database, export, and receipts; do not put
   data or signed export URLs in Git or CI artifacts. Stop on failed backup or
   readback. Arrange the appropriate maintenance window and authorization for
   the actual target.
3. After the target and backup are verified and the scoped migration is
   authorized, apply through Wrangler's migration mechanism so its history is
   recorded. If 0019 alone is pending, the command is:

   ```sh
   npx wrangler d1 migrations apply DB --env development --remote
   ```

4. Independently inspect the migration history and run the read-only delivery
   preflight from the exact source revision:

   ```sh
   npx wrangler d1 migrations list DB --env development --remote
   APP_ENV=development node scripts/ci/require-event-schema.mjs
   ```

   Then publish the reviewed source through the normal development workflow and
   verify the actual release, Worker and installed app. Do not infer a deployed
   feature from a successful local test or Git push.

If migration or verification fails, stop delivery and preserve evidence. Do not
perform a restore, downgrade, table drop, or retry against another account without
an explicit recovery decision: a Time Travel restore can discard later writes.

## Local evidence

On 2026-11-28, Wrangler 4.152.0 applied migrations 0001–0019 to a new isolated
local D1 store, and the delivery preflight accepted its resulting table columns
and migration record. The guest-database test also upgraded an isolated SQLite
workspace from the real pre-0019 migration set while preserving a sentinel row.
These are fictional local tests; neither is a backup of, or proof about, the
hosted development database. Repeat against a fresh copy of an actual backup
before remote migration as described above.
