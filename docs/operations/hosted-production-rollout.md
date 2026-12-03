# Activate hosted production accounts and volunteer operations

The public Worker, download email and downloadable desktop releases remain live.
Production account sign-in is **not enabled**. A production candidate is checked
in at `src/cloudflare/worker-production.ts`; a passing bundle check does not
activate it. Keep the release source on the normal self-hosted pipeline.

## Evidence and outstanding gates

| Check | Evidence as of December 3, 2026 |
| --- | --- |
| Production routing | Public site and downloads resolve. `/api/v1/auth/prelogin` returns 404 in production and 200 in development. |
| Database | The production migration and restore receipt from the rollout records reports migrations 0001–0027. Recheck source and target before activation. |
| Password signup, login and recovery | Passed in an isolated hosted rehearsal with synthetic identity, simulated Turnstile and captured mail. |
| Coordinator workflow | A separate isolated rehearsal used a synthetic native session to create an organization, volunteer, shift and role, publish and assign the shift, record attendance, and approve hours. A second synthetic account could not read the first organization's data. |
| Isolated account-to-desktop journey | The production Worker bundle and a production-configured Electron build passed with isolated D1. Chromium completed password signup and sign-in, stepped up with a virtual passkey, and approved the actual Electron loopback exchange. The native session read the same profile, kept a private fixture organization inaccessible, completed the volunteer and attendance lifecycle, approved 45 minutes, and signed out. |
| Installed production account journey | Pending. The isolated run used captured mail, simulated Turnstile and a virtual passkey. |
| Real production Turnstile | Widget provisioned, but no completed real user challenge recorded. |
| Real production verification email | No inbox receipt recorded. Use one owner-approved synthetic test recipient. |
| Production OPAQUE key backup and restore | No approved recoverable backup location and production-key restore receipt recorded. A synthetic backup exercise does not prove recovery of the production credential authority. |

See `docs/architecture/stage0-opaque-password-evidence.md` for rehearsal evidence.
Production giving provider activation and the new volunteer self-service portal
are not part of this account/desktop switch.

## Before activating

1. Confirm the exact production Worker and D1 binding in `wrangler.jsonc`.
   Take and verify a private protected backup of the production database.
   Verify the recorded migration ledger, required schema, and restore evidence
   for the deployment SHA. Do not rerun migrations already applied.
2. Back up and rehearse recovery of the production OPAQUE setup and its ID using
   the owner-approved protected destination. Use the protected original as the
   input to the backup. Cloudflare's Workers Secrets API returns binding metadata,
   so it cannot supply the value for an initial backup. A Cloudflare Secrets
   Store copy can be rebound to an authorized Worker and accessed in memory.
   A recovery check can match the derived OPAQUE public key and confirm that the
   restored setup authenticates an isolated test credential created with the
   original setup. Keep the setup value out of responses and logs. Keep the
   durable setup unchanged across releases, record the recovery receipt separately
   from secrets, and confirm separate production admission and ticket keys.
3. Verify the production sender `accounts@mail.ovelle.org`, the production
   Turnstile hostname and actions, and the production provider configuration.
   Complete a real challenge and verify a real delivery in the approved
   mailbox. Use only production-bound settings, never development fallbacks.
4. Set the production account origin and relying-party ID to
   `https://ovelle.org` and `ovelle.org` respectively. Provision runtime secrets
   through the approved production provider path. Never put secret material in
   Git, workflow logs, chat, or a public receipt. Keep unsupported login
   providers unconfigured. Password availability requires the production
   runtime secrets and explicit `AUTH_PASSWORD_ENABLED=true` configuration.

## Publish and verify the exact release

1. Once gates pass, bind the production Wrangler environment to
   `src/cloudflare/worker-production.ts` with `nodejs_compat`. The hosted
   Worker target determines the packaged desktop account origin and which
   schema checks run. Do not point a production package at development.
2. Verify and publish through the protected development-to-main release path.
   Match the successful deployment SHA to the Worker and public desktop
   catalog. Confirm public release and download behavior remain intact.
3. With one approved test account, sign up from the actual production origin
   using the challenge and verification email, sign in, and authorize the
   installed production desktop application. Create a clearly labeled synthetic
   test organization. Add a volunteer, publish a shift, assign them, check them
   in and out, and submit and approve hours. Verify the resulting history in the
   desktop. Confirm an independently approved synthetic account has no visibility
   into those records. Verify logout and recovery with the same test-only scope.
4. Record applicable operating system, build SHA, request status, and explicit
   PASS / FAIL / NOT RUN for each gate. Do not label the production account path
   ready if any required check is unresolved.

If activation fails, use the normal reviewed release path to restore the last
public-only Worker entry and matching account-disabled desktop packages. Do not
revert the database or destroy keys, test records, or credential state as part of
an application rollback. Verify production prelogin is closed and public
downloads still work after the rollback.
