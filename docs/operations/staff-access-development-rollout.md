# Staff access development rollout

The staff invitation and username changes require the following reviewed migrations
before the development Worker is delivered:

- `0026_invitation_volunteer_grants.sql`: `3a4a9eefe06331a5a5c25de91189bb6c3e8ad1ebbc137fe2d9d4cd8428eb4397`
- `0027_account_usernames.sql`: `8d6a4d13b26d32402cb90031b1ba0091e5eaeb4325aee181573812028a2d486d`

The development delivery workflow checks their migration records and required
schema objects before publishing. Password readiness also depends on the username
schema, so deploying the Worker first would disable password authentication.
The public production Worker does not expose these hosted staff routes.

Before any remote write, independently verify the Cloudflare account, development
D1 binding, current migration history, and the hashes above. Follow the backup,
local restore rehearsal, and scoped rollout procedure in
[onboarding event development rollout](onboarding-event-development-rollout.md)
and [Stage 0 development rollout](stage0-development-rollout.md). A Time Travel
bookmark alone is not a backup. Preserve the private export and its restore
verification outside Git and CI artifacts.

Wrangler's `d1 migrations apply` applies **every** pending migration. Compare
the entire pending list with reviewed source and stop if it contains anything
outside the authorized rollout. Once the exact target, backup, restoration and
pending set are verified and the remote rollout is authorized, apply through the
migration mechanism; then independently inspect the migration history and run
`APP_ENV=development node scripts/ci/require-staff-schema.mjs` before delivery.
Never repair a mismatch by deleting data or manufacturing migration records.

After delivery, verify an invitation to a controlled test address, username and
password setup, scoped permissions, and passkey enforcement for sensitive access
against the actual development environment. Fixture mail and local databases do
not prove provider delivery or deployed behavior. Record the tested Worker
version and database target without recording invitation tokens or credentials.
